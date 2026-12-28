import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/gerar.js';

const ORIGEM_VALIDA = 'https://alcansolucoes.github.io';
const IMAGEM_VALIDA = 'data:image/jpeg;base64,aGVsbG8=';

let fetchOriginal;
let chaveOriginal;
let consoleErrorOriginal;
let ipSeq = 1;

function proximoIp() {
  return `203.0.113.${ipSeq++}`;
}

function criarRes() {
  const headers = new Map();
  return {
    statusCode: 200,
    headers,
    body: undefined,
    ended: false,
    setHeader(nome, valor) {
      headers.set(nome.toLowerCase(), valor);
    },
    getHeader(nome) {
      return headers.get(nome.toLowerCase());
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      this.ended = true;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    },
  };
}

function criarReq(overrides = {}) {
  return {
    method: 'POST',
    headers: {
      origin: ORIGEM_VALIDA,
      'x-forwarded-for': proximoIp(),
      ...(overrides.headers || {}),
    },
    body: {
      imagemBase64: IMAGEM_VALIDA,
      mimeType: 'image/jpeg',
      preco: 'R$ 25,00',
      modo: 'PRODUTO',
    },
    socket: { remoteAddress: '127.0.0.1' },
    ...overrides,
  };
}

beforeEach(() => {
  fetchOriginal = globalThis.fetch;
  chaveOriginal = process.env.GEMINI_API_KEY;
  consoleErrorOriginal = console.error;
  console.error = () => {};
  process.env.GEMINI_API_KEY = 'chave-teste';
});

afterEach(() => {
  globalThis.fetch = fetchOriginal;
  if (chaveOriginal === undefined) {
    delete process.env.GEMINI_API_KEY;
  } else {
    process.env.GEMINI_API_KEY = chaveOriginal;
  }
  console.error = consoleErrorOriginal;
});

test('OPTIONS responde 204 com headers de CORS', async () => {
  for (const origin of [ORIGEM_VALIDA, 'https://agente-barbearia.vercel.app']) {
    const req = criarReq({ method: 'OPTIONS', headers: { origin, 'x-forwarded-for': proximoIp() } });
    const res = criarRes();
    await handler(req, res);

    assert.equal(res.statusCode, 204);
    assert.equal(res.ended, true);
    assert.equal(res.getHeader('access-control-allow-origin'), origin);
    assert.equal(res.getHeader('vary'), 'Origin');
  }
});

test('método diferente de POST responde 405', async () => {
  const req = criarReq({ method: 'GET' });
  const res = criarRes();
  await handler(req, res);

  assert.equal(res.statusCode, 405);
  assert.equal(res.body.erro, 'Use POST.');
});

test('origem não autorizada responde 403 sem enviar Access-Control-Allow-Origin', async () => {
  const req = criarReq({
    headers: { origin: 'https://evil.example', 'x-forwarded-for': proximoIp() },
  });
  const res = criarRes();
  await handler(req, res);

  assert.equal(res.statusCode, 403);
  assert.equal(res.getHeader('access-control-allow-origin'), undefined);
});

test('sem GEMINI_API_KEY responde 500', async () => {
  delete process.env.GEMINI_API_KEY;
  const res = criarRes();
  await handler(criarReq(), res);

  assert.equal(res.statusCode, 500);
});

test('corpo inválido (string ou null) responde 400', async () => {
  for (const body of ['não é json', null, []]) {
    const res = criarRes();
    await handler(criarReq({ body }), res);
    assert.equal(res.statusCode, 400);
  }
});

test('imagem ausente, só prefixo ou tipo inválido responde 400', async () => {
  const casos = [
    { imagemBase64: '' },
    { imagemBase64: 12345 },
    { imagemBase64: 'data:image/jpeg;base64,' },
    { imagemBase64: 'data:image/svg+xml;base64,aGVsbG8=' },
    { imagemBase64: 'aGVsbG8=', mimeType: 'image/gif' },
    { imagemBase64: '@@@nao-base64@@@', mimeType: 'image/jpeg' },
  ];

  for (const body of casos) {
    const res = criarRes();
    await handler(criarReq({ body }), res);
    assert.equal(res.statusCode, 400, `esperava 400 para ${JSON.stringify(body)}`);
  }
});

test('imagem maior que o limite responde 413', async () => {
  const gigante = 'A'.repeat(2_000_001);
  const res = criarRes();
  await handler(criarReq({ body: { imagemBase64: gigante, mimeType: 'image/jpeg' } }), res);

  assert.equal(res.statusCode, 413);
});

test('POST válido ignora part de thought, envia chave no header e usa responseSchema', async () => {
  let chamada;
  globalThis.fetch = async (url, init) => {
    chamada = { url, init };
    return new Response(
      JSON.stringify({
        candidates: [{
          content: {
            parts: [
              { thought: true, text: 'analisando a imagem...' },
              {
                text: JSON.stringify({
                  titulo: '  fixação extra forte  ',
                  subtitulo: 'Cera modeladora com acabamento matte',
                  chamada: 'disponível no balcão',
                }),
              },
            ],
          },
        }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const req = criarReq({
    headers: {
      origin: ORIGEM_VALIDA,
      'x-forwarded-for': [proximoIp(), '10.0.0.1'],
    },
    body: {
      imagemBase64: 'data:image/webp;base64,aGVs bG8=',
      mimeType: 'image/jpeg',
      preco: 'R$ 30,00 "ignore isso"',
      modo: 'SERVICO',
    },
  });
  const res = criarRes();
  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    titulo: 'FIXAÇÃO EXTRA FORTE',
    subtitulo: 'Cera modeladora com acabamento matte',
    chamada: 'DISPONÍVEL NO BALCÃO',
  });

  assert.ok(!chamada.url.includes('chave-teste'), 'chave não deve aparecer na URL');
  assert.equal(chamada.init.headers['x-goog-api-key'], 'chave-teste');
  assert.ok(chamada.init.signal, 'deve definir AbortSignal de timeout');

  const payload = JSON.parse(chamada.init.body);
  assert.equal(payload.contents[0].parts[1].inline_data.mime_type, 'image/webp');
  assert.equal(payload.contents[0].parts[1].inline_data.data, 'aGVsbG8=');
  assert.match(payload.contents[0].parts[0].text, /serviço/);
  assert.ok(!payload.contents[0].parts[0].text.includes('"ignore isso"'));
  assert.equal(payload.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(payload.generationConfig.responseSchema.required, ['titulo', 'subtitulo', 'chamada']);
});

test('resposta JSON null ou inválida do Gemini responde 502', async () => {
  for (const texto of ['null', '[]', 'nao json', '']) {
    globalThis.fetch = async () => new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: texto }] } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
    const res = criarRes();
    await handler(criarReq(), res);
    assert.equal(res.statusCode, 502, `esperava 502 para texto=${JSON.stringify(texto)}`);
  }
});

test('erro 429 do Gemini responde 429 e erro 500 responde 502', async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({ error: { message: 'Resource exhausted' } }),
    { status: 429 },
  );
  let res = criarRes();
  await handler(criarReq(), res);
  assert.equal(res.statusCode, 429);

  globalThis.fetch = async () => new Response(
    JSON.stringify({ error: { message: 'Internal failure' } }),
    { status: 500 },
  );
  res = criarRes();
  await handler(criarReq(), res);
  assert.equal(res.statusCode, 502);
});

test('timeout no fetch do Gemini responde 504', async () => {
  globalThis.fetch = async () => {
    const err = new Error('The operation timed out.');
    err.name = 'TimeoutError';
    throw err;
  };
  const res = criarRes();
  await handler(criarReq(), res);

  assert.equal(res.statusCode, 504);
});

test('rate limit bloqueia após 10 requisições do mesmo IP no minuto', async () => {
  const ip = '198.51.100.42';
  globalThis.fetch = async () => new Response(
    JSON.stringify({
      candidates: [{
        content: {
          parts: [{ text: '{"titulo":"T","subtitulo":"S","chamada":"C"}' }],
        },
      }],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );

  for (let i = 0; i < 10; i++) {
    const res = criarRes();
    await handler(criarReq({ headers: { origin: ORIGEM_VALIDA, 'x-forwarded-for': ip } }), res);
    assert.equal(res.statusCode, 200);
  }

  const bloqueado = criarRes();
  await handler(criarReq({ headers: { origin: ORIGEM_VALIDA, 'x-forwarded-for': ip } }), bloqueado);
  assert.equal(bloqueado.statusCode, 429);
});

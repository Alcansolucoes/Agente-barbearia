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

function respostaGeminiMultiOpcao({ fontes } = {}) {
  return {
    candidates: [{
      content: {
        parts: [
          { thought: true, text: 'analisando a imagem...' },
          {
            text: JSON.stringify({
              opcoes: [
                {
                  estilo: 'Luxo',
                  titulo: '  fixação extra forte  ',
                  subtitulo: 'Cera modeladora com acabamento matte',
                  chamada: 'disponível no balcão',
                },
                {
                  estilo: 'Comercial',
                  titulo: 'Cera Vision 130g',
                  subtitulo: 'Segura o penteado o dia inteiro',
                  chamada: 'Leve hoje',
                },
                {
                  estilo: 'Minimalista',
                  titulo: 'Estilo sem esforço',
                  subtitulo: 'Fixação firme e natural',
                  chamada: 'Peça no balcão',
                },
              ],
              promptsVideo: [
                { estilo: 'Luxo', prompt: 'Slow push-in em preto fosco e dourado.' },
                { estilo: 'Comercial', prompt: 'Movimento dinâmico com brilho dourado.' },
                { estilo: 'Minimalista', prompt: 'Fundo escuro limpo com foco no produto.' },
              ],
              promptsImagem: [
                { estilo: 'Luxo', prompt: 'Arte 16:9 luxo preto e dourado.' },
                { estilo: 'Comercial', prompt: 'Arte 16:9 destaque comercial.' },
                { estilo: 'Minimalista', prompt: 'Arte 16:9 estúdio minimalista.' },
              ],
            }),
          },
        ],
      },
      groundingMetadata: fontes ? { groundingChunks: fontes } : undefined,
    }],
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

test('POST válido sem busca ignora thought, envia chave no header e retorna 3 opções e prompts', async () => {
  let chamada;
  globalThis.fetch = async (url, init) => {
    chamada = { url, init };
    return new Response(
      JSON.stringify(respostaGeminiMultiOpcao()),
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
      pesquisar: false,
    },
  });
  const res = criarRes();
  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.titulo, 'FIXAÇÃO EXTRA FORTE');
  assert.equal(res.body.subtitulo, 'Cera modeladora com acabamento matte');
  assert.equal(res.body.chamada, 'DISPONÍVEL NO BALCÃO');
  assert.equal(res.body.opcoes.length, 3);
  assert.equal(res.body.promptsVideo.length, 3);
  assert.equal(res.body.promptsImagem.length, 3);
  assert.deepEqual(res.body.fontes, []);
  assert.equal(res.body.pesquisouWeb, false);

  assert.ok(!chamada.url.includes('chave-teste'), 'chave não deve aparecer na URL');
  assert.equal(chamada.init.headers['x-goog-api-key'], 'chave-teste');
  assert.ok(chamada.init.signal, 'deve definir AbortSignal de timeout');

  const payload = JSON.parse(chamada.init.body);
  assert.equal(payload.tools, undefined, 'não deve enviar tools quando pesquisar=false');
  assert.equal(payload.contents[0].parts[1].inline_data.mime_type, 'image/webp');
  assert.equal(payload.contents[0].parts[1].inline_data.data, 'aGVsbG8=');
  assert.match(payload.contents[0].parts[0].text, /serviço/);
  assert.ok(!payload.contents[0].parts[0].text.includes('"ignore isso"'));
  assert.equal(payload.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(payload.generationConfig.responseSchema.required, ['opcoes', 'promptsVideo', 'promptsImagem']);
});

test('POST com pesquisar=true envia google_search e filtra fontes seguras e únicas', async () => {
  let payloadEnviado;
  globalThis.fetch = async (_url, init) => {
    payloadEnviado = JSON.parse(init.body);
    return new Response(
      JSON.stringify(respostaGeminiMultiOpcao({
        fontes: [
          { web: { uri: 'https://exemplo.com.br/produto', title: 'Exemplo' } },
          { web: { uri: 'https://exemplo.com.br/produto', title: 'Duplicado' } },
          { web: { uri: 'javascript:alert(1)', title: 'Malicioso' } },
          { web: { uri: 'https://outro.com/cera', title: 'Outro' } },
        ],
      })),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const res = criarRes();
  await handler(criarReq({
    body: {
      imagemBase64: IMAGEM_VALIDA,
      mimeType: 'image/jpeg',
      preco: 'R$ 25,00',
      modo: 'PRODUTO',
      pesquisar: true,
    },
  }), res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(payloadEnviado.tools, [{ google_search: {} }]);
  assert.equal(res.body.pesquisouWeb, true);
  assert.deepEqual(res.body.fontes, [
    { titulo: 'Exemplo', url: 'https://exemplo.com.br/produto' },
    { titulo: 'Outro', url: 'https://outro.com/cera' },
  ]);
});

test('se busca Google falhar com 400 ou 429, faz fallback automático sem busca', async () => {
  for (const statusErro of [400, 429]) {
    const chamadas = [];
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      chamadas.push(body);
      if (body.tools) {
        return new Response(JSON.stringify({ error: { message: 'Search unavailable' } }), { status: statusErro });
      }
      return new Response(
        JSON.stringify(respostaGeminiMultiOpcao()),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const res = criarRes();
    await handler(criarReq({
      body: {
        imagemBase64: IMAGEM_VALIDA,
        mimeType: 'image/jpeg',
        pesquisar: true,
      },
    }), res);

    assert.equal(res.statusCode, 200);
    assert.equal(chamadas.length, 2);
    assert.deepEqual(chamadas[0].tools, [{ google_search: {} }]);
    assert.equal(chamadas[1].tools, undefined);
    assert.equal(res.body.pesquisouWeb, false);
    assert.equal(res.body.opcoes.length, 3);
    assert.ok(res.body.aviso, `esperava aviso para status ${statusErro}`);
  }
});

test('resposta JSON null ou inválida do Gemini responde 502', async () => {
  for (const texto of ['null', '[]', '{}', 'nao json', '']) {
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
    JSON.stringify(respostaGeminiMultiOpcao()),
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

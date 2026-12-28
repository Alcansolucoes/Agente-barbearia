// Ponte segura entre o gerador.html (GitHub Pages / Vercel) e a API do Gemini.
// A chave fica na variável de ambiente GEMINI_API_KEY, nunca no código público.

const ORIGENS_PERMITIDAS = [
  'https://alcansolucoes.github.io',
  'https://agente-barbearia.vercel.app',
];
const MODELO = 'gemini-3.5-flash-lite';
const TIPOS_PERMITIDOS = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_CARACTERES_BASE64 = 2_000_000; // ~1,5 MB de imagem
const LIMITE_POR_MINUTO = 10; // por instância da função; ajuda a conter abuso
const JANELA_LIMITE_MS = 60_000;
const MAX_IPS_EM_MEMORIA = 1_000;
const TIMEOUT_GEMINI_MS = 20_000;

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    titulo: { type: 'STRING' },
    subtitulo: { type: 'STRING' },
    chamada: { type: 'STRING' },
  },
  required: ['titulo', 'subtitulo', 'chamada'],
};

const pedidosPorIp = new Map();

function liberarCors(req, res) {
  const origem = req.headers?.origin;
  if (ORIGENS_PERMITIDAS.includes(origem)) {
    res.setHeader('Access-Control-Allow-Origin', origem);
  }
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function obterIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  const valor = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const primeiro = String(valor || '').split(',')[0].trim();
  return primeiro || req.socket?.remoteAddress || 'desconhecido';
}

function limparMapaExpirado(agora) {
  for (const [ip, timestamps] of pedidosPorIp) {
    const ativos = timestamps.filter((t) => agora - t < JANELA_LIMITE_MS);
    if (ativos.length === 0) {
      pedidosPorIp.delete(ip);
    } else if (ativos.length !== timestamps.length) {
      pedidosPorIp.set(ip, ativos);
    }
  }
}

function dentroDoLimite(ip) {
  const agora = Date.now();
  if (pedidosPorIp.size > MAX_IPS_EM_MEMORIA) {
    limparMapaExpirado(agora);
  }

  const recentes = (pedidosPorIp.get(ip) || []).filter((t) => agora - t < JANELA_LIMITE_MS);
  if (recentes.length >= LIMITE_POR_MINUTO) {
    pedidosPorIp.set(ip, recentes);
    return false;
  }

  recentes.push(agora);
  pedidosPorIp.set(ip, recentes);
  return true;
}

function limpar(valor, max) {
  return String(valor ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function limparPreco(valor) {
  return limpar(valor, 40).replace(/["'`\\]/g, '').trim();
}

function montarPrompt(preco, modo) {
  const tipo = String(modo || '').toUpperCase() === 'SERVICO' ? 'serviço' : 'produto';
  const precoTxt = preco ? ` O selo de preço informado é: ${preco}.` : '';
  return `Você é o diretor criativo da Ivan's BarberShop (Cafelândia - PR), uma barbearia.
Analise a foto de um ${tipo} e responda APENAS com JSON válido, sem texto extra, com os campos:
{
  "titulo": "título curto, até 4 palavras, em MAIÚSCULAS",
  "subtitulo": "descrição curta, até 8 palavras",
  "chamada": "chamada final curta, até 4 palavras, em MAIÚSCULAS"
}
Use português do Brasil. Não invente preços nem promessas.${precoTxt}`;
}

function extrairImagem(corpo) {
  if (typeof corpo.imagemBase64 !== 'string') {
    return { erro: 'Envie a foto.', status: 400 };
  }

  const bruto = corpo.imagemBase64.trim();
  if (!bruto) {
    return { erro: 'Envie a foto.', status: 400 };
  }

  const matchDataUri = bruto.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/i);
  const mimeDaUri = matchDataUri ? matchDataUri[1].toLowerCase() : null;
  const mimeInformado = typeof corpo.mimeType === 'string' && corpo.mimeType.trim()
    ? corpo.mimeType.trim().toLowerCase()
    : null;
  const mimeType = mimeDaUri || mimeInformado || 'image/jpeg';

  if (!TIPOS_PERMITIDOS.includes(mimeType)) {
    return { erro: 'Formato de imagem não suportado. Use JPEG, PNG ou WEBP.', status: 400 };
  }

  const semPrefixo = matchDataUri ? bruto.slice(matchDataUri[0].length) : bruto;
  const data = semPrefixo.replace(/\s+/g, '');

  if (!data) {
    return { erro: 'Envie a foto.', status: 400 };
  }
  if (data.length > MAX_CARACTERES_BASE64) {
    return { erro: 'Foto muito grande. Use uma imagem menor.', status: 413 };
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    return { erro: 'Imagem em formato inválido.', status: 400 };
  }

  return { data, mimeType };
}

function extrairTextoResposta(dados) {
  const parts = dados?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((part) => !part?.thought && typeof part?.text === 'string')
    .map((part) => part.text)
    .join('');
}

async function lerErroGemini(resposta) {
  try {
    const corpo = await resposta.text();
    if (!corpo) return '';
    try {
      const json = JSON.parse(corpo);
      return limpar(json?.error?.message || json?.error?.status || corpo, 200);
    } catch {
      return limpar(corpo, 200);
    }
  } catch {
    return '';
  }
}

export default async function handler(req, res) {
  liberarCors(req, res);

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ erro: 'Use POST.' });

  const origem = req.headers?.origin;
  if (origem && !ORIGENS_PERMITIDAS.includes(origem)) {
    return res.status(403).json({ erro: 'Origem não autorizada.' });
  }

  if (!dentroDoLimite(obterIp(req))) {
    return res.status(429).json({ erro: 'Muitas tentativas em pouco tempo. Aguarde um minuto.' });
  }

  const chave = process.env.GEMINI_API_KEY;
  if (!chave) return res.status(500).json({ erro: 'Chave da IA não configurada no servidor.' });

  const corpo = req.body;
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) {
    return res.status(400).json({ erro: 'Corpo da requisição inválido. Envie um JSON.' });
  }

  const imagem = extrairImagem(corpo);
  if (imagem.erro) {
    return res.status(imagem.status).json({ erro: imagem.erro });
  }

  try {
    const resposta = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODELO}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': chave },
      signal: AbortSignal.timeout(TIMEOUT_GEMINI_MS),
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: montarPrompt(limparPreco(corpo.preco), corpo.modo) },
            { inline_data: { mime_type: imagem.mimeType, data: imagem.data } },
          ],
        }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: RESPONSE_SCHEMA,
        },
      }),
    });

    if (!resposta.ok) {
      const detalhe = await lerErroGemini(resposta);
      console.error('Gemini recusou o pedido', resposta.status, detalhe);
      if (resposta.status === 429) {
        return res.status(429).json({ erro: 'A IA atingiu o limite temporário. Aguarde um pouco e tente de novo.' });
      }
      return res.status(502).json({ erro: 'A IA não conseguiu analisar esta foto. Tente outra.' });
    }

    const dados = await resposta.json();
    const texto = extrairTextoResposta(dados);
    if (!texto) {
      return res.status(502).json({ erro: 'A IA não retornou texto para esta foto. Tente outra.' });
    }

    let resultado;
    try {
      resultado = JSON.parse(texto);
    } catch {
      return res.status(502).json({ erro: 'A IA devolveu uma resposta inválida. Tente de novo.' });
    }

    if (!resultado || typeof resultado !== 'object' || Array.isArray(resultado)) {
      return res.status(502).json({ erro: 'A IA devolveu uma resposta inválida. Tente de novo.' });
    }

    return res.status(200).json({
      titulo: limpar(resultado.titulo, 40).toUpperCase(),
      subtitulo: limpar(resultado.subtitulo, 80),
      chamada: limpar(resultado.chamada, 40).toUpperCase(),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      console.error('Timeout ao chamar o Gemini');
      return res.status(504).json({ erro: 'A IA demorou demais para responder. Tente novamente.' });
    }
    console.error('Falha ao chamar o Gemini', err?.message || err);
    return res.status(500).json({ erro: 'Falha ao falar com a IA. Tente novamente.' });
  }
}

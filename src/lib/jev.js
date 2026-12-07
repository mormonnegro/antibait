// Cliente mínimo de la API de TypeSafe (Jev). Mismo formato que el SDK oficial
// @typesafe-ai/sdk: POST {base}/v1/systemone con { model, state, questions }.
// Las preguntas van en inglés porque es el idioma en el que Jev rinde mejor;
// el tweet va tal cual (en el idioma que esté).

export const DEFAULT_API_BASE = 'https://api.typesafe.ai';
export const PRICE_PER_M_INPUT = 0.042; // USD por millón de tokens de entrada (output gratis). ~550 tokens por tweet.

export const QUESTIONS = {
  anger: 'Is `tweet` written to provoke anger or outrage in the people who read it?',
  contempt: 'Does `tweet` insult, mock or demean a person or a group of people?',
  badFaith:
    'Does `tweet` caricature or misrepresent the people it criticizes, instead of engaging with what they actually think or did?',
  bait: 'Is `tweet` written mainly to bait angry replies, quote-tweets or dunks, rather than to inform or share something?',
};

// Para el panel: de qué habla y a quién ataca (preguntas de opción, en la misma consulta).
export const TOPICS = {
  politica: 'Politics, government, elections, politicians or political parties',
  economia: 'Economy, prices, inflation, salaries, taxes, money or jobs',
  deportes: 'Sports, athletes, teams and their fans',
  tecnologia: 'Technology, software, AI, gadgets or tech companies',
  sociedad: 'Social issues: gender, feminism, immigration, religion, crime, education or generations',
  cultura: 'Entertainment, celebrities, influencers, music, TV, movies or food',
  internacional: 'International news, wars or other countries',
  personal: 'Personal life, daily anecdotes, jokes or memes',
  otro: 'Anything else',
};
export const TARGETS = {
  nadie: 'Nobody: it does not attack, mock or blame anyone',
  grupo_politico: 'A political party, an ideology, or its voters and supporters',
  persona: 'A specific person (a politician, a celebrity or another user)',
  fans: 'Fans or users of a team, brand, artist, product or technology',
  identidad: 'A group defined by gender, religion, nationality, region, ethnicity, class or age',
  instituciones: 'The media, journalists, government institutions, big companies or "the elite"',
  otro: 'Some other group',
};
const SCHEMA = 'v2'; // subir si cambian las preguntas: invalida el caché de respuestas

export function buildRequest(text, { model = 'jev-latest', definition = '' } = {}) {
  const questions = {};
  for (const [k, instructions] of Object.entries(QUESTIONS)) questions[k] = { type: 'noul', instructions };
  questions.topic = { type: 'choice', instructions: 'What is `tweet` mainly about?', criteria: TOPICS };
  questions.target = { type: 'choice', instructions: 'Who, if anyone, does `tweet` attack, mock or blame?', criteria: TARGETS };
  const def = definition.trim();
  if (def) {
    questions.custom = {
      type: 'noul',
      instructions: `Does \`tweet\` fit this description of content the reader never wants to see: "${def}"?`,
    };
  }
  return { model, state: { tweet: text }, questions };
}

// Firma de la configuración: si cambia el modelo o tu definición, hay que volver a preguntar.
export function jevSignature({ model = 'jev-latest', definition = '' } = {}) {
  return `${SCHEMA}|${model}|${definition.trim()}`;
}

export function parseAnswers(json) {
  const answers = json?.answers;
  if (!answers || typeof answers !== 'object') throw new Error('Respuesta de Jev sin "answers"');
  const out = {};
  for (const [k, a] of Object.entries(answers)) {
    if (typeof a?.noul === 'number') out[k] = a.noul;
    else if (typeof a?.choice === 'string') out[k] = a.choice; // topic, target
  }
  if (out.anger == null) throw new Error('Respuesta de Jev incompleta');
  return out;
}

export class JevError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function call(path, { apiKey, apiBase = DEFAULT_API_BASE, body, method = 'POST', timeoutMs = 8000 }, fetchImpl) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${apiBase.replace(/\/+$/, '')}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* cuerpo no JSON */ }
    if (!res.ok) {
      const detail = json?.error?.message ?? json?.message ?? json?.detail ?? text.slice(0, 200);
      const hint = res.status === 401 ? 'clave inválida' : res.status === 429 ? 'límite de uso, reintentar luego' : '';
      throw new JevError(`Jev ${res.status}${hint ? ` (${hint})` : ''}: ${detail}`, res.status);
    }
    return json;
  } catch (e) {
    if (e.name === 'AbortError') throw new JevError('Jev no respondió a tiempo', 0);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export async function classifyWithJev(text, settings, fetchImpl = fetch) {
  const json = await call('/v1/systemone', { ...settings, body: buildRequest(text, settings) }, fetchImpl);
  return {
    jev: parseAnswers(json),
    model: json.model ?? settings.model,
    inputTokens: json.usage?.input_tokens ?? 0,
  };
}

export async function listModels(settings, fetchImpl = fetch) {
  const json = await call('/v1/models', { ...settings, method: 'GET' }, fetchImpl);
  return (json?.models ?? []).map((m) => (typeof m === 'string' ? m : m.id ?? m.name)).filter(Boolean);
}

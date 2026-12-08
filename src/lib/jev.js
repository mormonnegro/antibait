// Cliente mínimo de la API de TypeSafe (Jev). Mismo formato que el SDK oficial
// @typesafe-ai/sdk: POST {base}/v1/systemone con { model, state, questions }.
// Las preguntas van en inglés porque es el idioma en el que Jev rinde mejor;
// el tweet va tal cual (en el idioma que esté).

export const DEFAULT_API_BASE = 'https://api.typesafe.ai';
export const PRICE_PER_M_INPUT = 0.042; // USD por millón de tokens de entrada (output gratis).

export const QUESTIONS = {
  anger: 'Is `tweet` written to provoke anger or outrage in the people who read it?',
  contempt: 'Does `tweet` insult, mock or demean a person or a group of people?',
  badFaith:
    'Does `tweet` caricature or misrepresent the people it criticizes, instead of engaging with what they actually think or did?',
  bait: 'Is `tweet` written mainly to bait angry replies, quote-tweets or dunks, rather than to inform or share something?',
};

// Fuera de X el contenido es de otro tipo: un post de un foro, un comentario o un titular
// (diarios, blogs, títulos de video). Las preguntas son las mismas adaptadas, y a los
// titulares y posts se les suma la de clickbait. Los tweets siguen con las de siempre
// (así no se invalida lo que ya está en caché).
const CLICKBAIT = (n) =>
  `Does \`${n}\` withhold or exaggerate key information to make people click (a curiosity gap, a teaser, or a sensational promise the content probably does not keep)?`;
export const KINDS = {
  tweet: { noun: 'tweet', questions: QUESTIONS },
  post: {
    noun: 'post',
    questions: {
      anger: 'Is `post` written to provoke anger or outrage in the people who read it?',
      contempt: 'Does `post` insult, mock or demean a person or a group of people?',
      badFaith: 'Does `post` caricature or misrepresent the people it criticizes, instead of engaging with what they actually think or did?',
      bait: 'Is `post` written mainly to bait angry replies or pile-ons, rather than to inform or share something?',
      clickbait: CLICKBAIT('post'),
    },
  },
  comment: {
    noun: 'comment',
    questions: {
      anger: 'Is `comment` written to provoke anger or outrage in the people who read it?',
      contempt: 'Does `comment` insult, mock or demean a person or a group of people?',
      badFaith: 'Does `comment` caricature or misrepresent the people it criticizes, instead of engaging with what they actually think or did?',
      bait: 'Is `comment` written mainly to bait angry replies, rather than to add something to the conversation?',
    },
  },
  headline: {
    noun: 'headline',
    questions: {
      anger: 'Is `headline` written to provoke anger or outrage in the people who read it?',
      contempt: 'Does `headline` insult, mock or demean a person or a group of people?',
      badFaith: 'Does `headline` caricature or misrepresent the people it is about, instead of describing what they actually think or did?',
      bait: 'Is `headline` written mainly to make people angry enough to click, share or comment, rather than to inform?',
      clickbait: CLICKBAIT('headline'),
    },
  },
};
const kindOf = (k) => KINDS[k] ?? KINDS.tweet;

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

export function buildRequest(text, { model = 'jev-latest', definition = '', kind = 'tweet' } = {}) {
  const { noun, questions: qs } = kindOf(kind);
  const questions = {};
  for (const [k, instructions] of Object.entries(qs)) questions[k] = { type: 'noul', instructions };
  questions.topic = { type: 'choice', instructions: `What is \`${noun}\` mainly about?`, criteria: TOPICS };
  questions.target = { type: 'choice', instructions: `Who, if anyone, does \`${noun}\` attack, mock or blame?`, criteria: TARGETS };
  const def = definition.trim();
  if (def) {
    questions.custom = {
      type: 'noul',
      instructions: `Does \`${noun}\` fit this description of content the reader never wants to see: "${def}"?`,
    };
  }
  return { model, state: { [noun]: text }, questions };
}

// Firma de la configuración: si cambia el modelo, tu definición o el tipo de contenido,
// hay que volver a preguntar. Los tweets conservan la firma de antes.
export function jevSignature({ model = 'jev-latest', definition = '', kind = 'tweet' } = {}) {
  const base = `${SCHEMA}|${model}|${definition.trim()}`;
  return KINDS[kind] && kind !== 'tweet' ? `${base}|${kind}` : base;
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

// Varios posts en una sola consulta: cada uno con su nombre (tweet1, headline2…) y sus preguntas
// con sufijo (anger_1, topic_2…). Cada consulta paga unos 260 tokens fijos; en lote se reparten.
// Medido con 32 tweets: las mismas decisiones que de a uno (diferencia promedio 0,03).
export function buildBatchRequest(items, settings = {}) {
  if (items.length === 1) return buildRequest(items[0].text, { ...settings, kind: items[0].kind });
  const state = {};
  const questions = {};
  items.forEach(({ text, kind }, i) => {
    const one = buildRequest(text, { ...settings, kind });
    const [[noun, t]] = Object.entries(one.state);
    const name = `${noun}${i + 1}`;
    state[name] = t;
    for (const [k, q] of Object.entries(one.questions)) {
      questions[`${k}_${i + 1}`] = { ...q, instructions: q.instructions.replaceAll(`\`${noun}\``, `\`${name}\``) };
    }
  });
  return { model: settings.model ?? 'jev-latest', state, questions };
}

// Las respuestas de cada post del lote (o el error, si a ese le faltan).
export function parseBatchAnswers(json, n) {
  const each = (fn) => { try { return fn(); } catch (e) { return e; } };
  if (n === 1) return [each(() => parseAnswers(json))];
  const answers = json?.answers;
  if (!answers || typeof answers !== 'object') throw new Error('Respuesta de Jev sin "answers"');
  return Array.from({ length: n }, (_, i) => {
    const suf = `_${i + 1}`;
    const own = Object.entries(answers).filter(([k]) => k.endsWith(suf)).map(([k, a]) => [k.slice(0, -suf.length), a]);
    return each(() => parseAnswers({ answers: Object.fromEntries(own) }));
  });
}

export async function classifyBatch(items, settings, fetchImpl = fetch) {
  const body = buildBatchRequest(items, settings);
  const json = await call('/v1/systemone', { ...settings, body, timeoutMs: 8000 + 1000 * (items.length - 1) }, fetchImpl);
  return {
    results: parseBatchAnswers(json, items.length),
    model: json.model ?? settings.model,
    inputTokens: json.usage?.input_tokens ?? 0,
  };
}

export async function listModels(settings, fetchImpl = fetch) {
  const json = await call('/v1/models', { ...settings, method: 'GET' }, fetchImpl);
  return (json?.models ?? []).map((m) => (typeof m === 'string' ? m : m.id ?? m.name)).filter(Boolean);
}

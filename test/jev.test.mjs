import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRequest, classifyWithJev, jevSignature, listModels, parseAnswers } from '../src/lib/jev.js';

test('fuera de X: post, comentario y titular (con clickbait); el tweet no cambia', () => {
  const head = buildRequest('No vas a creer lo que dijo', { kind: 'headline' });
  assert.deepEqual(head.state, { headline: 'No vas a creer lo que dijo' });
  assert.ok(head.questions.clickbait);
  for (const q of Object.values(head.questions)) assert.match(q.instructions, /`headline`/);
  const post = buildRequest('texto', { kind: 'post' });
  assert.deepEqual(post.state, { post: 'texto' });
  assert.ok(post.questions.clickbait);
  const comment = buildRequest('texto', { kind: 'comment' });
  assert.deepEqual(comment.state, { comment: 'texto' });
  assert.equal(comment.questions.clickbait, undefined);
  // un tipo desconocido cae en tweet
  assert.deepEqual(buildRequest('x', { kind: 'raro' }).state, { tweet: 'x' });
  // la firma del caché de tweets es la de antes; los demás tipos tienen la suya
  assert.equal(jevSignature({}), jevSignature({ kind: 'tweet' }));
  assert.ok(!jevSignature({}).includes('|tweet'));
  assert.notEqual(jevSignature({ kind: 'headline' }), jevSignature({ kind: 'post' }));
  assert.notEqual(jevSignature({ kind: 'headline' }), jevSignature({}));
});

test('arma el pedido con el formato del SDK oficial', () => {
  const body = buildRequest('Los de X son todos unos chorros', { model: 'jev-1.14.0' });
  assert.equal(body.model, 'jev-1.14.0');
  assert.deepEqual(body.state, { tweet: 'Los de X son todos unos chorros' });
  assert.deepEqual(Object.keys(body.questions), ['anger', 'contempt', 'badFaith', 'bait', 'topic', 'target']);
  for (const q of Object.values(body.questions)) assert.match(q.instructions, /`tweet`/);
  assert.equal(body.questions.anger.type, 'noul');
  assert.equal(body.questions.topic.type, 'choice');
  assert.ok(body.questions.target.criteria.nadie);
  const withDef = buildRequest('hola', { definition: '  peleas de fútbol  ' });
  assert.match(withDef.questions.custom.instructions, /"peleas de fútbol"/);
  assert.notEqual(jevSignature({ definition: 'a' }), jevSignature({ definition: 'b' }));
});

test('llama a /v1/systemone y lee las respuestas', async () => {
  let seen;
  const fakeFetch = async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({
      model: 'jev-1.14.0',
      answers: { anger: { type: 'noul', noul: 0.91 }, contempt: { type: 'noul', noul: 0.4 }, badFaith: { type: 'noul', noul: 0.7 }, bait: { type: 'noul', noul: 0.8 },
        topic: { type: 'choice', choice: 'deportes', confidence: 1, probabilities: { deportes: 1 } }, target: { type: 'choice', choice: 'fans', confidence: 1, probabilities: { fans: 1 } } },
      usage: { input_tokens: 142, output_tokens: 0 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const r = await classifyWithJev('tweet', { apiKey: 'k', apiBase: 'https://api.typesafe.ai/', model: 'jev-latest' }, fakeFetch);
  assert.equal(seen.url, 'https://api.typesafe.ai/v1/systemone');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers.Authorization, 'Bearer k');
  assert.deepEqual(r.jev, { anger: 0.91, contempt: 0.4, badFaith: 0.7, bait: 0.8, topic: 'deportes', target: 'fans' });
  assert.equal(r.inputTokens, 142);
});

test('errores legibles', async () => {
  const f401 = async () => new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 });
  await assert.rejects(classifyWithJev('t', { apiKey: 'mala' }, f401), /401 \(clave inválida\): Invalid API key/);
  assert.throws(() => parseAnswers({}), /sin "answers"/);
  const fModels = async () => new Response(JSON.stringify({ models: [{ id: 'jev-1.14.0' }, 'jev-latest'] }), { status: 200 });
  assert.deepEqual(await listModels({ apiKey: 'k' }, fModels), ['jev-1.14.0', 'jev-latest']);
});

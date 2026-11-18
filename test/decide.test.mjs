import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDecider } from '../src/decide.mjs';

const request = {
  state: { text: 'hello' },
  questions: {
    kind: { type: 'choice', instructions: 'k', criteria: { a1: 'x', b1: 'y' } },
    ok: { type: 'noul', instructions: 'o' },
    lvl: { type: 'score', instructions: 's', criteria: ['lo', 'mid', 'hi'] },
  },
};
const good = {
  model: 'm',
  answers: {
    kind: { type: 'choice', choice: 'a1', probabilities: { a1: 0.8, b1: 0.2 }, confidence: 0.8 },
    ok: { type: 'noul', noul: 0.9, confidence: 0.9 },
    lvl: { type: 'score', score: 1.2, probabilities: { 0: 0.1, 1: 0.6, 2: 0.3 }, confidence: 0.6 },
  },
};
const reply = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });
const expected = {
  kind: { type: 'choice', choice: 'a1', probabilities: { a1: 0.8, b1: 0.2 }, confidence: 0.8 },
  ok: { type: 'noul', yes: 0.9, confidence: 0.9 },
  lvl: { type: 'score', score: 1.2, confidence: 0.6 },
};

test('hosted and local shapes give the same answers', async () => {
  const hosted = createDecider({ DECISIONS_URL: 'https://openrouter.ai/api/alpha/decisions', DECISIONS_MODEL: 'm' }, reply(good));
  const local = createDecider({ DECISIONS_URL: 'http://127.0.0.1:8090/v1/systemone' }, reply({ ...good, answers: { ...good.answers, ok: { type: 'noul', noul: 0.9 } } }));
  assert.equal(hosted.backend, 'hosted');
  assert.equal(local.backend, 'local');
  assert.deepEqual(await hosted.decide(request), expected);
  // A local noul answer has no confidence, so it is derived from the probability.
  assert.deepEqual(await local.decide(request), { ...expected, ok: { type: 'noul', yes: 0.9, confidence: 0.8 } });
});

test('backend none and private hosts', async () => {
  const none = createDecider({}, async () => assert.fail('no call'));
  assert.equal(none.backend, 'none');
  assert.equal(await none.decide(request), null);
  assert.equal(await none.fallback(request), null);
  assert.equal(createDecider({ DECISIONS_URL: 'http://192.168.1.5/x' }).backend, 'local');
  assert.equal(createDecider({ DECISIONS_URL: 'http://localhost:1/x' }).backend, 'local');
});

test('sends model and bearer key', async () => {
  let seen;
  const d = createDecider({ DECISIONS_URL: 'https://h.example/d', DECISIONS_MODEL: 'jev', DECISIONS_API_KEY: 'k' }, async (u, init) => {
    seen = { u, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify(good));
  });
  await d.decide(request);
  assert.equal(seen.body.model, 'jev');
  assert.equal(seen.init.headers.authorization, 'Bearer k');
});

test('a refusal or a bad type leaves the other answers', async () => {
  const body = { answers: { ...good.answers, kind: { type: 'refusal' }, lvl: { type: 'choice' } } };
  const d = createDecider({ DECISIONS_URL: 'https://h.example/d' }, reply(body));
  assert.deepEqual(await d.decide(request), { ok: expected.ok });
  const all = createDecider({ DECISIONS_URL: 'https://h.example/d' }, reply({ answers: { kind: { type: 'refusal' } } }));
  assert.equal(await all.decide(request), null);
});

test('500, timeout and invalid JSON give null', async () => {
  const env = { DECISIONS_URL: 'https://h.example/d' };
  assert.equal(await createDecider(env, reply({}, 500)).decide(request), null);
  assert.equal(await createDecider(env, async () => { throw new DOMException('t', 'TimeoutError'); }).decide(request), null);
  assert.equal(await createDecider(env, async () => new Response('not json')).decide(request), null);
});

test('images only with DECISIONS_IMAGES=1, in each backend form', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rc-'));
  const png = join(dir, 'a.png');
  writeFileSync(png, 'abc');
  const run = async (env) => {
    let body;
    await createDecider(env, async (u, init) => { body = JSON.parse(init.body); return new Response(JSON.stringify(good)); }).decide({ ...request, images: [png] });
    return body;
  };
  const off = await run({ DECISIONS_URL: 'https://h.example/d' });
  assert.deepEqual(off.state, request.state);
  assert.equal(off.images, undefined);
  const hosted = await run({ DECISIONS_URL: 'https://h.example/d', DECISIONS_IMAGES: '1' });
  assert.equal(hosted.images, undefined);
  assert.equal(hosted.state[1].image_url.url, 'data:image/png;base64,YWJj');
  const local = await run({ DECISIONS_URL: 'http://127.0.0.1:1/v1/systemone', DECISIONS_IMAGES: '1' });
  assert.deepEqual(local.images, ['data:image/png;base64,YWJj']);
});

test('fallback validates against the questions', async () => {
  const chat = (content) => async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }));
  const env = { FALLBACK_LLM_URL: 'https://llm.example/v1/chat/completions' };
  const d = createDecider(env, chat('```json\n{"kind":"a1","ok":true,"lvl":2}\n```'));
  const a = await d.fallback(request);
  assert.equal(a.kind.choice, 'a1');
  assert.equal(a.kind.confidence, 0.6);
  assert.equal(a.ok.yes, 1);
  assert.equal(a.lvl.score, 2);
  const bad = await createDecider(env, chat('{"kind":"zz","ok":"yes","lvl":7}')).fallback(request);
  assert.equal(bad, null);
  const part = await createDecider(env, chat('{"kind":"zz","ok":false,"lvl":0}')).fallback(request);
  assert.deepEqual(Object.keys(part), ['ok', 'lvl']);
  assert.equal(await createDecider(env, chat('nope')).fallback(request), null);
});

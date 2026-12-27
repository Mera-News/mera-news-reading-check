import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answer, createDecider, KeyRefused } from '../src/decide.mjs';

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

// Answers each call with the next of `replies` (a function may throw) and keeps when it was called.
const inTurn = (...replies) => {
  const at = [];
  const fetchImpl = async () => { const next = replies[Math.min(at.length, replies.length - 1)]; at.push(Date.now()); return next(); };
  return { at, fetchImpl };
};
const ok = () => new Response(JSON.stringify(good));

// Stands in for the waits between tries, and keeps how long each was.
const waits = () => { const ms = []; return { ms, pause: async (n) => { ms.push(n); } }; };
const between = (n, low, high) => assert.ok(n >= low && n <= high, `${n} is not from ${low} to ${high}`);

test('a failure that may pass is tried three times in all, after about 2 and 8 seconds, and one that will not is not', async () => {
  const env = { DECISIONS_URL: 'https://h.example/d' };
  const passing = [
    () => new Response('', { status: 429 }), () => new Response('', { status: 503 }), () => new Response('{"answers":'),
    () => { throw new DOMException('t', 'TimeoutError'); }, () => { throw new TypeError('fetch failed'); },
  ];
  for (const fail of passing) {
    const { at, fetchImpl } = inTurn(fail, fail, ok);
    const { ms, pause } = waits();
    assert.deepEqual(await createDecider(env, fetchImpl, pause).decide(request), expected);
    assert.equal(at.length, 3);
    between(ms[0], 2000, 3000);
    between(ms[1], 8000, 12000);
  }
  const always = inTurn(() => new Response('', { status: 429 }));
  assert.equal(await createDecider(env, always.fetchImpl, waits().pause).decide(request), null);
  assert.equal(always.at.length, 3);
  const wrong = inTurn(() => new Response('', { status: 400 }), ok);
  assert.equal(await createDecider(env, wrong.fetchImpl, waits().pause).decide(request), null);
  assert.equal(wrong.at.length, 1);
});

test('the wait before a try is at least the one the endpoint asks for, in seconds or as a date, and never past the time given', async () => {
  const env = { DECISIONS_URL: 'https://h.example/d' };
  const busy = (after) => () => new Response('', { status: 429, headers: { 'retry-after': after } });
  const waited = async (after, more = {}) => {
    const { at, fetchImpl } = inTurn(busy(after), ok);
    const { ms, pause } = waits();
    await createDecider(env, fetchImpl, pause).decide({ ...request, ...more });
    return [at.length, ms[0]];
  };
  between((await waited('20'))[1], 20000, 21000);
  between((await waited(new Date(Date.now() + 20000).toUTCString()))[1], 18000, 21000);
  between((await waited(new Date(Date.now() - 20000).toUTCString()))[1], 2000, 3000);
  assert.deepEqual(await waited('3600'), [1, undefined]);
  assert.deepEqual(await waited('20', { until: Date.now() + 15000 }), [1, undefined]);
  assert.equal((await waited('20', { until: Date.now() + 30000 }))[0], 2);
});

test('says whether a model is set, at either endpoint', () => {
  assert.equal(createDecider({}).configured, false);
  assert.equal(createDecider({ DECISIONS_URL: 'https://h.example/d' }).configured, true);
  assert.equal(createDecider({ FALLBACK_LLM_URL: 'https://h.example/c' }).configured, true);
});

test('500, timeout and invalid JSON give null', async () => {
  const env = { DECISIONS_URL: 'https://h.example/d' };
  assert.equal(await createDecider(env, reply({}, 500), waits().pause).decide(request), null);
  assert.equal(await createDecider(env, async () => { throw new DOMException('t', 'TimeoutError'); }, waits().pause).decide(request), null);
  assert.equal(await createDecider(env, async () => new Response('not json'), waits().pause).decide(request), null);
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

// One fetch for both endpoints: the decisions API answers `decisions`, the chat API answers with
// `chat(model, keys asked)`. Either may be null for a failure. Every call is kept.
const D_URL = 'https://h.example/d';
const C_URL = 'https://llm.example/v1/chat/completions';
function twoEndpoints({ decisions = good, chat = () => null }) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url === D_URL) {
      calls.push({ to: 'decisions', keys: Object.keys(body.questions) });
      return new Response(JSON.stringify(decisions ?? {}), { status: decisions ? 200 : 400 });
    }
    const text = typeof body.messages[0].content === 'string' ? body.messages[0].content : body.messages[0].content[0].text;
    const keys = [...text.matchAll(/Question "(\w+)"/g)].map((m) => m[1]);
    calls.push({ to: 'chat', model: body.model, keys, text });
    const content = chat(body.model, keys);
    return new Response(JSON.stringify(content ? { choices: [{ message: { content: JSON.stringify(content) } }] } : {}), { status: content ? 200 : 400 });
  };
  return { calls, fetchImpl };
}
const both = { DECISIONS_URL: D_URL, DECISIONS_MODEL: 'm', FALLBACK_LLM_URL: C_URL, FALLBACK_LLM_MODEL: 'small' };
const sure = { kind: { answer: 'b1', confidence: 0.9 }, ok: { answer: false, confidence: 0.85 }, lvl: { answer: 2, confidence: 0.7 } };
const only = (keys) => Object.fromEntries(keys.map((k) => [k, sure[k]]));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test('a chat answer carries the confidence the model gives, and a bare answer keeps 0.6', async () => {
  const { calls, fetchImpl } = twoEndpoints({ chat: () => ({ ...sure, lvl: 2 }) });
  const a = await createDecider({ FALLBACK_LLM_URL: C_URL }, fetchImpl).fallback(request);
  assert.match(calls[0].text, /"answer"/);
  assert.match(calls[0].text, /"confidence"/);
  assert.equal(a.kind.choice, 'b1');
  assert.equal(a.kind.confidence, 0.9);
  near(a.kind.probabilities.b1, 0.9);
  near(a.kind.probabilities.a1, 0.1);
  near(a.ok.yes, 0.15);
  assert.equal(a.ok.confidence, 0.85);
  assert.deepEqual(a.lvl, { type: 'score', score: 2, confidence: 0.6 });
  // A confidence that is no number from 0 to 1 is not taken.
  const odd = twoEndpoints({ chat: () => ({ kind: { answer: 'a1', confidence: 7 } }) });
  assert.equal((await createDecider({ FALLBACK_LLM_URL: C_URL }, odd.fetchImpl).fallback(request)).kind.confidence, 0.6);
});

test('without DECISIONS_CHAT_KEYS the decisions endpoint is asked first and the chat endpoint only when it fails', async () => {
  const up = twoEndpoints({ chat: (model, keys) => only(keys) });
  const first = await answer(createDecider(both, up.fetchImpl), request);
  assert.deepEqual(up.calls.map((c) => c.to), ['decisions']);
  assert.deepEqual(first, { answers: expected, by: { kind: 'decision', ok: 'decision', lvl: 'decision' }, models: { kind: 'm', ok: 'm', lvl: 'm' } });
  const down = twoEndpoints({ decisions: null, chat: (model, keys) => only(keys) });
  const second = await answer(createDecider(both, down.fetchImpl), request);
  assert.deepEqual(down.calls.map((c) => c.to), ['decisions', 'chat']);
  assert.deepEqual(second.by, { kind: 'llm', ok: 'llm', lvl: 'llm' });
  assert.deepEqual(second.models, { kind: 'small', ok: 'small', lvl: 'small' });
  const none = await answer(createDecider({}, async () => assert.fail('no call')), request);
  assert.deepEqual(none, { answers: null, by: {}, models: {} });
});

test('DECISIONS_CHAT_KEYS sends those keys to the chat endpoint, the rest to the decisions endpoint, and merges', async () => {
  const { calls, fetchImpl } = twoEndpoints({ chat: (model, keys) => only(keys) });
  const d = createDecider({ ...both, DECISIONS_CHAT_KEYS: 'kind, lvl' }, fetchImpl);
  const got = await answer(d, request);
  assert.deepEqual(calls.map((c) => [c.to, c.keys]).sort(), [['chat', ['kind', 'lvl']], ['decisions', ['ok']]]);
  assert.deepEqual(got.by, { kind: 'llm', ok: 'decision', lvl: 'llm' });
  assert.deepEqual(got.models, { kind: 'small', ok: 'm', lvl: 'small' });
  assert.equal(got.answers.kind.choice, 'b1');
  assert.deepEqual(got.answers.ok, expected.ok);
  assert.deepEqual(got.answers.lvl, { type: 'score', score: 2, confidence: 0.7 });
});

test('each half falls back to the other endpoint when its own gives no usable answer', async () => {
  const chatDown = twoEndpoints({ chat: () => null });
  const a = await answer(createDecider({ ...both, DECISIONS_CHAT_KEYS: 'kind' }, chatDown.fetchImpl), request);
  assert.deepEqual(chatDown.calls.map((c) => [c.to, c.keys]).sort(), [['chat', ['kind']], ['decisions', ['kind']], ['decisions', ['ok', 'lvl']]].sort());
  assert.deepEqual(a.by, { kind: 'decision', ok: 'decision', lvl: 'decision' });
  assert.deepEqual(a.answers, expected);
  const decisionsDown = twoEndpoints({ decisions: null, chat: (model, keys) => only(keys) });
  const b = await answer(createDecider({ ...both, DECISIONS_CHAT_KEYS: 'kind' }, decisionsDown.fetchImpl), request);
  assert.deepEqual(b.by, { kind: 'llm', ok: 'llm', lvl: 'llm' });
});

test('DECISIONS_CHAT_MODELS names a chat model per key, and the others use FALLBACK_LLM_MODEL', async () => {
  const { calls, fetchImpl } = twoEndpoints({ chat: (model, keys) => only(keys) });
  const d = createDecider({ ...both, DECISIONS_CHAT_KEYS: 'kind,ok', DECISIONS_CHAT_MODELS: '{"kind":"big"}' }, fetchImpl);
  const got = await answer(d, request);
  assert.deepEqual(calls.filter((c) => c.to === 'chat').map((c) => [c.model, c.keys]).sort(), [['big', ['kind']], ['small', ['ok']]]);
  assert.deepEqual(got.models, { kind: 'big', ok: 'small', lvl: 'm' });
  // A value that is not JSON names no model.
  const plain = createDecider({ ...both, DECISIONS_CHAT_KEYS: 'kind', DECISIONS_CHAT_MODELS: 'big' }, twoEndpoints({ chat: (model, keys) => only(keys) }).fetchImpl);
  assert.equal((await answer(plain, request)).models.kind, 'small');
});

test('a decider with no routing of its own is asked as before', async () => {
  const fake = { backend: 'local', model: 'fake', decide: async () => ({ ok: expected.ok }), fallback: async () => assert.fail('no call') };
  assert.deepEqual(await answer(fake, request), { answers: { ok: expected.ok }, by: { ok: 'decision' }, models: { ok: 'fake' } });
});

test('a chat key that got no usable answer is put to the decisions endpoint, though the chat endpoint answered another key', async () => {
  // The model named for `kind` fails while the default chat model answers `ok`.
  const one = twoEndpoints({ chat: (model, keys) => (model === 'big' ? null : only(keys)) });
  const a = await answer(createDecider({ ...both, DECISIONS_CHAT_KEYS: 'kind,ok', DECISIONS_CHAT_MODELS: '{"kind":"big"}' }, one.fetchImpl), request);
  assert.deepEqual(a.by, { kind: 'decision', ok: 'llm', lvl: 'decision' });
  assert.deepEqual(a.answers.kind, expected.kind);
  assert.ok(one.calls.some((c) => c.to === 'decisions' && c.keys.join() === 'kind'));
  // One chat model answers one key and gives no usable answer for the other.
  const half = twoEndpoints({ chat: () => ({ kind: { answer: 'zz', confidence: 0.9 }, ok: sure.ok }) });
  const b = await answer(createDecider({ ...both, DECISIONS_CHAT_KEYS: 'kind,ok' }, half.fetchImpl), request);
  assert.deepEqual(b.by, { kind: 'decision', ok: 'llm', lvl: 'decision' });
});

test('a refused key stops the work instead of passing as no answer', async () => {
  for (const status of [401, 402, 403]) {
    const d = createDecider({ DECISIONS_URL: 'https://openrouter.ai/api/alpha/decisions', DECISIONS_API_KEY: 'dead' }, reply({ error: { message: 'User not found.' } }, status));
    await assert.rejects(answer(d, request), KeyRefused);
  }
  const chat = createDecider({ FALLBACK_LLM_URL: 'https://chat.test/v1', FALLBACK_LLM_API_KEY: 'dead' }, reply({}, 401));
  await assert.rejects(answer(chat, request), KeyRefused);
  // Any other failure is still no answer.
  assert.equal(await createDecider({ DECISIONS_URL: 'https://openrouter.ai/api/alpha/decisions' }, reply({}, 500), waits().pause).decide(request), null);
});

test('a 403 stops the work only when a plain question is refused too, and that is asked once', async () => {
  const seen = [];
  const endpoint = (plain) => async (url, init) => {
    const text = init.body;
    seen.push(text.includes('hello') ? 'page' : 'plain');
    return text.includes('hello') ? new Response('{}', { status: 403 }) : plain();
  };
  const env = { DECISIONS_URL: 'https://h.example/d', DECISIONS_MODEL: 'm' };
  const page = createDecider(env, endpoint(() => new Response(JSON.stringify(good))), waits().pause);
  assert.deepEqual(await Promise.all([page.decide(request), page.decide(request)]), [null, null]);
  assert.equal(await page.decide(request), null);
  assert.deepEqual(seen.toSorted(), ['page', 'page', 'page', 'plain']);
  seen.length = 0;
  const key = createDecider(env, endpoint(() => new Response('{}', { status: 403 })), waits().pause);
  await assert.rejects(key.decide(request), KeyRefused);
  // The chat endpoint has a key of its own, and a check of its own.
  const chat = createDecider({ FALLBACK_LLM_URL: C_URL }, endpoint(() => new Response('{}')), waits().pause);
  assert.equal(await chat.fallback(request), null);
  // A refused key is one at once.
  seen.length = 0;
  await assert.rejects(createDecider(env, async () => { seen.push('page'); return new Response('{}', { status: 401 }); }).decide(request), KeyRefused);
  assert.deepEqual(seen, ['page']);
});

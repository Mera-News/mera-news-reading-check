import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';

const TIMEOUT_MS = 15000;
// A chat model writes its answer out, and one that reads a picture first takes longer still.
const CHAT_TIMEOUT_MS = 45000;
// What a chat answer that comes with no confidence of its own is given.
const CHAT_CONFIDENCE = 0.6;
// The waits before the second and the third try of a call that failed, each with up to half as much again,
// and how long after the first a try can still start when the request sets no `until`.
const WAITS_MS = [2000, 8000];
const TRIES_MS = 60000;
const KEY_REFUSED = [401, 402, 403];
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

function isLocalHost(host) {
  host = host.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local')) return true;
  if (isIP(host) === 6) return host === '::1' || /^f[cd]/i.test(host) || /^fe80/i.test(host);
  const [a, b] = host.split('.').map(Number);
  return isIP(host) === 4 && (a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254));
}

async function dataUrls(paths) {
  return Promise.all(paths.map(async (p) => {
    const ext = p.split('.').pop().toLowerCase();
    return `data:${MIME[ext] ?? 'image/png'};base64,${(await readFile(p)).toString('base64')}`;
  }));
}

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

// One answer from either endpoint (same shape), or null when it is not usable for this question.
function normalise(a, q) {
  if (!a || typeof a !== 'object' || a.type !== q.type) return null;
  if (q.type === 'choice') {
    if (typeof a.choice !== 'string' || !(a.choice in q.criteria) || !a.probabilities || typeof a.probabilities !== 'object') return null;
    const probabilities = {};
    for (const k of Object.keys(q.criteria)) {
      if (!isNum(a.probabilities[k])) return null;
      probabilities[k] = a.probabilities[k];
    }
    return { type: 'choice', choice: a.choice, probabilities, confidence: isNum(a.confidence) ? a.confidence : Math.max(...Object.values(probabilities)) };
  }
  if (q.type === 'score') {
    if (!isNum(a.score) || a.score < 0 || a.score > q.criteria.length - 1) return null;
    return { type: 'score', score: a.score, confidence: isNum(a.confidence) ? a.confidence : 0 };
  }
  if (q.type === 'noul') {
    if (!isNum(a.noul) || a.noul < 0 || a.noul > 1) return null;
    return { type: 'noul', yes: a.noul, confidence: isNum(a.confidence) ? a.confidence : Math.abs(2 * a.noul - 1) };
  }
  return null;
}

// The endpoint refused the key, or its account is out of credit. Every later question would be
// refused too, and a box judged by rules alone is not the box a model would have judged, so the run
// stops rather than go on without one.
export class KeyRefused extends Error {}

// What the Retry-After header asks for, seconds or a date, in ms. Null when it asks for no wait.
function retryAfter(header) {
  const ms = Number(header) * 1000 || Date.parse(header) - Date.now();
  return ms > 0 ? ms : null;
}

// A failure that may pass (too many calls, the endpoint's own fault, no reply in time, a reply cut short)
// is tried again after each of the waits, as long as the next try starts before `until`. The random part
// keeps visits that were turned away together from coming back together.
// A 403 can be about what the question holds. It is the key that is refused when `plain`, a question
// that holds nothing of a page, is refused too: that is asked once per endpoint, kept in `checked`.
async function post({ fetchImpl, pause, checked }, url, headers, body, plain, timeout = TIMEOUT_MS, until = Date.now() + TRIES_MS) {
  const send = (what) => fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(what),
    signal: AbortSignal.timeout(timeout),
  });
  for (const wait of [...WAITS_MS, null]) {
    let asked = null;
    try {
      const res = await send(body);
      if (res.status === 403) checked[url] ??= send(plain).then((r) => KEY_REFUSED.includes(r.status), () => false);
      if (res.status === 403 ? await checked[url] : KEY_REFUSED.includes(res.status)) throw new KeyRefused(`${new URL(url).host} answered ${res.status}`);
      if (res.ok) return await res.json();
      if (res.status !== 429 && res.status < 500) return null;
      asked = retryAfter(res.headers.get('retry-after'));
    } catch (error) {
      if (error instanceof KeyRefused) throw error;
    }
    const ms = (asked ?? wait) + (Math.random() * wait) / 2;
    if (wait === null || Date.now() + ms > until) return null;
    await pause(ms);
  }
}

const orNull = (answers) => (Object.keys(answers).length ? answers : null);

// Puts one request to a decider's two endpoints. The question keys the decider sends to the chat
// endpoint first (`chatKeys`) go there and the others to the decisions endpoint, at the same
// time. A chat key that comes back with no usable answer is put to the decisions endpoint, whatever
// the chat endpoint answered for the others. The other keys go to the chat endpoint only when the
// decisions endpoint answered none of them, as they did before there were chat keys.
// -> { answers | null, by: { key: 'decision'|'llm' }, models: { key: model|null } }, the last two
// for the keys that were answered.
export async function answer(decider, request) {
  const answers = {};
  const by = {};
  const models = {};
  const put = async (keys, via) => {
    if (!keys.length) return true;
    const part = { ...request, questions: Object.fromEntries(keys.map((k) => [k, request.questions[k]])) };
    const got = via === 'llm' ? await decider.fallback(part) : decider.backend === 'none' ? null : await decider.decide(part);
    for (const k of keys) {
      if (!got?.[k]) continue;
      answers[k] = got[k];
      by[k] = via;
      models[k] = (via === 'llm' ? decider.chatModel?.(k) : decider.model) ?? null;
    }
    return Boolean(got);
  };
  const open = (keys) => keys.filter((k) => !(k in answers));
  const all = Object.keys(request.questions);
  const chat = all.filter((k) => decider.chatKeys?.has(k));
  const rest = all.filter((k) => !chat.includes(k));
  await Promise.all([
    put(chat, 'llm').then(() => put(open(chat), 'decision')),
    put(rest, 'decision').then((ok) => ok || put(rest, 'llm')),
  ]);
  return { answers: orNull(answers), by, models };
}

export function createDecider(env = process.env, fetchImpl = fetch, pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  const calls = { fetchImpl, pause, checked: {} };
  const url = env.DECISIONS_URL || null;
  const model = env.DECISIONS_MODEL || null;
  let backend = 'none';
  if (url) {
    try { backend = isLocalHost(new URL(url).hostname) ? 'local' : 'hosted'; } catch { backend = 'none'; }
  }
  const sendImages = env.DECISIONS_IMAGES === '1';
  const chatKeys = new Set((env.DECISIONS_CHAT_KEYS ?? '').split(',').map((k) => k.trim()).filter(Boolean));
  let chatModels = {};
  try { chatModels = JSON.parse(env.DECISIONS_CHAT_MODELS || '{}') ?? {}; } catch { chatModels = {}; }
  const chatModel = (key) => (typeof chatModels[key] === 'string' && chatModels[key]) || env.FALLBACK_LLM_MODEL || null;

  async function decide(request) {
    if (backend === 'none') return null;
    try {
      const body = { ...(model && { model }), state: request.state, questions: request.questions };
      const images = sendImages && request.images?.length ? await dataUrls(request.images) : [];
      if (backend === 'local') {
        if (images.length) body.images = images;
      } else if (images.length) {
        // Hosted: images ride in the state as parts; a top-level images field is rejected.
        body.state = [typeof request.state === 'string' ? request.state : JSON.stringify(request.state), ...images.map((u) => ({ type: 'image_url', image_url: { url: u } }))];
      }
      const json = await post(calls, url, env.DECISIONS_API_KEY ? { authorization: `Bearer ${env.DECISIONS_API_KEY}` } : {}, body,
        { ...(model && { model }), state: 'One plain sentence.', questions: { ok: { type: 'noul', instructions: 'Is this a sentence?' } } }, TIMEOUT_MS, request.until);
      const answers = {};
      for (const [key, q] of Object.entries(request.questions)) {
        const a = normalise(json?.answers?.[key], q);
        if (a) answers[key] = a;
      }
      return orNull(answers);
    } catch (error) {
      if (error instanceof KeyRefused) throw error;
      return null;
    }
  }

  function describe(q) {
    if (q.type === 'choice') return `one of: ${Object.entries(q.criteria).map(([k, d]) => (d ? `"${k}" (${d})` : `"${k}"`)).join(', ')}`;
    if (q.type === 'score') return `a whole number from 0 to ${q.criteria.length - 1}, where ${q.criteria.map((d, i) => `${i} = ${d}`).join('; ')}`;
    return 'true or false';
  }

  // A chat model reports no probabilities: it is asked how sure it is of each answer, and the
  // rest of the probability is spread over the other options. A bare answer, with no confidence
  // or one that is no number from 0 to 1, is taken at a fixed one.
  function checkReply(raw, q) {
    const said = raw !== null && typeof raw === 'object' && 'answer' in raw;
    const a = said ? raw.answer : raw;
    const sure = said && isNum(raw.confidence) && raw.confidence >= 0 && raw.confidence <= 1 ? raw.confidence : null;
    const confidence = sure ?? CHAT_CONFIDENCE;
    if (q.type === 'choice') {
      if (typeof a !== 'string' || !(a in q.criteria)) return null;
      const others = Object.keys(q.criteria).length - 1;
      const probabilities = Object.fromEntries(Object.keys(q.criteria).map((k) => [k, sure === null || !others ? +(k === a) : k === a ? sure : (1 - sure) / others]));
      return { type: 'choice', choice: a, probabilities, confidence };
    }
    if (q.type === 'score') {
      if (!Number.isInteger(a) || a < 0 || a > q.criteria.length - 1) return null;
      return { type: 'score', score: a, confidence };
    }
    if (typeof a !== 'boolean') return null;
    // An answer the model is less than half sure of says nothing either way.
    const p = sure === null ? 1 : Math.max(sure, 0.5);
    return { type: 'noul', yes: a ? p : 1 - p, confidence };
  }

  // One chat request per model: the keys that share a model are asked together.
  async function fallback(request) {
    if (!env.FALLBACK_LLM_URL) return null;
    const groups = new Map();
    for (const key of Object.keys(request.questions)) groups.set(chatModel(key), [...(groups.get(chatModel(key)) ?? []), key]);
    const parts = await Promise.all([...groups].map(([model, keys]) =>
      chat(model, { ...request, questions: Object.fromEntries(keys.map((k) => [k, request.questions[k]])) })));
    return orNull(Object.assign({}, ...parts));
  }

  async function chat(model, request) {
    try {
      const text = [
        'Read the state and answer every question. Reply with one JSON object only, keyed by question key, with no other text. Give each answer as {"answer": <the answer>, "confidence": <a number from 0 to 1, how sure you are that the answer is right>}.',
        `State:\n${typeof request.state === 'string' ? request.state : JSON.stringify(request.state)}`,
        ...Object.entries(request.questions).map(([k, q]) => `Question "${k}": ${typeof q.instructions === 'string' ? q.instructions : JSON.stringify(q.instructions)}\nAnswer with ${describe(q)}.`),
      ].join('\n\n');
      const images = request.images?.length ? await dataUrls(request.images) : [];
      const content = images.length ? [{ type: 'text', text }, ...images.map((u) => ({ type: 'image_url', image_url: { url: u } }))] : text;
      const json = await post(calls, env.FALLBACK_LLM_URL, env.FALLBACK_LLM_API_KEY ? { authorization: `Bearer ${env.FALLBACK_LLM_API_KEY}` } : {}, {
        ...(model && { model }),
        messages: [{ role: 'user', content }],
        temperature: 0,
      }, { ...(model && { model }), messages: [{ role: 'user', content: 'Reply with OK.' }] }, CHAT_TIMEOUT_MS, request.until);
      const reply = json?.choices?.[0]?.message?.content;
      const raw = typeof reply === 'string' ? reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1) : '';
      const parsed = JSON.parse(raw);
      const answers = {};
      for (const [key, q] of Object.entries(request.questions)) {
        const a = checkReply(parsed?.[key], q);
        if (a) answers[key] = a;
      }
      return answers;
    } catch (error) {
      if (error instanceof KeyRefused) throw error;
      return {};
    }
  }

  return { backend, model, configured: backend !== 'none' || Boolean(env.FALLBACK_LLM_URL), decide, fallback, chatKeys, chatModel };
}

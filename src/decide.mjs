import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';

const TIMEOUT_MS = 15000;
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

async function post(fetchImpl, url, headers, body) {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) return null;
  return res.json();
}

const orNull = (answers) => (Object.keys(answers).length ? answers : null);

export function createDecider(env = process.env, fetchImpl = fetch) {
  const url = env.DECISIONS_URL || null;
  const model = env.DECISIONS_MODEL || null;
  let backend = 'none';
  if (url) {
    try { backend = isLocalHost(new URL(url).hostname) ? 'local' : 'hosted'; } catch { backend = 'none'; }
  }
  const sendImages = env.DECISIONS_IMAGES === '1';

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
      const json = await post(fetchImpl, url, env.DECISIONS_API_KEY ? { authorization: `Bearer ${env.DECISIONS_API_KEY}` } : {}, body);
      const answers = {};
      for (const [key, q] of Object.entries(request.questions)) {
        const a = normalise(json?.answers?.[key], q);
        if (a) answers[key] = a;
      }
      return orNull(answers);
    } catch {
      return null;
    }
  }

  function describe(q) {
    if (q.type === 'choice') return `one of: ${Object.entries(q.criteria).map(([k, d]) => (d ? `"${k}" (${d})` : `"${k}"`)).join(', ')}`;
    if (q.type === 'score') return `a whole number from 0 to ${q.criteria.length - 1}, where ${q.criteria.map((d, i) => `${i} = ${d}`).join('; ')}`;
    return 'true or false';
  }

  // Valid answers get a fixed confidence, because a chat model reports no probabilities.
  function checkReply(a, q) {
    if (q.type === 'choice') {
      if (typeof a !== 'string' || !(a in q.criteria)) return null;
      const probabilities = Object.fromEntries(Object.keys(q.criteria).map((k) => [k, k === a ? 1 : 0]));
      return { type: 'choice', choice: a, probabilities, confidence: 0.6 };
    }
    if (q.type === 'score') {
      if (!Number.isInteger(a) || a < 0 || a > q.criteria.length - 1) return null;
      return { type: 'score', score: a, confidence: 0.6 };
    }
    if (typeof a !== 'boolean') return null;
    return { type: 'noul', yes: a ? 1 : 0, confidence: 0.6 };
  }

  async function fallback(request) {
    if (!env.FALLBACK_LLM_URL) return null;
    try {
      const text = [
        'Read the state and answer every question. Reply with one JSON object only, keyed by question key, with no other text.',
        `State:\n${typeof request.state === 'string' ? request.state : JSON.stringify(request.state)}`,
        ...Object.entries(request.questions).map(([k, q]) => `Question "${k}": ${typeof q.instructions === 'string' ? q.instructions : JSON.stringify(q.instructions)}\nAnswer with ${describe(q)}.`),
      ].join('\n\n');
      const images = request.images?.length ? await dataUrls(request.images) : [];
      const content = images.length ? [{ type: 'text', text }, ...images.map((u) => ({ type: 'image_url', image_url: { url: u } }))] : text;
      const json = await post(fetchImpl, env.FALLBACK_LLM_URL, env.FALLBACK_LLM_API_KEY ? { authorization: `Bearer ${env.FALLBACK_LLM_API_KEY}` } : {}, {
        ...(env.FALLBACK_LLM_MODEL && { model: env.FALLBACK_LLM_MODEL }),
        messages: [{ role: 'user', content }],
        temperature: 0,
      });
      const reply = json?.choices?.[0]?.message?.content;
      const raw = typeof reply === 'string' ? reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1) : '';
      const parsed = JSON.parse(raw);
      const answers = {};
      for (const [key, q] of Object.entries(request.questions)) {
        const a = checkReply(parsed?.[key], q);
        if (a) answers[key] = a;
      }
      return orNull(answers);
    } catch {
      return null;
    }
  }

  return { backend, model, decide, fallback };
}

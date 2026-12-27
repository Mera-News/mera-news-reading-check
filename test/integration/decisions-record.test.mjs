import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDecider } from '../../src/decide.mjs';
import { score } from '../../src/score.mjs';
import { checkSite } from '../../src/walk.mjs';
import { fileId } from '../../src/ids.mjs';
import { articlePage, openFakeWeb, SECRET } from './site.mjs';

// With a record folder set, every request put to a model is kept there with its pictures.

const agent = { token: 'mera-news-reading-check', suffix: 'compatible; mera-news-reading-check/test' };
const box = `<div id="box" style="position:fixed;inset:0;background:#fff;z-index:9;padding:24px"><p>Get our morning letter.</p><button>Sign me up</button><button onclick="window.box.remove()">Not now</button></div>`;

const routes = {
  'https://box.test/story': articlePage({ after: box }),
  // The same page, with its rights reserved.
  'https://reserved.test/story': articlePage({ head: '<meta name="tdm-reservation" content="1">', after: box }),
  // A consent page stands where the article should be, and only the article behind it reserves its rights.
  'https://late.test/story': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Your privacy</title></head><body>
    <div style="position:fixed;inset:0;background:#fff;padding:24px"><p>We use cookies to run this site.</p><button onclick="location.href='/article'">Agree</button></div></body></html>`,
  'https://late.test/article': articlePage({ head: '<meta name="tdm-reservation" content="1">' }),
  'https://plain.test/one': articlePage(),
  'https://plain.test/two': articlePage(),
  'https://twice.test/story': articlePage({ after: box }),
  'https://twice.test/story2': articlePage({ after: box }),
};

const choice = (c, p = 0.9) => ({ type: 'choice', choice: c, probabilities: { [c]: p }, confidence: p });
const decider = {
  backend: 'local', model: 'fake', fallback: async () => null,
  decide: async ({ state, questions }) => {
    if (!questions.kind) return null;
    const agree = Object.keys(state.buttons).find((k) => state.buttons[k] === 'Agree');
    if (agree) return { kind: choice('consent'), has_reject: { type: 'noul', yes: 0.1, confidence: 0.8 }, button: choice('none'), proceed: choice(agree) };
    const out = Object.keys(state.buttons).find((k) => state.buttons[k] === 'Not now');
    return { kind: choice('newsletter'), has_reject: { type: 'noul', yes: 0.9, confidence: 0.8 }, button: choice(out), proceed: choice('none') };
  },
};

let web;
let outDir;
let recordDir;
before(async () => {
  web = await openFakeWeb(routes);
  outDir = await mkdtemp(join(tmpdir(), 'rc-record-out-'));
  recordDir = join(await mkdtemp(join(tmpdir(), 'rc-record-')), 'asked');
});
after(() => web?.browser.close());

const check = (host, { urls = [`https://${host}/story`], ...options } = {}) => checkSite({
  browser: web.browser, site: { id: host, urls }, agent, decider: options.decider ?? decider,
  options: { outDir, fetchText: web.fetchText, recordDir, ...options },
});
const recorded = async (host) => (existsSync(recordDir) ? (await readdir(recordDir)).filter((f) => f.startsWith(fileId(host))) : []);

describe('a record of what the model was asked', () => {
  it('writes one file per request, with the questions, the state, the answers and the pictures', async () => {
    const result = await check('box.test');
    assert.equal(result.visits[0].outcome, 'read');
    const files = await recorded('box.test');
    const asked = await Promise.all(files.filter((f) => f.endsWith('.json')).map(async (f) => JSON.parse(await readFile(join(recordDir, f), 'utf8'))));
    assert.deepEqual(asked.map((a) => a.step), ['blocked_1', 'end']);
    const [first, last] = asked;
    assert.deepEqual([first.site, first.visit, first.by], ['box.test', 1, 'decision']);
    assert.deepEqual(first.by_key, { kind: 'decision', has_reject: 'decision', button: 'decision', proceed: 'decision' });
    assert.deepEqual(first.models, { kind: 'fake', has_reject: 'fake', button: 'fake', proceed: 'fake' });
    // The result names the model behind every question key that was asked, and null where none answered.
    assert.deepEqual(result.judged_with, { backend: 'local', model: 'fake', fallback_llm: false, by_key: { kind: 'fake', has_reject: 'fake', button: 'fake', proceed: 'fake', level: null, end_unclear: null } });
    assert.deepEqual(Object.keys(first.questions), ['kind', 'has_reject', 'button', 'proceed']);
    assert.equal(typeof first.questions.button.instructions, 'string');
    assert.deepEqual(first.questions.button.criteria, { b0: 'Sign me up', b1: 'Not now', none: 'No control does that.' });
    assert.match(first.state.text, /^Get our morning letter\./);
    assert.deepEqual(first.answers.kind, choice('newsletter'));
    assert.deepEqual(first.answers.button.choice, 'b1');
    // The picture the model was sent lies beside the request, under the name the request gives.
    assert.equal(first.images.length, 1);
    assert.ok(files.includes(first.images[0]));
    assert.ok((await readFile(join(recordDir, first.images[0]))).length > 1000);
    // A request no model answered is kept too, so it can be put to another model.
    assert.deepEqual([last.by, last.answers, Object.keys(last.questions)], ['rule', null, ['level', 'end_unclear']]);
    // No article text reaches the record: the questions are about boxes and what follows the text.
    assert.ok(!JSON.stringify(asked).includes(SECRET));
  });

  it('records nothing for a page that reserves its rights, and nothing without a folder', async () => {
    const result = await check('reserved.test');
    assert.equal(result.rights_reserved, true);
    assert.deepEqual(await recorded('reserved.test'), []);
    await check('box.test', { recordDir: null, outDir: await mkdtemp(join(tmpdir(), 'rc-record-off-')) });
    assert.equal((await recorded('box.test')).filter((f) => f.endsWith('.json')).length, 2);
  });

  it('names the endpoint that answered a key when its model was given no name', async () => {
    const result = await check('box.test', { recordDir: null, outDir: await mkdtemp(join(tmpdir(), 'rc-record-unnamed-')), decider: { ...decider, model: null } });
    assert.deepEqual(result.judged_with.by_key, { kind: 'decision', has_reject: 'decision', button: 'decision', proceed: 'decision', level: null, end_unclear: null });
  });

  it('keeps nothing of a site whose article, behind a consent page that was judged, reserves its rights', async () => {
    const result = await check('late.test');
    assert.deepEqual([result.rights_reserved, result.visits[0].outcome, result.visits[0].blockers[0].kind], [true, 'read', 'consent']);
    assert.deepEqual(await recorded('late.test'), []);
  });

  it('keeps nothing of an earlier try at a site beside the records of a later one', async () => {
    await check('twice.test', { urls: ['https://twice.test/story', 'https://twice.test/story2'] });
    assert.equal((await recorded('twice.test')).filter((f) => f.endsWith('.json')).length, 4);
    await check('twice.test');
    assert.equal((await recorded('twice.test')).filter((f) => f.endsWith('.json')).length, 2);
  });

  it('ends a visit as an error when a model that is set gives no answer, whatever it answered before', async () => {
    let asked = 0;
    const endpoint = async (url, init) => {
      if (++asked > 1) return new Response('', { status: 503 });
      const { questions } = JSON.parse(init.body);
      assert.deepEqual(Object.keys(questions), ['level', 'end_unclear']);
      return new Response(JSON.stringify({ answers: {
        level: { type: 'choice', choice: 'none', probabilities: Object.fromEntries(Object.keys(questions.level.criteria).map((k) => [k, +(k === 'none')])) },
        end_unclear: { type: 'score', score: 0, confidence: 0.9 },
      } }));
    };
    const set = createDecider({ DECISIONS_URL: 'https://decisions.test/v1', DECISIONS_MODEL: 'm' }, endpoint, async () => {});
    const result = await check('plain.test', { urls: ['https://plain.test/one', 'https://plain.test/two'], decider: set });
    assert.deepEqual(result.visits.map((v) => [v.outcome, v.reason]), [['read', undefined], ['error', 'model_no_answer']]);
    assert.deepEqual(result.judged_with.by_key, { level: null, end_unclear: null });
    const silent = createDecider({ DECISIONS_URL: 'https://decisions.test/v1' }, async () => new Response('', { status: 503 }), async () => {});
    const none = await check('plain.test', { urls: ['https://plain.test/one'], decider: silent });
    assert.deepEqual([none.status, none.reason, score(none).scores], ['error', 'model_no_answer', null]);
    // With no model set the rules decide, as ever.
    const rules = await check('plain.test', { urls: ['https://plain.test/one'], decider: createDecider({}) });
    assert.deepEqual([rules.status, rules.visits[0].outcome], ['rated', 'read']);
  });
});

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../src/cli.mjs';
import { checkSite } from '../../src/walk.mjs';
import { createDecider } from '../../src/decide.mjs';
import { score } from '../../src/score.mjs';
import { findings } from '../../src/findings.mjs';
import { renderReport, renderIndex } from '../../src/report.mjs';
import { fileId, shardOf } from '../../src/ids.mjs';
import { SECRET, TRANSLATED, articlePage, openFakeWeb } from './site.mjs';

const IDS = ['north.test', 'south.test', 'east.test', 'west.test'];

const routes = {
  translate: TRANSLATED,
  'https://feed.test/rss': {
    contentType: 'application/rss+xml',
    body: '<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title><item><title>Bridge</title><link>https://feed.test/story</link><pubDate>Mon, 16 Nov 2026 10:00:00 GMT</pubDate></item></channel></rss>',
  },
  'https://feed.test/story': articlePage(),
  ...Object.fromEntries(IDS.map((id) => [`https://${id}/story`, articlePage()])),
};

let web;
let deps;
let checked;
before(async () => {
  web = await openFakeWeb(routes);
  checked = [];
  // The real modules, with the synthetic web in place of the network and no decision model.
  deps = {
    openBrowser: async () => ({ newContext: web.browser.newContext, close: async () => {} }),
    createDecider: () => createDecider({}),
    checkSite: (a) => {
      checked.push(a.site.id);
      return checkSite({ ...a, options: { ...a.options, fetchText: web.fetchText } });
    },
    score,
    findings,
    renderReport,
    renderIndex,
  };
});
after(() => web?.browser.close());

const run = async (argv, env = {}) => {
  const lines = [];
  const code = await main(argv, deps, { log: (l) => lines.push(l), env });
  return { code, lines };
};
const tmp = () => mkdtemp(join(tmpdir(), 'rc-cli-int-'));

test('one site from its feed, with no decision model and no proxy, gives a result and a report with the score', async () => {
  const out = await tmp();
  const { code, lines } = await run(['--out', out, '--feed', 'https://feed.test/rss']);
  assert.equal(code, 0, lines.join('\n'));
  const id = fileId('feed.test');
  const text = await readFile(join(out, `${id}.json`), 'utf8');
  const result = JSON.parse(text);
  assert.equal(result.status, 'rated');
  assert.deepEqual(result.judged_with, { backend: 'none', model: null, fallback_llm: false });
  assert.deepEqual(result.egress, { via: 'direct', country: null, fell_back: false });
  assert.equal(result.visits[0].url, 'https://feed.test/story');
  assert.equal(result.visits[0].outcome, 'read');
  assert.equal(result.lead.taps_to_read, 0);
  assert.equal(typeof result.scores.overall, 'number');
  // With rules alone the paywall level is not known, and that is said, not guessed.
  assert.equal(result.scores.criteria.paywall.score, null);
  assert.ok(result.visits[0].low_confidence.includes('paywall.level'));
  assert.ok(!text.includes(SECRET.slice(0, 30)));

  const html = await readFile(join(out, id, 'report.html'), 'utf8');
  assert.ok(html.includes(`<div class="big">${result.scores.overall}</div>`));
  assert.ok(html.includes('data:image/jpeg;base64,'));
  assert.ok(!html.includes(SECRET.slice(0, 30)));
  assert.equal(await readFile(join(out, 'report.html'), 'utf8'), html);
  assert.match(lines.join('\n'), new RegExp(`Overall: ${result.scores.overall}`));
});

test('two shards side by side check each site once, and collect builds one index from both', async () => {
  const out = await tmp();
  const input = join(out, 'sites.jsonl');
  await writeFile(input, IDS.map((id) => JSON.stringify({ id, urls: [`https://${id}/story`] })).join('\n') + '\n');
  checked.length = 0;
  const shard = (i) => run(['--out', out, '--input', input, '--no-translate-pass'], { CLOUD_RUN_TASK_COUNT: '2', CLOUD_RUN_TASK_INDEX: String(i) });
  const runs = await Promise.all([shard(0), shard(1)]);
  for (const r of runs) assert.equal(r.code, 0, r.lines.join('\n'));
  assert.deepEqual([...checked].sort(), [...IDS].sort());
  for (const i of [0, 1]) assert.ok(IDS.some((id) => shardOf(id, 2) === i));
  for (const id of IDS) {
    const result = JSON.parse(await readFile(join(out, `${fileId(id)}.json`), 'utf8'));
    assert.equal(result.status, 'rated', id);
    assert.ok(existsSync(join(out, fileId(id), 'report.html')));
  }

  assert.equal((await run(['collect', '--out', out])).code, 0);
  const rows = (await readFile(join(out, 'results.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => r.id).sort(), [...IDS].sort());
  for (const row of rows) assert.equal(typeof row.overall, 'number');
  const index = await readFile(join(out, 'index.html'), 'utf8');
  for (const id of IDS) assert.equal(index.split(`${fileId(id)}/report.html`).length, 2, id);
});

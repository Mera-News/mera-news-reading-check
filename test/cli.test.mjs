import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.mjs';
import { fileId, shardOf } from '../src/ids.mjs';

class ProxyUnavailable extends Error {}
class KeyRefused extends Error {}

// Fakes at the module seam. `behave(site)` may throw to simulate a failed site.
function fakes(behave = () => {}) {
  const calls = { sites: [], agent: null, options: null, closed: 0 };
  const deps = {
    openBrowser: async () => ({ close: async () => void calls.closed++ }),
    createDecider: () => ({ backend: 'none', model: null }),
    checkSite: async ({ site, agent, options }) => {
      calls.sites.push(site.id);
      calls.agent = agent;
      calls.options = options;
      await behave(site);
      return { id: site.id, input: site, status: 'rated', checked_at: new Date().toISOString(), visits: [], egress: null };
    },
    score: () => ({ scores: { overall: 80, capped: false, criteria: Object.fromEntries(['popups', 'ads', 'paywall', 'structure', 'translation'].map((k) => [k, { score: 80, deductions: [] }])) }, lead: { taps_to_read: 0, first_screen: null, scroll_cost: null } }),
    findings: () => [],
    renderReport: (r) => `<html>${r.id}</html>`,
    renderIndex: (rs) => `<html>${rs.length}</html>`,
  };
  return { deps, calls };
}

const run = async (argv, deps, env = {}) => {
  const lines = [];
  const code = await main(argv, deps, { log: (l) => lines.push(l), env });
  return { code, lines };
};
const tmp = () => mkdtemp(join(tmpdir(), 'rc-cli-'));
const sitesFile = async (dir, ids) => {
  const f = join(dir, 'sites.jsonl');
  await writeFile(f, ids.map((id) => JSON.stringify({ id, feed_url: `https://${id}/rss` })).join('\n') + '\n');
  return f;
};
const seed = (out, id, checked_at) => writeFile(join(out, `${fileId(id)}.json`), JSON.stringify({ id, checked_at }));

test('one site from an article URL writes json, both reports and prints the numbers', async () => {
  const out = await tmp();
  const { deps, calls } = fakes();
  const { code, lines } = await run(['--out', out, 'https://news.example.com/a/1'], deps);
  assert.equal(code, 0);
  assert.deepEqual(calls.sites, ['news.example.com']);
  assert.equal(calls.closed, 1);
  assert.match(calls.agent.suffix, /^compatible; mera-news-reading-check\/\d+\.\d+\.\d+; \+https:\/\/github\.com\/Mera-News\/mera-news-reading-check$/);
  assert.equal(calls.agent.token, 'mera-news-reading-check');
  const id = fileId('news.example.com');
  assert.ok(existsSync(join(out, `${id}.json`)));
  assert.ok(existsSync(join(out, id, 'report.html')));
  assert.equal(await readFile(join(out, 'report.html'), 'utf8'), '<html>news.example.com</html>');
  const text = lines.join('\n');
  assert.match(text, /Taps to read: 0/);
  assert.match(text, /Overall: 80/);
  assert.match(text, /report\.html/);
});

test('arguments: --feed, proxy flags with environment fallback, bad usage', async () => {
  const out = await tmp();
  const { deps, calls } = fakes();
  await run(['--out', out, '--feed', 'https://f.example.org/rss'], deps, { READING_CHECK_PROXY: 'http://p', READING_CHECK_PROXY_COUNTRIES: 'in, br', DECISIONS_RECORD: '/tmp/asked' });
  assert.equal(calls.options.recordDir, '/tmp/asked');
  assert.deepEqual(calls.sites, ['f.example.org']);
  assert.equal(calls.options.proxy, 'http://p');
  assert.deepEqual(calls.options.proxyCountries, ['in', 'br']);
  assert.equal((await run([], deps)).code, 1);
  assert.equal((await run(['--bogus'], deps)).code, 1);
  assert.equal((await run(['--shard', '3/2', '--input', await sitesFile(out, ['a.com'])], deps)).code, 1);
  assert.equal((await run(['https://a.com/x', '--feed', 'https://a.com/rss'], deps)).code, 1);
});

test('a page that is not an article ends with a clear message', async () => {
  const out = await tmp();
  const { deps } = fakes();
  const inner = deps.checkSite;
  deps.checkSite = async (a) => ({ ...(await inner(a)), status: 'not_an_article' });
  deps.score = () => ({ scores: null, lead: null });
  const { code, lines } = await run(['--out', out, 'https://a.com/'], deps);
  assert.equal(code, 1);
  assert.match(lines.join('\n'), /not an article\. Pass an article URL or --feed/);
});

test('batch: never-checked first, then oldest, with --limit', async () => {
  const out = await tmp();
  await seed(out, 'old.com', '2026-01-01T00:00:00Z');
  await seed(out, 'new.com', '2026-11-01T00:00:00Z');
  const { deps, calls } = fakes();
  const input = await sitesFile(out, ['new.com', 'old.com', 'fresh.com']);
  await run(['--out', out, '--input', input, '--concurrency', '1'], deps);
  assert.deepEqual(calls.sites, ['fresh.com', 'old.com', 'new.com']);
  const again = fakes();
  await run(['--out', out, '--input', input, '--concurrency', '1', '--limit', '2'], again.deps);
  assert.equal(again.calls.sites.length, 2);
});

test('batch: --max-age skips recent results, --exclude skips ids', async () => {
  const out = await tmp();
  await seed(out, 'recent.com', new Date(Date.now() - 86400e3).toISOString());
  await seed(out, 'stale.com', new Date(Date.now() - 30 * 86400e3).toISOString());
  const input = await sitesFile(out, ['recent.com', 'stale.com', 'skip.com', 'other.com']);
  const exclude = join(out, 'exclude.json');
  await writeFile(exclude, JSON.stringify(['skip.com']));
  const { deps, calls } = fakes();
  await run(['--out', out, '--input', input, '--max-age', '7d', '--exclude', exclude, '--concurrency', '1'], deps);
  assert.deepEqual(calls.sites, ['other.com', 'stale.com']);
});

test('batch: shard comes from the flag, or from the Cloud Run variables when both are set', async () => {
  const out = await tmp();
  const ids = Array.from({ length: 12 }, (_, i) => `s${i}.com`);
  const input = await sitesFile(out, ids);
  const want = (i) => ids.filter((id) => shardOf(id, 3) === i).sort();
  const a = fakes();
  await run(['--out', out, '--input', input, '--shard', '1/3'], a.deps);
  assert.deepEqual([...a.calls.sites].sort(), want(1));
  const b = fakes();
  await run(['--out', out, '--input', input], b.deps, { CLOUD_RUN_TASK_INDEX: '2', CLOUD_RUN_TASK_COUNT: '3' });
  assert.deepEqual([...b.calls.sites].sort(), want(2));
  const c = fakes();
  await run(['--out', out, '--input', input], c.deps, { CLOUD_RUN_TASK_INDEX: '2' });
  assert.equal(c.calls.sites.length, 12);
});

test('a proxy failure exits 3 and writes nothing for that site', async () => {
  const out = await tmp();
  const input = await sitesFile(out, ['bad.com']);
  const { deps, calls } = fakes(() => {
    throw new ProxyUnavailable('407');
  });
  const { code } = await run(['--out', out, '--input', input], deps);
  assert.equal(code, 3);
  assert.equal(calls.closed, 1);
  assert.ok(!existsSync(join(out, `${fileId('bad.com')}.json`)));
  assert.ok(!existsSync(join(out, fileId('bad.com'))));
});

test('a refused key or an account with no credit left exits 3 and writes nothing for that site', async () => {
  const out = await tmp();
  const input = await sitesFile(out, ['a.com', 'b.com']);
  const { deps, calls } = fakes(() => {
    throw new KeyRefused('chat.example.com answered 402');
  });
  const { code, lines } = await run(['--out', out, '--input', input, '--concurrency', '1'], deps);
  assert.equal(code, 3);
  assert.equal(calls.sites.length, 1);
  assert.ok(lines.some((l) => /refused the key or has no credit left \(chat\.example\.com answered 402\)/.test(l)));
  assert.ok(!existsSync(join(out, `${fileId('a.com')}.json`)));
});

test('one site failing is recorded as an error and the run goes on', async () => {
  const out = await tmp();
  const input = await sitesFile(out, ['boom.com', 'fine.com']);
  const { deps, calls } = fakes((s) => {
    if (s.id === 'boom.com') throw new Error('page crashed');
  });
  const { code } = await run(['--out', out, '--input', input, '--concurrency', '1'], deps);
  assert.equal(code, 0);
  assert.equal(calls.sites.length, 2);
  const boom = JSON.parse(await readFile(join(out, `${fileId('boom.com')}.json`), 'utf8'));
  assert.equal(boom.status, 'error');
  assert.equal(boom.reason, 'page crashed');
  assert.ok(existsSync(join(out, `${fileId('fine.com')}.json`)));
});

test('collect builds results.jsonl and index.html', async () => {
  const out = await tmp();
  const base = { checked_at: '2026-11-18T00:00:00Z', egress: { via: 'direct', country: null, fell_back: false } };
  const crit = (s) => ({ score: s, deductions: [] });
  await writeFile(join(out, 'a.json'), JSON.stringify({ ...base, id: 'a.com', status: 'rated', lead: { taps_to_read: 1 }, scores: { overall: 70, criteria: { popups: crit(60), ads: crit(null), paywall: crit(100), structure: crit(90), translation: crit(80) } } }));
  await writeFile(join(out, 'b.json'), JSON.stringify({ ...base, id: 'b.com', status: 'blocked', reason: 'robots', scores: null }));
  await writeFile(join(out, 'junk.json'), 'not json');
  const { deps } = fakes();
  const { code } = await run(['collect', '--out', out], deps);
  assert.equal(code, 0);
  const rows = (await readFile(join(out, 'results.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].overall, 70);
  assert.equal(rows[0].criteria.popups, 60);
  assert.equal(rows[0].criteria.ads, null);
  assert.equal(rows[0].lead.taps_to_read, 1);
  assert.equal(rows[1].reason, 'robots');
  assert.equal(await readFile(join(out, 'index.html'), 'utf8'), '<html>2</html>');
  assert.ok((await readdir(out)).includes('results.jsonl'));
});

test('rescore scores again the scored results that the rules of today score otherwise and that hold the facts they need', async () => {
  const out = await tmp();
  const stored = { 'a.com': 4, 'b.com': 5, 'c.com': null, 'd.com': 4, 'e.com': 5 };
  for (const [id, version] of Object.entries(stored)) {
    const scores = version ? { rubric_version: version, overall: 50, criteria: {} } : null;
    await writeFile(join(out, `${fileId(id)}.json`), JSON.stringify({ id, status: version ? 'rated' : 'blocked', checked_at: 'then', visits: [{ outcome: 'read', ...(id !== 'd.com' && { looks: [] }) }], scores }));
  }
  const { deps } = fakes();
  deps.RUBRIC_VERSION = 5;
  // b.com would get the scores it has. e.com was scored before a rule of the current version changed.
  deps.score = ({ id }) => ({ scores: { rubric_version: 5, overall: id === 'b.com' ? 50 : 80, criteria: {} }, lead: null });
  const { code, lines } = await run(['rescore', '--out', out], deps);
  assert.equal(code, 0);
  for (const id of Object.keys(stored)) {
    const r = JSON.parse(await readFile(join(out, `${fileId(id)}.json`), 'utf8'));
    const rescored = ['a.com', 'e.com'].includes(id);
    assert.equal(r.scores?.overall ?? null, rescored ? 80 : stored[id] ? 50 : null, id);
    // A store that keeps the newest result by its time must see the rescored one as newer.
    assert.equal(r.checked_at !== 'then', rescored, id);
    assert.equal(existsSync(join(out, fileId(id), 'report.html')), rescored, id);
  }
  assert.deepEqual(lines, ['2 sites scored again under rubric version 5. 1 need a new visit: their results do not say what floats over the article.']);
  // A second time over the same folder changes nothing.
  const files = async () => Object.fromEntries(await Promise.all(Object.keys(stored).map(async (id) => [id, await readFile(join(out, `${fileId(id)}.json`), 'utf8')])));
  const before = await files();
  assert.match((await run(['rescore', '--out', out], deps)).lines[0], /^0 sites/);
  assert.deepEqual(await files(), before);
});

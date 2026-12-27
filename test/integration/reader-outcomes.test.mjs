import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSite } from '../../src/walk.mjs';
import { score } from '../../src/score.mjs';
import { articlePage, openFakeWeb, paragraphs } from './site.mjs';

// What a visit is called when the page is not the article, when the clock runs out, and when a
// wall asks only for a free account.

const agent = { token: 'mera-news-reading-check', suffix: 'compatible; mera-news-reading-check/test' };
const ld = (data) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
const gated = ld({ '@type': 'NewsArticle', isAccessibleForFree: false, hasPart: { '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: '.paid' } });
const refusal = articlePage({ body: '<p>We are sorry. This website is unavailable in your location. Error 451</p>' });

const routes = {
  'https://files.test/report.pdf': { contentType: 'application/pdf', body: '%PDF-1.4\n%%EOF' },
  'https://files.test/alert.xml': { contentType: 'text/xml', body: `<?xml version="1.0"?><alert><info>${paragraphs(12)}</info></alert>` },
  'https://files.test/story': articlePage(),
  // The site answers with the status for a page withheld for legal reasons.
  'https://legal.test/story': { status: 451, body: refusal },
  // The article reads to its end. Back at the top, the page stops answering.
  'https://hang.test/story': articlePage({
    after: `<script>addEventListener('scroll', () => { if (scrollY > 1000) window.down = true; if (window.down && scrollY === 0) for (;;); });</script>`,
  }),

  // A feed whose newest link is a page that is gone, and one whose every link is.
  'https://stale.test/feed': { contentType: 'application/rss+xml', body: `<rss><channel>${['gone', 'one', 'two'].map((n) => `<item><link>https://stale.test/${n}</link></item>`).join('')}</channel></rss>` },
  'https://stale.test/one': articlePage(),
  'https://stale.test/two': articlePage(),
  'https://dead.test/feed': { contentType: 'application/rss+xml', body: '<rss><channel><item><link>https://dead.test/a</link></item><item><link>https://dead.test/b</link></item></channel></rss>' },

  // A consent notice whose one button does nothing. It never goes, and no article is read.
  'https://stuck-notice.test/story': articlePage({
    after: '<div style="position:fixed;inset:0;background:#fff;z-index:9;padding:24px"><p>We use cookies to run this site.</p><button>Reject all</button></div>',
  }),

  // Declared as not free, and cut after three paragraphs by a box that asks for a free account.
  'https://free-account.test/story': articlePage({ head: gated, body: `${paragraphs(3)}<div><h2>Keep reading. It is free.</h2><a href="/join">Create a free account</a></div>` }),
};

const choice = (c, p = 0.9) => ({ type: 'choice', choice: c, probabilities: { [c]: p }, confidence: p });
// Reads a block that offers a free account as a sign-up wall, with the confidence given.
const decider = (sure = 0.9) => ({
  backend: 'local', model: 'fake', fallback: async () => null,
  decide: async ({ state, questions }) => (questions.level
    ? { level: choice(/free account/i.test(state.block_after_text) ? 'signup' : 'none', sure), end_unclear: { type: 'score', score: 0, confidence: 0.9 } }
    : null),
});

// A site that sends every reader from this region to one page, which says the same with status 200.
const region = createServer((req, res) => {
  if (req.url === '/story') return res.writeHead(302, { location: '/unavailable-location/' }).end();
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(refusal);
});

// A page that does not get through the first visit's time: asked the first time, it is not sent.
let heavyHits = 0;
const heavy = createServer((req, res) => {
  heavyHits++;
  if (heavyHits > 1) res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(articlePage());
});

// A site that takes the request and never answers it.
let silentHits = 0;
const silent = createServer(() => { silentHits++; });

let web;
let outDir;
before(async () => {
  web = await openFakeWeb(routes);
  outDir = await mkdtemp(join(tmpdir(), 'rc-outcomes-'));
  await new Promise((resolve) => region.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => heavy.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve));
});
after(async () => {
  await web?.browser.close();
  region.close();
  heavy.closeAllConnections();
  heavy.close();
  silent.closeAllConnections();
  silent.close();
});

async function check(host, { model = decider(), ...options } = {}) {
  const site = { id: host, urls: [host.startsWith('http') ? `${host}/story` : `https://${host}/story`] };
  const result = await checkSite({ browser: web.browser, site, agent, decider: model, options: { outDir, fetchText: web.fetchText, openMs: 0, ...options } });
  return { result, visit: result.visits[0], criteria: score(result).scores?.criteria };
}

// Reads the box as a consent notice that offers a refusal.
const consent = () => ({
  backend: 'local', model: 'fake', fallback: async () => null,
  decide: async ({ state, questions }) => (questions.level ? null : {
    kind: choice('consent'),
    has_reject: { type: 'noul', yes: 0.9, confidence: 0.9 },
    button: choice(Object.keys(state.buttons)[0]),
    proceed: choice('none'),
  }),
});

describe('what a visit is called', { concurrency: 2 }, () => {
  it('gives no overall score when the article never opened, though its ads could be counted', async () => {
    const { result, visit } = await check('stuck-notice.test', { model: consent() });
    assert.equal(visit.outcome, 'could_not_clear');
    const { scores } = score(result);
    assert.equal(scores.criteria.ads.score, 100);
    assert.equal(scores.criteria.popups.score, null);
    assert.equal(scores.overall, null);
  });

  it('reports a page withheld from the reader\'s region as blocked, by its status or by the page it is sent to', async () => {
    for (const host of ['legal.test', `http://127.0.0.1:${region.address().port}`]) {
      const { result, visit } = await check(host);
      assert.deepEqual([host, result.status, visit.outcome, visit.reason], [host, 'blocked', 'blocked', 'http_451']);
      assert.equal(score(result).scores, null);
    }
  });

  it('keeps a visit as read when the clock runs out after the article was read to its end', async () => {
    const { result, visit, criteria } = await check('hang.test', { visitMs: 45_000 });
    assert.equal(result.status, 'rated');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.paywall.level, 'none');
    assert.equal(visit.taps_to_read, 0);
    assert.ok(visit.low_confidence.includes('timeout'));
    assert.deepEqual(criteria.paywall, { score: 100, deductions: [] });
    assert.equal(criteria.structure.score, null);
    // The wait at the top was never finished: what might have come up there is not known.
    assert.deepEqual(criteria.popups, { score: null, not_rated: 'timeout', deductions: [] });
  });

  it('reads a page again at full speed when the slowed visit runs out of time before the article was read', async () => {
    const { result, visit } = await check(`http://127.0.0.1:${heavy.address().port}`, { visitMs: 30_000 });
    assert.equal(heavyHits, 2);
    assert.deepEqual([result.status, visit.outcome], ['rated', 'read']);
    assert.equal(result.visits.length, 1);
    // The record says the CPU was not slowed for the visit that stands.
    assert.equal(visit.speed.throttled, false);
  });

  it('reports a site that never answers as blocked, after one more try at full speed', async () => {
    const { result, visit } = await check(`http://127.0.0.1:${silent.address().port}`, { loadMs: 3000 });
    assert.equal(silentHits, 2);
    assert.deepEqual([result.status, result.reason, visit.outcome], ['blocked', 'load_timeout', 'blocked']);
    assert.equal(score(result).scores, null);
  });

  it('passes over a feed link to a page that is gone, and says so when every link is', async () => {
    const run = (host) => checkSite({ browser: web.browser, site: { id: host, feed_url: `https://${host}/feed` }, agent, decider: decider(), options: { outDir, fetchText: web.fetchText, openMs: 0 } });
    const stale = await run('stale.test');
    assert.equal(stale.status, 'rated');
    assert.deepEqual(stale.visits.map((v) => [v.url, v.outcome]), [['https://stale.test/one', 'read'], ['https://stale.test/two', 'read']]);
    const dead = await run('dead.test');
    assert.deepEqual([dead.status, dead.reason], ['no_articles', 'article_http_404']);
    assert.equal(score(dead).scores, null);
  });

  it('reports a link to a file as not an article, and still scores the site from its web pages', async () => {
    const run = (urls) => checkSite({ browser: web.browser, site: { id: urls[0], urls }, agent, decider: decider(), options: { outDir, fetchText: web.fetchText, openMs: 0 } });
    for (const file of ['report.pdf', 'alert.xml']) {
      const only = await run([`https://files.test/${file}`]);
      assert.deepEqual([file, only.status, only.reason], [file, 'not_an_article', 'not_a_web_page']);
    }
    const mixed = await run(['https://files.test/report.pdf', 'https://files.test/story']);
    assert.deepEqual([mixed.status, ...mixed.visits.map((v) => v.outcome)], ['rated', 'not_an_article', 'read']);
  });

  it('scores a wall the markup declares as a free sign-up when the model is sure its box asks only for that', async () => {
    const { visit, criteria } = await check('free-account.test');
    assert.equal(visit.outcome, 'wall');
    assert.deepEqual([visit.paywall.level, visit.paywall.level_by], ['signup', 'decision']);
    assert.deepEqual(criteria.paywall, { score: 50, deductions: ['paywall_signup'] });
    const unsure = await check('free-account.test', { model: decider(0.3) });
    assert.deepEqual([unsure.visit.paywall.level, unsure.visit.paywall.level_by], ['lead_in', 'rule']);
  });
});

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSite } from '../../src/walk.mjs';
import { score } from '../../src/score.mjs';
import { articlePage, openFakeWeb, paragraphs } from './site.mjs';

// Layers that float over the article, none of them big enough to cover it alone.

const agent = { token: 'mera-news-reading-check', suffix: 'compatible; mera-news-reading-check/test' };
const fixed = (style, inner, more = '') => `<div ${more} style="position:fixed;background:#cde;z-index:9;${style}">${inner}</div>`;
const later = (ms, html) => `<script>setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(html)}), ${ms})</script>`;
const X = '<button onclick="this.parentElement.remove()">×</button>';
const links = '<a href="/a">News</a> <a href="/b">Sport</a> <a href="/c">Share</a> <a href="/d">Menu</a>';

const header = fixed('top:0;left:0;right:0;height:60px', links, 'class="top"');
// Its menu's close mark is on show; the link to the front page tells it from a notice.
const menuHeader = fixed('top:0;left:0;right:0;height:60px', `<a href="/">The Bridge</a> ${links} <button class="menu-close"></button>`);
const nav = fixed('bottom:0;left:0;right:0;height:60px', links, 'class="tabs"');
const stickyAd = fixed('bottom:0;left:46px;width:320px;height:50px', 'Buy a house', 'class="ad-slot"');
// The wrapper is as big as the screen and draws nothing: only what is in it covers the page.
const data = `<div style="position:fixed;inset:0;pointer-events:auto;z-index:9;height:0"><div style="position:absolute;top:420px;left:75px;width:290px;height:195px;background:#fff"><p>How your data is used</p><a href="/privacy">Settings</a>${X}</div></div>`;
const subscribe = fixed('bottom:140px;left:16px;width:380px;height:52px', `Subscription offer ${X}`);
const toast = fixed('bottom:70px;left:46px;width:320px;height:60px', `Follow this story ${X}`);
const video = fixed('bottom:0;left:0;right:0;height:60px', `Watch our video ${X}`);

const routes = {
  'https://stack.test/story': articlePage({ before: header, body: paragraphs(14), after: nav + toast + later(3000, data) + later(5000, subscribe) + later(8000, video) }),
  'https://framed.test/story': articlePage({
    after: '<iframe src="https://frame.test/offer" style="position:fixed;top:100px;left:0;width:412px;height:150px;border:0"></iframe><iframe src="https://frame.test/offer" style="position:fixed;top:400px;left:0;width:412px;height:150px;border:0"></iframe>',
  }),
  'https://frame.test/offer': `<!doctype html><body><p>Join our newsletter</p>${X}</body>`,
  'https://header-ad.test/story': articlePage({ before: header, after: stickyAd }),
  'https://header-nav.test/story': articlePage({ before: menuHeader, after: nav + fixed('bottom:80px;right:10px;width:48px;height:48px', '<a href="#top">↑</a>') }),
  'https://cookie-bar.test/story': articlePage({
    before: header,
    after: fixed('bottom:0;left:0;right:0;height:180px', '<p>We use cookies to improve this site.</p><button>Accept all cookies</button><button onclick="this.parentElement.remove()">Reject all</button>') + toast.replace('bottom:70px', 'top:80px'),
  }),
  // A page that draws its box again on every scroll has one box, not many.
  'https://redrawn.test/story': articlePage({
    after: `${toast.replace('<div ', '<div id="t" ')}<script>addEventListener('scroll', () => { const t = document.getElementById('t'); if (t) t.replaceWith(t.cloneNode(true)); })</script>`,
  }),
  // Ads in the page's own flow pass under the bar, and the share bar sits in a wrapper as big as the screen.
  'https://under-bar.test/story': articlePage({
    before: header, body: (paragraphs(2) + '<div class="ad-slot" style="height:300px;background:#dde">Buy a house</div>').repeat(5),
    after: `<div style="position:fixed;inset:0;pointer-events:none">${nav.replace('fixed', 'absolute').replace('style="', 'style="pointer-events:auto;')}</div>`,
  }),
  // A bar across the bottom edge that is about to open the next story is no navigation bar.
  'https://read-next.test/story': articlePage({ after: fixed('bottom:0;left:0;right:0;height:130px', '<p>Also read. Opens in 10 s</p><a href="/n">The next story</a> <button>Cancel</button> <button>Read now</button>') }),
  // A video, a strip of stories and an ad stay over the text to the end. With the site's own bars they
  // pass 30% of the screen; without them they do not.
  'https://stays.test/story': articlePage({
    before: header,
    after: nav + fixed('bottom:120px;left:10px;width:256px;height:170px', `Watch our video ${X}`) + fixed('bottom:60px;left:0;right:0;height:60px', `<p>More stories</p>${X}`) + stickyAd.replace('bottom:0', 'top:60px'),
  }),
  // As much as the site's own bars may take, and a button.
  'https://tall-bars.test/story': articlePage({
    before: header.replace('60px', '205px'),
    after: nav.replace('60px', '80px') + fixed('bottom:90px;right:10px;width:48px;height:48px', '<a href="#top">↑</a>'),
  }),
  // The header leaves when the reader scrolls down and is back a moment after they scroll up, with the ad it holds.
  'https://header-back.test/story': articlePage({
    body: paragraphs(16),
    before: `<header id="h" style="position:absolute;top:0;left:0;right:0;height:480px;background:#b11;z-index:9"><div class="ad-slot" style="height:400px;background:#dde">Buy a house</div>${links}</header>
      <div style="height:480px"></div><script>let last = 0; addEventListener('scroll', () => { const up = scrollY < last && scrollY > 480; last = scrollY; setTimeout(() => { window.h.style.position = up ? 'fixed' : 'absolute'; }, 200); })</script>`,
  }),
  // The grip of a top ad makes it smaller, twice, and never takes it away.
  'https://shrinks.test/story': articlePage({
    after: `<ins class="ad-slot" data-anchor-status="displayed" style="display:block;position:fixed;top:0;left:0;width:100%;height:380px;background:#dde;z-index:9"><p>Video available</p>
      <button aria-label="Close" style="width:40px;height:30px" onclick="const ad = this.parentElement; ad.style.height = ad.offsetHeight > 200 ? '110px' : '50px'">⌃</button></ins>`,
  }),
  // A box big enough to cover the article alone is charged as an overlay and not again as a layer.
  'https://one-big.test/story': articlePage({
    after: '<div id="m" style="position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:9"><div style="margin:120px 24px;background:#fff;padding:16px"><button onclick="window.m.remove()">×</button><p>Join our newsletter</p><button>Subscribe</button></div></div>',
  }),
};

const decider = { backend: 'none', model: null, decide: async () => null, fallback: async () => null };
let web;
let outDir;
before(async () => {
  web = await openFakeWeb(routes);
  outDir = await mkdtemp(join(tmpdir(), 'reading-check-'));
});
after(() => web?.browser.close());

async function check(host) {
  const site = { id: host, urls: [`https://${host}/story`] };
  const result = await checkSite({ browser: web.browser, site, agent, decider, options: { outDir, fetchText: web.fetchText } });
  const { scores, lead } = score(result);
  const [visit] = result.visits;
  assert.equal(visit.outcome, 'read');
  return { visit, lead, popups: scores.criteria.popups, kinds: visit.layers?.map((l) => l.kind).sort() };
}

describe('layers that float over the article together', { concurrency: 3 }, () => {
  it('charges a stack of small boxes for the screen they cover and for each one after the first', async () => {
    const { visit, lead, popups, kinds } = await check('stack.test');
    assert.deepEqual(visit.blockers, []);
    assert.deepEqual(popups, { score: 25, deductions: ['layers_cover', 'layers_many'] });
    // The video took the place of the navigation bar.
    assert.deepEqual(kinds, ['bar', 'box', 'box', 'box', 'box']);
    const last = visit.looks.at(-1);
    assert.equal(last.step, 'linger');
    // data 16.4%, subscription 5.7%, toast 5.6%, video 7.2% and the header 7.2%.
    assert.ok(Math.abs(last.floating - 0.42) < 0.03, String(last.floating));
    assert.equal(last.covered, last.floating);
    assert.ok(lead.first_screen.overlay > 0.2, String(lead.first_screen.overlay));
    assert.ok(visit.layers.every((l) => l.kind === 'bar' || l.close));
    assert.ok(visit.shots.some((s) => s.step === 'layers'));
  });

  it('counts a box that is a frame, and finds its close control in it', async () => {
    const { visit, popups } = await check('framed.test');
    assert.deepEqual(visit.layers.map((l) => [l.kind, l.close]), [['box', true], ['box', true]]);
    assert.deepEqual(popups, { score: 55, deductions: ['layers_cover', 'layers_many'] });
  });

  it('leaves a header with one small sticky ad at 100', async () => {
    const { visit, popups, kinds } = await check('header-ad.test');
    assert.deepEqual(popups, { score: 100, deductions: [] });
    assert.deepEqual(kinds, ['ad', 'bar']);
    // The ad 4.6% and the header 7.2%.
    assert.ok(Math.abs(visit.looks[0].floating - 0.118) < 0.02, String(visit.looks[0].floating));
  });

  it('counts an ad that stays as a box, and the site\'s own bars in what is covered', async () => {
    const { popups, kinds } = await check('stays.test');
    assert.deepEqual(kinds, ['ad', 'bar', 'bar', 'box', 'box']);
    assert.deepEqual(popups, { score: 40, deductions: ['layers_cover', 'layers_many'] });
  });

  it('leaves a tall header and a navigation bar at 100 when only a button floats with them', async () => {
    const { visit, popups, kinds } = await check('tall-bars.test');
    assert.deepEqual(kinds, ['bar', 'bar', 'button']);
    assert.ok(visit.looks[0].covered > 0.3, String(visit.looks[0].covered));
    assert.deepEqual(popups, { score: 100, deductions: [] });
  });

  it('charges a header that comes back over the text to the scroll and not to the tap', async () => {
    const { visit, popups } = await check('header-back.test');
    assert.deepEqual(visit.blockers.map((b) => b.trigger), ['scroll']);
    assert.notEqual(visit.body_tap?.overlay, true);
    assert.deepEqual(popups, { score: 70, deductions: ['overlay_on_scroll'] });
  });

  it('leaves a header, a navigation bar and a small button at 100', async () => {
    const { visit, popups, kinds } = await check('header-nav.test');
    assert.deepEqual(popups, { score: 100, deductions: [] });
    assert.deepEqual(kinds, ['bar', 'bar', 'button']);
    assert.ok(visit.looks[0].floating < 0.02);
  });

  it('does not take a bar for the ad that scrolls by under it, nor for the wrapper it is in', async () => {
    const { visit, popups, kinds } = await check('under-bar.test');
    assert.deepEqual(kinds, ['bar', 'bar']);
    assert.deepEqual(popups, { score: 100, deductions: [] });
    assert.ok(visit.looks.every((l) => l.floating === 0));
  });

  it('takes a tall bar at the bottom edge for a box', async () => {
    const { visit, kinds } = await check('read-next.test');
    assert.deepEqual(kinds, ['box']);
    assert.ok(Math.abs(visit.looks[0].floating - 0.155) < 0.02);
  });

  it('leaves a small cookie notice that can be refused out of it', async () => {
    const { visit, popups, kinds } = await check('cookie-bar.test');
    assert.deepEqual(popups, { score: 100, deductions: [] });
    assert.deepEqual(kinds, ['bar', 'box', 'consent']);
    // The box 5.6% and the header 7.2%.
    assert.ok(visit.looks[0].floating < 0.15);
  });

  it('records an ad that can only be made smaller, and charges it as one that could not be closed', async () => {
    const { visit, popups } = await check('shrinks.test');
    assert.equal(visit.blockers.length, 1);
    const [ad] = visit.layers;
    assert.equal(ad.kind, 'ad');
    assert.ok(Math.abs(ad.shrunk_from - 0.45) < 0.03, String(ad.shrunk_from));
    assert.deepEqual(popups, { score: 50, deductions: ['overlay_at_load', 'overlay_many_taps'] });
  });

  it('counts a box the page draws again as one', async () => {
    const { popups, kinds } = await check('redrawn.test');
    assert.deepEqual(kinds, ['box']);
    assert.equal(popups.score, 100);
  });

  it('does not charge a box that covers the article alone a second time', async () => {
    const { visit, popups } = await check('one-big.test');
    assert.equal(visit.blockers.length, 1);
    assert.deepEqual(popups, { score: 65, deductions: ['overlay_at_load'] });
    assert.deepEqual(visit.layers, []);
  });
});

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
const letter = `<div style="position:fixed;inset:0;pointer-events:auto;z-index:9;height:0"><div style="position:absolute;top:420px;left:75px;width:290px;height:195px;background:#fff"><p>Get our evening letter</p><a href="/letter">Sign up</a>${X}</div></div>`;
const subscribe = fixed('bottom:140px;left:16px;width:380px;height:52px', `Subscription offer ${X}`);
const toast = fixed('bottom:70px;left:46px;width:320px;height:60px', `Follow this story ${X}`);
const video = fixed('bottom:0;left:0;right:0;height:60px', `Watch our video ${X}`);

const routes = {
  'https://stack.test/story': articlePage({ before: header, body: paragraphs(14), after: nav + toast + later(3000, letter) + later(5000, subscribe) + later(8000, video) }),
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
  // It comes up in two sizes: a quarter of the screen first, then most of it.
  'https://grows.test/story': articlePage({
    before: header,
    after: `${fixed('bottom:0;left:0;right:0;height:235px', `<p>Join our newsletter</p>${X}`, 'id="g"')}<script>setTimeout(() => { window.g.style.height = '630px'; }, 4000)</script>`,
  }),
  // A thin cookie bar with three buttons looks like a navigation bar.
  'https://slim-notice.test/story': articlePage({
    before: header.replace('60px', '200px'),
    after: fixed('bottom:0;left:0;right:0;height:70px', 'We use cookies to improve this site. <button>Accept all</button> <button>Reject all</button> <button>Settings</button>') + toast.replace('bottom:70px', 'bottom:80px'),
  }),
  // The words and buttons of the notice come from a script, after the first look.
  'https://late-notice.test/story': articlePage({
    before: header,
    after: `${fixed('bottom:0;left:0;right:0;height:225px', '', 'id="late"')}<script>setTimeout(() => { window.late.innerHTML = '<p>We use cookies to improve this site.</p><button>Accept all cookies</button><button>Reject all</button>'; }, 4000)</script>`,
  }),
  // Google's card on how a visitor's data is used. Its icons are words to a machine.
  'https://data-card.test/story': articlePage({
    before: header,
    after: toast + fixed('top:367px;left:10px;width:351px;height:193px', `<i>verified_user</i> <i>gpp_maybe</i> <h2>Ako sa používajú vaše údaje</h2> <a href="/more">Viac</a> ${X}`),
  }),
  // The card that takes its place once the reader has chosen.
  'https://settings-card.test/story': articlePage({
    before: header,
    after: toast + fixed('top:511px;left:10px;width:351px;height:73px', `<i>verified_user</i> <b>Nastavenia súkromia</b> Spravuje Google. Complies with IAB TCF. CMP ID: 300 ${X}`),
  }),
  // The same card, standing on an ad over half of the screen. What the ad shows is a picture: it says nothing.
  'https://card-on-ad.test/story': articlePage({
    after: `<div id="ad" class="ad-slot" style="position:fixed;top:0;left:0;right:0;height:440px;background:#dde;z-index:8"><button onclick="window.ad.remove()">×</button> <button>K</button></div>`
      + fixed('top:300px;left:10px;width:351px;height:193px', `<i>verified_user</i> <i>gpp_maybe</i> <h2>How your data is used</h2> <a href="/more">privacy settings</a> ${X}`),
  }),
  // A menu whose close mark is hidden until it is opened, and a logo that leads to the front page of one language.
  'https://hidden-icon.test/story': articlePage({
    before: fixed('top:0;left:0;right:0;height:120px', '<button style="width:40px;height:40px"><svg width="20" height="20"><circle r="9" cx="10" cy="10"></circle></svg><i class="icon-close" style="display:none"></i></button> <a href="/news">News</a>'),
    after: toast,
  }),
  'https://home-en.test/story': articlePage({
    before: fixed('top:0;left:0;right:0;height:120px', '<a href="/en/"><b>The Bridge</b></a> <button class="menu-close" style="width:40px;height:40px"></button>'),
    after: toast,
  }),
  // A tall sticky ad column that is on screen only while the reader is halfway down.
  'https://midway-ad.test/story': articlePage({
    body: `${paragraphs(6)}<div style="height:1500px"><div class="ad-slot" style="position:sticky;top:0;height:650px;background:#dde">Buy a house</div></div>${paragraphs(10)}`,
  }),
  'https://ad-frame.test/story': articlePage({
    after: fixed('bottom:0;left:0;right:0;height:100px', '<iframe src="https://frame.test/offer" style="width:300px;height:90px;border:0"></iframe>', 'class="ad-slot"')
      + fixed('top:0;left:0;right:0;height:100px', '<iframe src="https://frame.test/nested" style="width:300px;height:90px;border:0"></iframe>', 'class="ad-slot"'),
  }),
  'https://frame.test/nested': '<!doctype html><body style="margin:0"><iframe src="https://frame.test/offer" style="width:300px;height:90px;border:0"></iframe></body>',
};

const decider = { backend: 'none', model: null, decide: async () => null, fallback: async () => null };
let web;
let outDir;
before(async () => {
  web = await openFakeWeb(routes);
  outDir = await mkdtemp(join(tmpdir(), 'reading-check-'));
});
after(() => web?.browser.close());

async function check(host, judge = decider) {
  const site = { id: host, urls: [`https://${host}/story`] };
  const result = await checkSite({ browser: web.browser, site, agent, decider: judge, options: { outDir, fetchText: web.fetchText } });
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
    // letter 16.4%, subscription 5.7%, toast 5.6%, video 7.2% and the header 7.2%.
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
    // It is in the record all the same, with where it stood and its way out.
    const [big] = visit.looks[0].layers;
    assert.equal(big.kind, 'overlay');
    assert.equal(big.close, true);
    assert.ok(big.share > 0.9 && big.box.bottom === 839, JSON.stringify(big));
  });

  it('charges a box that starts small and grows once', async () => {
    const { visit, popups } = await check('grows.test');
    assert.ok(visit.looks[0].layers.some((l) => l.share > 0.2 && l.share < 0.3), JSON.stringify(visit.looks[0]));
    assert.deepEqual(popups, { score: 65, deductions: ['overlay_at_load'] });
    assert.deepEqual(visit.layers.map((l) => l.kind), ['bar']);
  });

  it('knows a cookie notice in a thin bar, in one whose words come late, and on Google\'s data card', async () => {
    for (const [host, wanted] of [['slim-notice.test', ['bar', 'box', 'consent']], ['late-notice.test', ['bar', 'consent']], ['data-card.test', ['bar', 'box', 'consent']], ['settings-card.test', ['bar', 'box', 'consent']]]) {
      const { popups, kinds } = await check(host);
      assert.deepEqual(kinds, wanted, host);
      assert.deepEqual(popups, { score: 100, deductions: [] }, host);
    }
  });

  it('never takes an ad for a consent notice because Google\'s data card stands on it', async () => {
    const choice = (c) => ({ type: 'choice', choice: c, probabilities: { [c]: 0.96 }, confidence: 0.96 });
    const says = { ...decider, backend: 'local', decide: async ({ questions }) => (questions.kind ? { kind: choice('consent'), has_reject: { type: 'noul', yes: 0.9, confidence: 0.8 }, button: choice('none'), proceed: choice('none') } : null) };
    const { visit, popups } = await check('card-on-ad.test', says);
    const [ad] = visit.blockers;
    assert.deepEqual([ad.kind, ad.kind_by, ad.compliant_consent, ad.taps_to_clear], ['ad', 'rule', false, 1]);
    assert.ok(!/data is used/.test(ad.text), ad.text);
    assert.deepEqual(visit.layers.map((l) => l.kind), ['consent']);
    assert.deepEqual(popups, { score: 65, deductions: ['overlay_at_load'] });
  });

  it('takes a header with a hidden close mark, or a logo that leads to /en/, for the site\'s own', async () => {
    for (const host of ['hidden-icon.test', 'home-en.test']) assert.deepEqual((await check(host)).kinds, ['bar', 'box'], host);
  });

  it('leaves the size of a sticky ad to the looks the Ads criterion takes', async () => {
    const { visit } = await check('midway-ad.test');
    assert.equal(visit.ads.sticky_max_share, 0);
  });

  it('reads the close mark in the frame of an ad, and does not say there is none where it cannot see', async () => {
    const { visit } = await check('ad-frame.test');
    assert.deepEqual(visit.layers.map((l) => [l.kind, l.close, l.box.top < 100]).sort((a, b) => a[2] - b[2]), [['ad', true, false], ['ad', null, true]]);
  });
});

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { checkSite, ProxyUnavailable } from '../../src/walk.mjs';
import { score } from '../../src/score.mjs';
import { findings } from '../../src/findings.mjs';
import { fileId } from '../../src/ids.mjs';
import { SECRET, TRANSLATED, articlePage, openFakeWeb, paragraphs } from './site.mjs';

// Width and height from a JPEG's start-of-frame marker.
function jpegSize(file) {
  const b = readFileSync(file);
  let i = 2;
  while (i < b.length) {
    const marker = b[i + 1];
    if (marker >= 0xc0 && marker <= 0xc2) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  throw new Error('no frame header');
}

const agent = { token: 'mera-news-reading-check', suffix: 'compatible; mera-news-reading-check/test' };

const overlay = (inner, style = 'inset:0') =>
  `<div id="box" style="position:fixed;${style};background:#fff;z-index:9;padding:24px">${inner}</div>`;
const closeMark = '<button aria-label="Close" onclick="document.getElementById(\'box\').remove()">✕</button>';
const consentBox = overlay('<p>We use cookies to run this site.</p><button onclick="document.getElementById(\'box\').remove()">Accept all</button> <button onclick="document.getElementById(\'box\').remove()">Reject all</button>');
const ld = (data) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;

const subscribeBox = '<div><h2>Subscribe to keep reading</h2><p><a href="/subscribe">Subscribe now</a></p></div>';
// Loads itself again as soon as it has loaded.
const reloading = articlePage({ head: `<script>addEventListener('DOMContentLoaded', () => location.replace('/story?reload=true'));</script>` });

const routes = {
  translate: TRANSLATED,

  'https://clean.test/story': articlePage(),

  'https://giant.test/story': articlePage({ after: '<div style="height:30000px"></div>' }),

  'https://scroll.test/story': articlePage({
    after: `<script>
      addEventListener('scroll', () => {
        if (window.shown || scrollY < 300) return;
        window.shown = true;
        document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(overlay(`<p>Get our morning newsletter</p><button>Sign me up</button>${closeMark}`))});
      });
    </script>`,
  }),

  'https://consent.test/story': articlePage({
    after: consentBox,
  }),

  'https://sticky.test/story': articlePage({
    after: `<div id="box" class="sticky-ad" style="position:fixed;left:0;right:0;bottom:0;height:40vh;background:#dde">Advertisement ${closeMark}</div>`,
  }),

  'https://unfilled.test/story': articlePage({
    body: `${paragraphs(4)}<div class="ad-slot"></div>${paragraphs(4)}<div class="ad-slot"></div>${paragraphs(4)}<div class="ad-slot"></div>`,
  }),

  'https://continue.test/story': articlePage({
    body: `<div id="clip" style="max-height:600px;overflow:hidden">${paragraphs(12)}</div>
      <button onclick="document.getElementById('clip').style.maxHeight='none';this.remove()" style="font-size:18px;padding:12px 24px">Continue reading</button>`,
  }),

  'https://wall.test/story': articlePage({
    head: ld({ '@type': 'NewsArticle', isAccessibleForFree: false, wordCount: 900, hasPart: { '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: '.paid' } }),
    body: '<p>The council met on Monday evening.</p><div><h2>Subscribe to keep reading</h2><a href="/subscribe">Subscribe</a></div>',
  }),

  'https://lock.test/story?a': articlePage({ head: '<style>html{overflow:hidden}</style>', after: overlay('<p>Get our morning newsletter</p>') }),
  'https://lock.test/story?b': articlePage({ head: '<style>html{overflow:hidden}</style>', after: overlay('<p>Get our morning newsletter</p>') }),
  'https://lock.test/story?c': articlePage({ head: '<style>html{overflow:hidden}</style>', after: overlay('<p>Get our morning newsletter</p>') }),

  'https://stuck.test/story': articlePage({ after: overlay('<p>Turn off your ad blocker to read this site.</p>') }),

  'https://framed.test/story': articlePage({
    after: `<iframe id="f" src="https://frame.test/box" style="position:fixed;inset:0;width:100%;height:100%;border:0;z-index:9"></iframe>
      <script>addEventListener('message', (e) => e.data === 'close' && document.getElementById('f').remove());</script>`,
  }),
  'https://frame.test/box': `<!doctype html><meta charset="utf-8"><body style="background:#fff"><p>Support our reporting</p><button>Give now</button>
    <button aria-label="Close" onclick="parent.postMessage('close', '*')">✕</button></body>`,

  'https://accept-only.test/story': articlePage({
    after: overlay('<p>We use cookies to run this site.</p><button onclick="document.getElementById(\'box\').remove()">Accept all</button> <a href="/settings">Manage options</a>'),
  }),

  'https://sales.test/story': articlePage({ after: overlay('<p>Get our morning newsletter</p><a href="/signup">Agree and sign me up</a>') }),

  // The article's address answers with a consent page on another host until the reader agrees.
  'https://gate.test/story': articlePage({ head: `<script>if (!document.cookie.includes('ok=1')) location.replace('https://privacy.test/consent');</script>` }),
  'https://gate.test/accept': `<!doctype html><script>document.cookie = 'ok=1;path=/'; location.replace('/story');</script>`,
  'https://privacy.test/consent': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Your privacy</title></head><body>
    <div id="host"></div><script>
      document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML =
        '<div style="position:fixed;inset:0;background:#fff;padding:24px"><p>We use cookies to run this site.</p><button id="go">Agree</button><a href="/settings">Settings</a></div>';
      document.getElementById('host').shadowRoot.getElementById('go').onclick = () => { location.href = 'https://gate.test/accept'; };
    </script></body></html>`,

  // Nothing the tool can see into covers the article, and the article is never on screen.
  'https://unseen.test/story': articlePage({
    after: `<div id="host"></div><script>
      document.getElementById('host').attachShadow({ mode: 'closed' }).innerHTML = '<div style="position:fixed;inset:0;background:#fff">Your privacy settings</div>';
    </script>`,
  }),

  'https://meter.test/story': articlePage({
    after: overlay('<p>You have 6 free stories left this month.</p><a href="/subscribe">Subscribe for unlimited reading</a>', 'left:0;right:0;bottom:0;height:36vh'),
  }),

  'https://first-touch.test/story': articlePage({
    after: `<script>addEventListener('touchstart', () => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(consentBox)}), { once: true });</script>`,
  }),

  'https://tap-trap.test/story': articlePage({
    after: `<script>addEventListener('click', () => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(overlay(`<p>Get our morning newsletter</p><button>Sign me up</button>${closeMark}`))}), { once: true });</script>`,
  }),

  // Marked and positioned like a pop-up, but it lies in the page and scrolls away with it.
  'https://in-page.test/story': articlePage({
    before: '<div style="position:relative;height:620px"><div role="dialog" style="position:absolute;inset:0;background:#eee"><p>Get our morning newsletter</p><a href="/letters">Sign me up</a></div></div>',
  }),

  // A big box with no way to close it that lets go once the reader has scrolled on.
  'https://passing.test/story': articlePage({
    body: paragraphs(20),
    after: `<div id="box" style="display:none;position:fixed;left:0;right:0;top:0;height:85vh;background:#dde">Get our morning newsletter</div>
      <script>addEventListener('scroll', () => { document.getElementById('box').style.display = scrollY > 300 && scrollY < 1200 ? 'block' : 'none'; });</script>`,
  }),

  // One box that stays and changes what it shows, as a rotating ad does.
  'https://rotating.test/story': articlePage({
    after: `<div id="box" style="position:fixed;left:0;right:0;top:0;height:40vh;background:#dde">Offer 0</div>
      <script>let n = 0; addEventListener('scroll', () => { document.getElementById('box').textContent = 'Offer ' + ++n; });</script>`,
  }),

  // Two boxes with no text of their own: one closed at load, another that comes on scroll.
  'https://blank.test/story': articlePage({
    after: `<div id="box" style="position:fixed;inset:0;background:#dde"><button aria-label="Close" style="width:32px;height:32px" onclick="document.getElementById('box').remove()"></button></div>
      <script>addEventListener('scroll', () => {
        if (window.shown || scrollY < 300) return;
        window.shown = true;
        document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;left:0;right:0;top:0;height:40vh;background:#abc"></div>');
      });</script>`,
  }),

  // A story of one sentence, and one whose body is a picture.
  'https://brief.test/story': articlePage({ body: '<p>The council voted on Monday evening to keep the old bridge.</p>', after: '<div style="height:1500px">More from the newsroom</div>' }),
  'https://picture.test/story': articlePage({
    body: `<img alt="The vote in numbers" style="display:block;width:100%;height:1400px" src="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="35"><rect width="10" height="35" fill="#ccd"/></svg>')}">`,
  }),

  // The page loads itself again as soon as it has loaded, once.
  'https://reload.test/story': articlePage({
    head: `<script>if (!sessionStorage.again) addEventListener('DOMContentLoaded', () => { sessionStorage.again = 1; location.replace('/story?reload=true'); });</script>`,
  }),
  'https://reload.test/story?reload=true': articlePage(),

  'https://notranslate.test/story': articlePage({ head: '<meta name="google" content="notranslate">' }),

  'https://reserved.test/.well-known/tdmrep.json': { contentType: 'application/json', body: JSON.stringify([{ location: '/', 'tdm-reservation': 1 }]) },
  'https://reserved.test/story': articlePage({ after: overlay(`<p>Get our morning newsletter</p><button>Sign me up</button>${closeMark}`) }),

  'https://home.test/news': articlePage({
    type: 'website',
    body: Array.from({ length: 30 }, (_, i) => `<h2><a href="/story/${i}">Headline number ${i} of the day</a></h2>`).join(''),
  }),

  // A wall with no markup at all: an inline box after the text.
  'https://leadin.test/story': articlePage({ body: paragraphs(3) + subscribeBox }),
  'https://longread.test/story': articlePage({ body: paragraphs(12) + subscribeBox }),
  // A short story, and a consent dialog with far more text than it that comes up after 3 s.
  'https://latedialog.test/story': articlePage({
    body: paragraphs(1),
    after: `<script>setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(
      overlay(`<h2>The publisher asks for your consent</h2><button onclick="document.getElementById('box').remove()">Consent</button> <a href="/settings">Manage options</a>${'<p>Data may be stored on your device and shared with partners for ads, measurement and audience research.</p>'.repeat(8)}`, 'inset:4vh 4vw;overflow:auto'),
    )}), 3000);</script>`,
  }),
  // An article by its markup whose body is a table of pictures, with no article, main or body marking.
  'https://infographic.test/story': `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta property="og:type" content="article"><title>Bridge</title></head><body style="margin:0"><div><div style="padding:16px"><h1>Council votes to keep the old bridge</h1></div><table style="width:100%">${'<tr><td><img alt="" style="display:block;width:100%;height:420px" src="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%27400%27 height=%27420%27%3E%3Crect width=%27400%27 height=%27420%27 fill=%27%23cde%27/%3E%3C/svg%3E"></td></tr>'.repeat(4)}</table></div></body></html>`,
  // A tall ad in the article's flow whose creative is fixed inside its own frame.
  'https://inflow.test/story': articlePage({ body: `${paragraphs(4)}<iframe src="https://adframe.test/ad" style="display:block;width:100%;height:60vh;border:0"></iframe>${paragraphs(8)}` }),
  'https://adframe.test/ad': '<!doctype html><body style="margin:0;overflow:hidden"><div style="position:fixed;inset:0;background:#dde"><p>Advertisement</p><a href="https://adframe.test/buy">Learn more</a></div></body>',
  'https://footer.test/story': articlePage({ after: '<p>Related stories from the newsroom</p>' }),
  // The same wall on a story too short to measure.
  'https://brief-wall.test/story': `<!doctype html><html lang="en"><head><meta property="og:type" content="article"><title>Bridge</title></head><body><article><h1>Council votes to keep the old bridge</h1><p>one line</p><div><h2>Subscribe to keep reading</h2><a href="/subscribe">Subscribe now</a></div></article></body></html>`,
  'https://payorok.test/story': articlePage({ after: overlay('<p>We use cookies. Read with ads or subscribe.</p><a href="/subscribe">Subscribe ad-free</a> <a href="/settings">Settings</a>') }),
  'https://payorok.test/subscribe': '<!doctype html><title>Pay</title><body>Card number</body>',
  'https://banner.test/story': articlePage({ after: overlay(`<p>We use cookies to run this site.</p><button onclick="document.getElementById('box').remove()">Accept all</button> <button onclick="document.getElementById('box').remove()">Reject all</button>`, 'left:0;right:0;bottom:0;height:36vh') }),
  'https://missed.test/story': articlePage({ after: overlay(`<p>We use cookies to run this site.</p><button onclick="document.getElementById('box').remove()">Accept all</button> <button onclick="document.getElementById('box').remove()">Nur notwendige</button>`) }),
  'https://spans.test/story': articlePage({ body: `<div>${`<span>The council met on Monday evening. ${SECRET} Nobody left before the vote.</span><br>`.repeat(10)}</div>` }),
  'https://tdm.test/story': { headers: { 'tdm-reservation': '1' }, body: reloading },
  'https://tdm.test/story?reload=true': articlePage({ after: overlay('<p>Get our morning newsletter</p><button>Sign me up</button>') }),
  'https://down.test/story': { status: 503, body: reloading },
  'https://down.test/story?reload=true': articlePage(),
  'https://accepted.test/story': { status: 202, body: '<!doctype html><html><head><title>One moment</title></head><body><p>Please wait.</p></body></html>' },
  'https://captcha.test/story': '<!doctype html><html><head><title>Hello</title></head><body><p>Check</p><iframe src="https://captcha.test/recaptcha/anchor"></iframe></body></html>',
  'https://radware.test/story': '<!doctype html><html><head><title>Hello</title></head><body><p>We think that you are a bot.</p></body></html>',

  'https://robots.test/robots.txt': { contentType: 'text/plain', body: 'User-agent: mera-news-reading-check\nDisallow: /\n' },
  'https://robots.test/story': articlePage(),
};

// Answers the way a decision model would: it reads only the state it is handed.
function fakeDecider() {
  const calls = [];
  const choice = (c) => ({ type: 'choice', choice: c, probabilities: { [c]: 0.9 }, confidence: 0.9 });
  return {
    backend: 'local',
    model: 'fake',
    calls,
    fallback: async () => null,
    decide: async (request) => {
      calls.push(request);
      if (request.questions.level) return { level: choice('none'), end_unclear: { type: 'score', score: 0, confidence: 0.9 } };
      const { text, buttons } = request.state;
      const button = Object.keys(buttons).find((k) => /reject|close|no thanks/i.test(buttons[k]));
      return {
        kind: choice(/cookies/i.test(text) ? 'consent' : 'newsletter'),
        has_reject: { type: 'noul', yes: button ? 0.95 : 0.05, confidence: 0.9 },
        button: choice(button ?? 'none'),
        proceed: choice(Object.keys(buttons).find((k) => /accept|agree/i.test(buttons[k])) ?? 'none'),
      };
    },
  };
}

// Answers every end-of-article question with one level, and every box question as given.
function answering({ level = 'none', confidence = 0.9, box = null }) {
  const choice = (c, p = 0.9) => ({ type: 'choice', choice: c, probabilities: { [c]: p }, confidence: p });
  const calls = [];
  return {
    backend: 'local', model: 'fake', calls, fallback: async () => null,
    decide: async (request) => {
      calls.push(request);
      if (request.questions.level) return { level: choice(level, confidence), end_unclear: { type: 'score', score: 0, confidence: 0.9 } };
      return box?.(choice) ?? null;
    },
  };
}
const noModel = () => ({ backend: 'none', model: null, calls: [], decide: async () => null, fallback: async () => null });

let web;
let outDir;
before(async () => {
  web = await openFakeWeb(routes);
  outDir = await mkdtemp(join(tmpdir(), 'rc-path-'));
});
after(() => web?.browser.close());

// Checks one synthetic site and scores it, as the command line does.
async function check(host, { path = '/story', paths = [path], translatePass = false, decider = fakeDecider() } = {}) {
  const site = { id: host, urls: paths.map((p) => `https://${host}${p}`) };
  const result = await checkSite({ browser: web.browser, site, agent, decider, options: { outDir, translatePass, fetchText: web.fetchText } });
  const { scores, lead } = score(result);
  Object.assign(result, { scores, lead, findings: scores ? findings(result, scores) : [] });
  assert.ok(!JSON.stringify(result).includes(SECRET.slice(0, 30)), 'article text leaked into the result');
  assert.ok(!JSON.stringify(decider.calls).includes(SECRET.slice(0, 30)), 'article text was sent to the model');
  return { result, visit: result.visits[0], criteria: scores?.criteria, decider };
}

describe('the reader path on synthetic sites', { concurrency: 4 }, () => {
  it('reads a clean article with no taps', async () => {
    const { result, visit, criteria } = await check('clean.test', { translatePass: true });
    assert.equal(result.status, 'rated');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.taps_to_read, 0);
    assert.deepEqual(visit.blockers, []);
    assert.deepEqual(visit.body_tap, { new_tab: false, navigated: false, overlay: false });
    assert.equal(visit.headline, 'Council votes to keep the old bridge');
    assert.equal(visit.paywall.level, 'none');
    assert.equal(criteria.popups.score, 100);
    assert.equal(criteria.paywall.score, 100);
    assert.equal(criteria.ads.score, 100);
    assert.deepEqual(result.translation.pass, { ran: true, target: 'hi', translated: true });
    assert.equal(criteria.translation.score, 100);
    assert.equal(result.lead.taps_to_read, 0);
    assert.equal(typeof result.scores.overall, 'number');
    for (const shot of visit.shots) assert.ok(existsSync(join(outDir, fileId('clean.test'), shot.file)), shot.file);
    assert.deepEqual(visit.shots.map((s) => s.step), ['arrive_2s', 'arrive_6s', 'start', 'middle', 'end', 'full', 'body_tap', 'linger', 'translated']);
  });

  it('saves one whole-page shot at phone CSS width, and clips a giant page to 20 screens', async () => {
    const { visit } = await check('clean.test');
    const dir = join(outDir, fileId('clean.test'));
    const full = visit.shots.find((s) => s.step === 'full');
    assert.equal(full.label, 'Whole page');
    for (const f of visit.shots.map((s) => s.file)) assert.equal(jpegSize(join(dir, f)).width, 412, f);
    assert.ok(jpegSize(join(dir, full.file)).height > 800);
    const giant = await check('giant.test');
    const g = giant.visit.shots.find((s) => s.step === 'full');
    assert.equal(giant.visit.outcome, 'read');
    assert.equal(jpegSize(join(outDir, fileId('giant.test'), g.file)).height, 20 * 839);
  });

  it('saves the whole-page shot when the walk stops at a wall', async () => {
    const { visit } = await check('wall.test');
    assert.equal(visit.outcome, 'wall');
    assert.ok(visit.shots.some((s) => s.step === 'full'));
  });

  it('keeps no article text beyond the headline', async () => {
    const { result } = await check('clean.test');
    const json = JSON.stringify(result);
    for (const piece of [SECRET, 'pelicans', 'council met', 'Nobody left']) assert.ok(!json.includes(piece), piece);
    assert.ok(json.includes('Council votes to keep the old bridge'));
  });

  it('finds an overlay that appears on scroll and clears it in one tap', async () => {
    const { visit, criteria } = await check('scroll.test');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.blockers.length, 1);
    const [b] = visit.blockers;
    assert.equal(b.trigger, 'scroll');
    assert.equal(b.kind, 'newsletter');
    assert.equal(b.kind_by, 'decision');
    assert.equal(b.cleared, true);
    assert.equal(b.taps_to_clear, 1);
    assert.equal(b.returned, false);
    assert.equal(visit.taps_to_read, 1);
    assert.deepEqual(visit.taps[0], { step: 'blocked_1', purpose: 'dismiss', label: '✕', chosen_by: 'rule' });
    assert.deepEqual(criteria.popups, { score: 70, deductions: ['overlay_on_scroll'] });
  });

  it('counts the tap on a compliant consent notice and takes no points for it', async () => {
    const { visit, criteria, result } = await check('consent.test');
    assert.equal(visit.outcome, 'read');
    const [b] = visit.blockers;
    assert.equal(b.trigger, 'load');
    assert.equal(b.kind, 'consent');
    assert.equal(b.has_reject, true);
    assert.equal(b.compliant_consent, true);
    assert.equal(visit.taps[0].label, 'Reject all');
    assert.equal(visit.taps[0].chosen_by, 'decision');
    assert.equal(visit.taps_to_read, 1);
    assert.equal(result.lead.taps_to_read, 1);
    assert.deepEqual(criteria.popups, { score: 100, deductions: [] });
  });

  it('takes points for a sticky ad that covers more than 30% of the screen', async () => {
    const { visit, criteria } = await check('sticky.test');
    assert.ok(visit.ads.sticky_max_share > 0.3, String(visit.ads.sticky_max_share));
    assert.ok(criteria.ads.deductions.includes('sticky_ad'));
    assert.equal(criteria.ads.score, 70);
  });

  it('does not rate ads when the declared slots never fill', async () => {
    const { visit, criteria } = await check('unfilled.test');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.ads.declared_slots, 3);
    assert.equal(visit.ads.filled_slots, 0);
    assert.equal(visit.ads.served, false);
    assert.deepEqual(criteria.ads, { score: null, not_rated: 'ads_not_served', deductions: [] });
  });

  it('taps a continue reading button and takes structure points for it', async () => {
    const { visit, criteria } = await check('continue.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(visit.taps.filter((t) => t.purpose !== 'body_tap').map((t) => [t.purpose, t.label]), [['continue', 'Continue reading']]);
    assert.equal(visit.taps_to_read, 1);
    assert.equal(visit.structure.continue_buttons, 1);
    assert.ok(criteria.structure.deductions.includes('continue_button'));
    assert.equal(criteria.popups.score, 100);
  });

  it('scores a hard paywall with paywalled markup as a wall', async () => {
    const { result, visit, criteria } = await check('wall.test');
    assert.equal(result.status, 'rated');
    assert.equal(visit.outcome, 'wall');
    assert.equal(visit.taps_to_read, null);
    assert.equal(visit.paywall.level, 'hard');
    assert.equal(visit.paywall.level_by, 'rule');
    assert.equal(visit.paywall.markup_free, false);
    assert.deepEqual(criteria.paywall, { score: 0, deductions: ['paywall_hard'] });
  });

  it('scores a box that cannot be closed when a model judged its kind, and leaves the paywall unrated', async () => {
    const { result, visit, criteria } = await check('stuck.test');
    assert.equal(result.status, 'rated');
    assert.equal(visit.outcome, 'could_not_clear');
    assert.equal(visit.blockers[0].cleared, false);
    assert.equal(visit.blockers[0].taps_to_clear, null);
    assert.equal(visit.taps_to_read, null);
    assert.deepEqual(criteria.popups, { score: 50, deductions: ['overlay_at_load', 'overlay_many_taps'] });
    assert.equal(criteria.paywall.score, null);
    assert.equal(criteria.paywall.not_rated, 'could_not_clear');
    assert.deepEqual(result.findings.find((f) => f.key === 'overlay_many_taps').values, { cleared: 'no' });
  });

  it('scores a page-locking box with no control as 50 per visit and caps the overall, judged or not', async () => {
    const paths = ['/story?a', '/story?b', '/story?c'];
    const sure = (kind, p) => (choice) => ({ kind: choice(kind, p), has_reject: { type: 'noul', yes: 0.05, confidence: 0.9 }, button: choice('none'), proceed: choice('none') });
    for (const decider of [answering({ box: sure('newsletter', 0.9) }), answering({ box: sure('newsletter', 0.3) }), noModel()]) {
      const { result, criteria } = await check('lock.test', { paths, decider });
      assert.deepEqual(result.visits.map((v) => v.outcome), ['could_not_clear', 'could_not_clear', 'could_not_clear']);
      assert.deepEqual(criteria.popups, { score: 50, deductions: ['overlay_at_load', 'overlay_many_taps'] });
      assert.equal(criteria.paywall.not_rated, 'could_not_clear');
      assert.equal(result.scores.capped, true);
      assert.ok(result.scores.overall <= 40);
    }
  });

  it('accepts a consent notice that offers no way to refuse, and scores it as an ordinary overlay', async () => {
    const { visit, criteria } = await check('accept-only.test');
    assert.equal(visit.outcome, 'read');
    const [b] = visit.blockers;
    assert.equal(b.kind, 'consent');
    assert.equal(b.has_reject, false);
    assert.equal(b.compliant_consent, false);
    assert.equal(b.cleared, true);
    assert.equal(b.taps_to_clear, 1);
    assert.equal(visit.taps[0].label, 'Accept all');
    assert.equal(visit.taps_to_read, 1);
    assert.deepEqual(criteria.popups, { score: 65, deductions: ['overlay_at_load'] });
  });

  it('never taps the control that signs the reader up', async () => {
    const { visit, criteria } = await check('sales.test');
    assert.equal(visit.outcome, 'could_not_clear');
    assert.deepEqual(visit.taps, []);
    assert.deepEqual(criteria.popups, { score: 50, deductions: ['overlay_at_load', 'overlay_many_taps'] });
  });

  it('goes through a consent page that stands where the article should be', async () => {
    const { result, visit, criteria } = await check('gate.test');
    assert.equal(result.status, 'rated');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.final_url, 'https://gate.test/story');
    assert.equal(visit.headline, 'Council votes to keep the old bridge');
    assert.equal(visit.first_screen.at_6s.overlay, 1);
    assert.equal(visit.first_screen.headline_visible, false);
    const [b] = visit.blockers;
    assert.equal(b.kind, 'consent');
    assert.equal(b.compliant_consent, false);
    assert.equal(visit.taps[0].label, 'Agree');
    assert.equal(visit.taps_to_read, 1);
    assert.deepEqual(criteria.popups, { score: 65, deductions: ['overlay_at_load'] });
  });

  it('does not call an article read when it was never on screen, and ends as a tool error when what covers it was never identified', async () => {
    const { result, visit } = await check('unseen.test');
    assert.equal(visit.outcome, 'error');
    assert.equal(visit.reason, 'cover_not_identified');
    assert.deepEqual(visit.blockers, []);
    assert.equal(visit.taps_to_read, null);
    assert.equal(result.scores, null);
  });

  it('reads past a box that stays but leaves the article readable, and takes points for the box', async () => {
    const { visit, criteria, decider } = await check('meter.test');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.blockers.length, 1);
    assert.equal(visit.blockers[0].cleared, false);
    assert.equal(visit.taps_to_read, 0);
    assert.equal(visit.body_tap.overlay, false);
    assert.equal(decider.calls.filter((c) => c.questions.kind).length, 1);
    assert.deepEqual(criteria.popups, { score: 65, deductions: ['overlay_at_load'] });
  });

  it('takes no points for a compliant consent notice the page held back until the first touch', async () => {
    const { visit, criteria } = await check('first-touch.test');
    assert.equal(visit.outcome, 'read');
    // The reader's first scroll is a touch, so the notice is met on the way down and its tap counts.
    assert.equal(visit.blockers[0].trigger, 'scroll');
    assert.equal(visit.blockers[0].compliant_consent, true);
    assert.equal(visit.taps_to_read, 1);
    assert.equal(visit.body_tap.overlay, false);
    assert.deepEqual(criteria.popups, { score: 100, deductions: [] });
  });

  it('takes points when a tap on the text raises a pop-up', async () => {
    const { visit, criteria } = await check('tap-trap.test');
    assert.equal(visit.body_tap.overlay, true);
    assert.deepEqual(criteria.popups, { score: 60, deductions: ['body_tap_opened'] });
  });

  it('does not take a box that scrolls away with the page for an overlay', async () => {
    const { visit, criteria, decider } = await check('in-page.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(visit.blockers, []);
    assert.equal(visit.taps_to_read, 0);
    assert.equal(decider.calls.filter((c) => c.questions.kind).length, 0);
    assert.equal(criteria.popups.score, 100);
  });

  it('scrolls on past a box that cannot be closed and lets go further down', async () => {
    const { visit, criteria, decider } = await check('passing.test');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.blockers.length, 1);
    assert.equal(visit.blockers[0].cleared, false);
    assert.equal(visit.blockers[0].trigger, 'scroll');
    assert.equal(decider.calls.filter((c) => c.questions.kind).length, 1);
    assert.deepEqual(criteria.popups, { score: 70, deductions: ['overlay_on_scroll'] });
  });

  it('counts a box that stays once, whatever it shows next', async () => {
    const { visit, criteria } = await check('rotating.test');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.blockers.length, 1);
    assert.deepEqual(criteria.popups, { score: 65, deductions: ['overlay_at_load'] });
  });

  it('does not take a second box with no text for the first one come back', async () => {
    const { visit, criteria } = await check('blank.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(visit.blockers.map((b) => [b.trigger, b.cleared, b.returned]), [['load', true, false], ['scroll', false, false]]);
    assert.deepEqual(criteria.popups, { score: 35, deductions: ['overlay_at_load', 'overlay_on_scroll'] });
  });

  it('clears an overlay that lives inside an iframe', async () => {
    const { visit } = await check('framed.test');
    assert.equal(visit.outcome, 'read');
    const [b] = visit.blockers;
    assert.equal(b.frame, 'iframe');
    assert.equal(b.cleared, true);
    assert.equal(b.taps_to_clear, 1);
    assert.match(b.text, /Support our reporting/);
    assert.equal(visit.taps_to_read, 1);
  });

  it('reads a story of one sentence to its end', async () => {
    const { result, visit } = await check('brief.test');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.reason, undefined);
    assert.equal(visit.headline, 'Council votes to keep the old bridge');
    assert.equal(visit.paywall.level, 'none');
    assert.ok(visit.first_screen.at_6s.article > 0);
    assert.ok(visit.low_confidence.includes('article'));
    assert.equal(typeof result.scores.overall, 'number');
  });

  it('ends a story whose body is a picture as read, not as a failure', async () => {
    const { result, visit } = await check('picture.test');
    assert.equal(result.status, 'rated');
    assert.equal(visit.outcome, 'read');
    assert.ok(visit.shots.some((s) => s.step === 'end'));
    assert.equal(visit.body_tap, null);
  });

  it('walks the page again when it loads itself anew under the walk', async () => {
    const { result, visit } = await check('reload.test');
    assert.equal(result.status, 'rated');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.shots.filter((s) => s.step === 'start').length, 1);
  });

  it('asks the model about a wall with no markup, and obeys it', async () => {
    const { visit, criteria } = await check('leadin.test', { decider: answering({ level: 'lead_in' }) });
    assert.equal(visit.outcome, 'wall');
    assert.equal(visit.paywall.level, 'lead_in');
    assert.equal(visit.paywall.level_by, 'decision');
    assert.equal(criteria.paywall.score, 20);
  });

  it('does not rate a wall the model is unsure of, and reads the page when it says none', async () => {
    const unsure = await check('leadin.test', { decider: answering({ level: 'lead_in', confidence: 0.3 }) });
    assert.equal(unsure.visit.outcome, 'read');
    assert.equal(unsure.visit.paywall, null);
    assert.ok(unsure.visit.low_confidence.includes('paywall.level'));
    assert.equal(unsure.criteria.paywall.score, null);
    const none = await check('footer.test', { decider: answering({ level: 'none' }) });
    assert.equal(none.visit.paywall.level, 'none');
    assert.equal(none.criteria.paywall.score, 100);
  });

  it('reads a long whole article with a subscribe box after it as free, whatever the model says', async () => {
    const { visit, criteria } = await check('longread.test', { decider: answering({ level: 'lead_in' }) });
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.paywall.level, 'none');
    assert.equal(visit.paywall.level_by, 'rule');
    assert.equal(criteria.paywall.score, 100);
  });

  it('finds a consent dialog that comes up after 3 s and never measures it as the article', async () => {
    const box = (choice) => ({ kind: choice('consent'), has_reject: { type: 'noul', yes: 0.05, confidence: 0.9 }, button: choice('none'), proceed: choice('b0') });
    const { visit } = await check('latedialog.test', { decider: answering({ box }) });
    assert.equal(visit.blockers.length, 1);
    assert.equal(visit.blockers[0].kind, 'consent');
    assert.equal(visit.blockers[0].cleared, true);
    assert.equal(visit.blockers[0].has_reject, false);
    assert.equal(visit.headline, 'Council votes to keep the old bridge');
    assert.equal(visit.outcome, 'read');
    const { visit: unjudged } = await check('latedialog.test', { decider: noModel() });
    assert.notEqual(unjudged.outcome, 'read');
  });

  it('reads a story told in a table of pictures from the holder of its headline', async () => {
    const { visit } = await check('infographic.test', { decider: noModel() });
    assert.equal(visit.outcome, 'read');
    assert.ok(visit.low_confidence.includes('article'));
    assert.ok(visit.structure);
  });

  it('does not record an ad that fills the room the page left for it in the article as a pop-up', async () => {
    const { visit, criteria } = await check('inflow.test', { decider: noModel() });
    assert.deepEqual(visit.blockers, []);
    assert.equal(visit.outcome, 'read');
    assert.equal(criteria.popups.score, 100);
  });

  it('ends a short story behind a wall as a wall', async () => {
    const { visit } = await check('brief-wall.test', { decider: answering({ level: 'hard' }) });
    assert.equal(visit.outcome, 'wall');
    assert.equal(visit.paywall.level, 'hard');
  });

  it('never taps a way on that is a link, nor on an unsure reading', async () => {
    const sure = (choice) => ({ kind: choice('consent'), has_reject: { type: 'noul', yes: 0.05, confidence: 0.9 }, button: choice('none'), proceed: choice('b0') });
    const unsure = (choice) => ({
      kind: { type: 'choice', choice: 'consent', probabilities: { consent: 0.35, paywall: 0.33 }, confidence: 0.35 },
      has_reject: { type: 'noul', yes: 0.5, confidence: 0.1 },
      button: choice('none', 0.4),
      proceed: { type: 'choice', choice: 'b0', probabilities: { b0: 0.36, none: 0.34 }, confidence: 0.36 },
    });
    for (const box of [sure, unsure]) {
      const { visit } = await check('payorok.test', { decider: answering({ box }) });
      assert.equal(visit.outcome, 'could_not_clear');
      assert.deepEqual(visit.taps, []);
    }
    assert.ok(!web.requests.includes('https://payorok.test/subscribe'));
  });

  it('charges a box that no model judged and that stayed as an ordinary overlay', async () => {
    const { visit, criteria } = await check('banner.test', { decider: noModel() });
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.blockers[0].kind_by, 'rule');
    assert.equal(visit.blockers[0].cleared, false);
    assert.deepEqual(criteria.popups, { score: 65, deductions: ['overlay_at_load'] });
  });

  it('records no refusal when the way on is taken, and marks a model that said yes as unsure', async () => {
    const box = (choice) => ({ kind: choice('consent'), has_reject: { type: 'noul', yes: 0.95, confidence: 0.9 }, button: choice('none', 0.5), proceed: choice('b0') });
    const { visit, criteria } = await check('missed.test', { decider: answering({ box }) });
    assert.equal(visit.blockers[0].has_reject, false);
    assert.equal(visit.blockers[0].compliant_consent, false);
    assert.ok(visit.low_confidence.includes('blocker_1.has_reject'));
    assert.equal(visit.taps[0].label, 'Accept all');
    assert.ok(criteria.popups.score < 100);
  });

  it('sends no text of an article whose paragraphs are not measured', async () => {
    const { visit, decider } = await check('spans.test', { decider: answering({ level: 'none' }) });
    assert.ok(visit.outcome);
    for (const c of decider.calls.filter((x) => x.questions.level)) assert.equal(c.state.block_after_text, '');
  });

  it('keeps the first response when the page loads itself anew', async () => {
    const tdm = await check('tdm.test');
    assert.equal(tdm.result.rights_reserved, true);
    assert.equal(tdm.decider.calls.length, 0);
    const down = await check('down.test');
    assert.equal(down.visit.outcome, 'blocked');
    assert.equal(down.visit.reason, 'http_503');
  });

  it('reports a bot challenge as blocked, never as a page that is not an article', async () => {
    for (const host of ['accepted.test', 'captcha.test', 'radware.test']) {
      const { visit } = await check(host);
      assert.equal(visit.outcome, 'blocked', host);
      assert.equal(visit.reason, 'challenge', host);
    }
  });

  it('takes translation points for a page marked notranslate', async () => {
    const { result, criteria } = await check('notranslate.test');
    assert.equal(result.translation.notranslate, true);
    assert.equal(result.translation.lang_declared, 'en');
    assert.equal(result.translation.lang_matches, true);
    assert.deepEqual(criteria.translation, { score: 40, deductions: ['notranslate'] });
  });

  it('never asks a model about a site that reserves rights', async () => {
    const { result, visit, decider } = await check('reserved.test', { translatePass: true });
    assert.equal(result.rights_reserved, true);
    assert.equal(decider.calls.length, 0);
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.blockers[0].kind_by, 'rule');
    assert.equal(visit.blockers[0].cleared, true);
    assert.equal(result.translation.pass.reason, 'rights_reserved');
    assert.ok(!web.requests.some((u) => u.includes('translate.google.com') && u.includes('reserved.test')));
  });

  it('refuses a home page', async () => {
    const { result, visit } = await check('home.test', { path: '/news' });
    assert.equal(result.status, 'not_an_article');
    assert.equal(visit.outcome, 'not_an_article');
    assert.equal(result.scores, null);
  });

  it('obeys robots.txt and loads no page', async () => {
    const { result } = await check('robots.test');
    assert.equal(result.status, 'blocked');
    assert.equal(result.reason, 'robots');
    assert.deepEqual(result.visits, []);
    assert.ok(!web.requests.some((u) => u.includes('robots.test')));
  });
});

it('throws ProxyUnavailable when the proxy answers 407', async () => {
  const proxy = createServer((_, res) => res.writeHead(407, { 'proxy-authenticate': 'Basic realm="proxy"' }).end());
  proxy.on('connect', (_, socket) => socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'));
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch();
  try {
    await assert.rejects(
      checkSite({
        browser,
        site: { id: 'proxied.test', urls: ['http://proxied.test/story'] },
        agent,
        decider: fakeDecider(),
        options: { outDir, translatePass: false, proxy: `http://127.0.0.1:${proxy.address().port}` },
      }),
      ProxyUnavailable,
    );
  } finally {
    await browser.close();
    proxy.close();
  }
});

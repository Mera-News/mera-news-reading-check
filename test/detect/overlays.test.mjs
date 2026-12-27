import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright';
import { findBlocker, findLayers, recordLook, tapButton } from '../../src/detect/overlays.mjs';

const ARTICLE = `<article><h1>Headline</h1>${'<p>Body text of the story, long enough to fill a line or two.</p>'.repeat(40)}</article>`;
const doc = (body, style = '') =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${style}</style></head><body>${body}</body></html>`;
const modal = (inner) =>
  `<div id="m" style="position:fixed;inset:0;background:rgba(0,0,0,.6)"><div style="margin:120px 24px;background:#fff;padding:16px">${inner}</div></div>`;

const pages = {
  'http://site.test/plain': doc(ARTICLE),
  'http://site.test/header': doc(`<header style="position:sticky;top:0;height:56px;background:#eee"><a href="/">Home</a></header>${ARTICLE}`),
  'http://site.test/modal': doc(ARTICLE + modal('<p>Join our newsletter</p><button onclick="document.getElementById(\'m\').remove()">Subscribe</button><a href="#">Maybe later</a>')),
  'http://site.test/close': doc(ARTICLE + modal('<span style="display:inline-block;width:32px;height:32px">×</span><p>Join our newsletter</p><button>Subscribe</button>')),
  'http://site.test/framed': doc(`${ARTICLE}<iframe src="http://frame.test/box" style="position:fixed;top:100px;left:0;width:100%;height:700px;border:0"></iframe>`),
  'http://frame.test/box': doc('<p>Support our work</p><button>Give now</button><button aria-label="Close">✕</button>'),
  'http://site.test/inflow': doc(`<iframe src="http://frame.test/inner" style="display:block;width:100%;height:800px;border:0"></iframe>${ARTICLE}`),
  'http://frame.test/inner': doc(`<p>Embedded player</p><div style="position:fixed;inset:0;background:#fff"><p>Before you watch</p><button>Go on</button></div>`),
  'http://site.test/locked': doc(
    `${ARTICLE}<div style="position:absolute;top:400px;left:60px;width:290px;height:120px;background:#fff"><p>Sign in to go on</p><button>Sign in</button></div>`,
    'body{overflow:hidden}',
  ),
  // The body is clipped but the root scrolls, so the page is not locked: an absolute box is page content.
  'http://site.test/body-clipped': doc(
    `${ARTICLE}<div style="position:absolute;top:60px;left:0;width:100%;height:600px;background:#dde"><p>Advertisement</p><a href="/buy">Learn more</a></div>`,
    'html{overflow-y:scroll}body{overflow:hidden}',
  ),
  'http://site.test/dialog-in-flow': doc(`<div role="dialog" style="position:relative;border:1px solid #ccc;height:700px"><h3>So you liked that story</h3><a href="/subscribe">Subscribe</a></div>${ARTICLE}`),
  'http://site.test/shadow': doc(`${ARTICLE}<div id="host"></div><script>
    document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML =
      '<div style="position:fixed;inset:0;background:#fff"><p>Your privacy settings</p><button>Agree</button><button>Settings</button></div>';
  </script>`),
  'http://site.test/ad-bars': doc(`<div style="position:sticky;top:0;height:12vh;background:#dde">Advertisement</div>${ARTICLE}
    <div style="position:fixed;left:0;right:0;bottom:0;height:27vh;background:#dde">Advertisement <button aria-label="Close">✕</button></div>`),
  'http://site.test/sticky-aside': doc(`<aside style="position:sticky;top:0;height:600px;background:#eee"><a href="/letters">Sign up for our newsletters</a></aside>${ARTICLE}`),
  'http://site.test/window': doc(`<article><h1>Headline</h1><p>Opening line of the story.</p>
    <div style="position:relative;height:500px;clip-path:inset(0)"><div style="position:fixed;inset:0;background:#abc">Advertisement <a href="/ad">Learn more</a></div></div>
    ${'<p>Body text of the story, long enough to fill a line or two.</p>'.repeat(40)}</article>`),
  // The pages below hide the box when its way out is tapped.
  'http://site.test/icon': doc(ARTICLE + modal('<p>Join our newsletter</p><button>Subscribe</button><button class="box__btn" onclick="document.getElementById(\'m\').remove()"><svg class="icon icon--close" width="24" height="24"></svg></button>')),
  'http://site.test/icon-div': doc(ARTICLE + modal('<div class="popupClose" style="width:32px;height:32px" onclick="document.getElementById(\'m\').remove()"></div><p>Join our newsletter</p><button>Subscribe</button><div class="enclosed disclosure" style="width:32px;height:32px"></div>')),
  'http://site.test/icon-img': doc(ARTICLE + modal('<a href="#" onclick="document.getElementById(\'m\').remove()"><img alt="Close" width="24" height="24" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></a><p>Join our newsletter</p><button>Subscribe</button>')),
  'http://site.test/close-covered': doc(ARTICLE + modal('<span style="display:inline-block;width:32px;height:32px">×</span><p>Join our newsletter</p><button>Subscribe</button>')
    + '<div style="position:fixed;top:100px;left:0;width:200px;height:120px;background:#abc">Advertisement</div>'),
  'http://site.test/held': doc(ARTICLE + `<div id="m" role="button" tabindex="0" style="position:fixed;inset:0;background:#fff"><p>Join our newsletter</p><button>Subscribe</button><button aria-label="Close pop-up" onclick="document.getElementById('m').remove()"><svg width="24" height="24"></svg></button></div>`),
  // Controls that are plain boxes: only the pointer says they can be tapped.
  'http://site.test/plain-controls': doc(ARTICLE + modal(`<p>We care about your privacy</p><p style="cursor:pointer">${'Tap anywhere in this long paragraph to read about how we and our partners use your data. '.repeat(2)}</p>
    <div class="btn"><span><div style="cursor:pointer" onclick="document.getElementById('m').remove()"><span>Accept all</span></div></span></div>
    <div class="btn"><span><div style="cursor:pointer"><span>Reject all</span></div></span></div>`)),
  // A sheet over the page and, beside it in the markup, the box that stands on it.
  'http://site.test/sheet': doc(`${ARTICLE}<div id="s" style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:10"></div>
    <div id="b" style="position:fixed;left:20px;right:20px;top:300px;height:200px;z-index:11;background:#fff"><p>Before you go</p><a href="http://shop.test/">A story from a sponsor</a>
    <div class="exitCloseBtn" style="position:absolute;top:8px;right:8px;width:24px;height:24px" onclick="document.getElementById('s').remove();document.getElementById('b').remove()"></div></div>
    <div style="position:fixed;left:0;right:0;bottom:0;height:60px;background:#dde">Advertisement <a href="http://shop.test/">Shop</a></div>`),
  'http://site.test/sheet-flow': doc(`${ARTICLE}<div style="position:fixed;inset:0;background:#000;opacity:.4;z-index:10"></div>
    <div style="position:absolute;top:60px;left:0;width:100%;z-index:11"><div style="background:#fff;height:560px"><p>Your choices regarding cookies</p><button>Submit preferences</button></div></div>`),
  'http://site.test/backdrop': doc(`<div style="position:fixed;inset:0;background:#eef"></div><div style="position:relative"><a href="/">Home</a>${ARTICLE.replaceAll('article', 'section')}</div>`),
  // The way out is a drawing in the corner that no name tells apart.
  'http://site.test/corner': doc(`${ARTICLE}<div id="m" style="position:fixed;inset:0;background:#fff"><div class="a1b2" style="position:absolute;top:12px;right:12px;width:28px;height:28px;cursor:pointer" onclick="document.getElementById('m').remove()"><svg width="28" height="28"></svg></div>
    <p style="margin-top:80px">Sponsored</p><div style="width:20px;height:20px;cursor:pointer"><svg width="20" height="20"></svg></div><a href="http://shop.test/">Learn more</a></div>`),
  'http://site.test/corner-named': doc(`${ARTICLE}<div id="m" style="position:fixed;inset:0;background:#fff"><div class="a1b2" style="position:absolute;top:12px;right:12px;width:28px;height:28px;cursor:pointer"><svg width="28" height="28"></svg></div>
    <p style="margin-top:80px">Sponsored</p><button aria-label="Close" style="width:40px;height:40px"></button></div>`),
  'http://site.test/corner-share': doc(`${ARTICLE}<div style="position:fixed;inset:0;background:#fff"><button aria-label="Share this story" style="position:absolute;top:12px;right:12px;width:28px;height:28px"></button><p>A story in pictures</p></div>`),
  'http://site.test/consent-accept': doc(ARTICLE + `<div class="fc-consent-root"><div class="fc-dialog-container" style="position:fixed;inset:0;background:#fff">
    <p>This site asks for consent to use your data</p><button class="fc-cta-consent">Consent</button><button class="fc-cta-manage-options">Manage options</button></div></div>`),
  // A second notice lies over the button of the first.
  'http://site.test/stacked': doc(`${ARTICLE}<div style="position:fixed;inset:0;background:#fff"><p>This site asks for consent</p><button>Learn more</button>
    <button style="position:absolute;left:40px;right:40px;top:650px;height:44px">Consent</button></div>
    <div id="bar" style="position:fixed;left:0;right:0;top:620px;height:160px;background:#222;color:#fff"><p>We use cookies</p><button onclick="document.getElementById('bar').remove()">Agree</button></div>`),
  // Another box lies over the middle of the button and leaves its right end free.
  'http://site.test/half-covered': doc(`${ARTICLE}<div id="m" style="position:fixed;inset:0;background:#fff"><p>We use cookies</p>
    <button style="position:absolute;left:40px;width:330px;top:650px;height:44px" onclick="document.getElementById('m').remove()">Reject all</button></div>
    <div style="position:fixed;left:0;width:260px;top:500px;height:300px"></div>`),
  // A sticky ad whose grip is drawn in a closed shadow tree, as Google's anchor ad does.
  'http://site.test/grip': doc(`${ARTICLE}<ins id="gpt_unit_1" data-anchor-status="displayed" style="display:block;position:fixed;top:0;left:0;width:100%;height:420px;background:#dde">
    <iframe src="http://frame.test/ad" style="display:block;width:100%;height:415px;border:0"></iframe>
    <div class="grippy-host" style="position:absolute;top:420px;width:100%"></div></ins><script>
    document.querySelector('.grippy-host').attachShadow({ mode: 'closed' }).innerHTML =
      '<div style="position:absolute;top:0;left:0;width:80px;height:25px;background:#fff" onclick="document.querySelector(\\'ins\\').style.height = 0; document.querySelector(\\'iframe\\').remove()"></div>';
  </script>`),
  'http://frame.test/ad': doc('<p>Folding piano</p><a href="http://shop.test/">Open</a>'),
  'http://site.test/consent': doc(ARTICLE + `<div id="acconsento-click"><div class="acconsento-click-consent-banner" style="position:fixed;inset:0;background:#fff">
    <p>We use cookies</p>
    <div id="acconsento-click-button-accept-all"><div role="button">Accept all</div></div>
    <div id="acconsento-click-button-necessary-only"><div role="button">Only necessary</div></div></div></div>`),
};

let browser;
let page;
before(async () => {
  browser = await chromium.launch();
  const context = await browser.newContext({ ...devices['Pixel 7'] });
  await context.route('**/*', (route) => {
    const body = pages[route.request().url()];
    return body ? route.fulfill({ contentType: 'text/html; charset=utf-8', body }) : route.abort();
  });
  page = await context.newPage();
});
after(() => browser?.close());

const article = { selector: 'article' };
const open = async (path) => {
  await page.goto(`http://site.test/${path}`);
  return findBlocker(page, article);
};

test('no overlay gives null', async () => {
  assert.equal(await open('plain'), null);
});

test('a small sticky header gives null', async () => {
  assert.equal(await open('header'), null);
});

test('a fixed full-screen modal is found with its buttons', async () => {
  const b = await open('modal');
  assert.equal(b.coverage, 1);
  assert.equal(b.frame, 'top');
  assert.match(b.text, /Join our newsletter/);
  assert.deepEqual(b.buttons.map((x) => [x.index, x.label, x.role, x.frame]), [
    [0, 'Subscribe', 'button', 'top'],
    [1, 'Maybe later', 'link', 'top'],
  ]);
  assert.ok(b.buttons[0].box.bottom > b.buttons[0].box.top);
  assert.equal(b.rule_kind, null);
  assert.equal(b.rule_button, null);
  assert.equal(b.rule_has_reject, null);
});

test('an overlay with a close mark gets rule_button', async () => {
  const b = await open('close');
  assert.equal(b.buttons[b.rule_button].label, '×');
  assert.equal(b.rule_has_reject, true);
  assert.equal(b.rule_kind, null);
});

test('an overlay inside an iframe is found with its buttons', async () => {
  const b = await open('framed');
  assert.ok(b.coverage > 0.3);
  assert.equal(b.frame, 'iframe');
  assert.match(b.text, /Support our work/);
  assert.deepEqual(b.buttons.map((x) => [x.label, x.frame]), [['Give now', 'iframe'], ['✕', 'iframe']]);
  assert.ok(b.buttons[0].box.top >= 100);
  assert.equal(b.rule_button, 1);
});

test('a frame in the page flow is not an overlay, however much of it its content fills', async () => {
  assert.equal(await open('inflow'), null);
});

test('a clipped body under a scrolling root does not lock the page', async () => {
  assert.equal(await open('body-clipped'), null);
});

test('a scroll-locked page with a centred box is found', async () => {
  const b = await open('locked');
  assert.ok(b.coverage <= 0.3);
  assert.deepEqual(b.buttons.map((x) => x.label), ['Sign in']);
});

test('tapButton removes the overlay', async () => {
  const b = await open('modal');
  await tapButton(page, b, 0);
  assert.equal(await findBlocker(page, article), null);
});

test('a known consent platform is named with its reject control', async () => {
  const b = await open('consent');
  assert.equal(b.rule_kind, 'consent');
  assert.equal(b.rule_has_reject, true);
  assert.equal(b.buttons[b.rule_button].label, 'Only necessary');
  assert.deepEqual(await page.evaluate(() => Object.keys(window).filter((k) => /autoconsent/i.test(k))), []);
});

test('a box marked as a dialog that sits in the page flow is not an overlay', async () => {
  assert.equal(await open('dialog-in-flow'), null);
});

test('an overlay inside a shadow tree is found with its buttons', async () => {
  const b = await open('shadow');
  assert.equal(b.coverage, 1);
  assert.match(b.text, /Your privacy settings/);
  assert.deepEqual(b.buttons.map((x) => x.label), ['Agree', 'Settings']);
  assert.equal(b.locked, false);
});

test('fixed and sticky ad bars under 30% of the screen are not a blocker, wherever the reader is', async () => {
  assert.equal(await open('ad-bars'), null);
  await page.evaluate(() => scrollTo(0, 900));
  assert.equal(await findBlocker(page, article), null);
});

test('a sticky box counts only where it lies over other content', async () => {
  assert.equal(await open('sticky-aside'), null);
  await page.evaluate(() => scrollTo(0, 900));
  const b = await findBlocker(page, article);
  assert.ok(b.coverage > 0.3);
  assert.deepEqual(b.buttons.map((x) => x.label), ['Sign up for our newsletters']);
});

test('a fixed box seen through a window that scrolls with the page is page content', async () => {
  assert.equal(await open('window'), null);
});

test('a close control drawn as an icon is found by its name', async () => {
  for (const path of ['icon', 'icon-div', 'icon-img']) {
    const b = await open(path);
    assert.equal(b.buttons.filter((x) => x.label === '✕').length, 1, path);
    assert.equal(b.buttons[b.rule_button].label, '✕', path);
    await tapButton(page, b, b.rule_button);
    assert.equal(await findBlocker(page, article), null, path);
  }
});

test('a close mark that lies under another box is not the way out', async () => {
  const b = await open('close-covered');
  assert.equal(b.rule_button, null);
});

test('a sticky ad folds away by a grip drawn in a closed shadow tree', async () => {
  const b = await open('grip');
  assert.equal(b.buttons[b.rule_button].frame, 'top');
  assert.equal(b.buttons[b.rule_button].label, '✕');
  await tapButton(page, b, b.rule_button);
  assert.equal(await findBlocker(page, article), null);
});

test('controls inside a box that is itself marked as a button are found', async () => {
  const b = await open('held');
  assert.deepEqual(b.buttons.map((x) => x.label), ['Subscribe', 'Close pop-up']);
  assert.equal(b.rule_button, 1);
});

test('a plain box that shows a pointer and a short label is a control', async () => {
  const b = await open('plain-controls');
  assert.deepEqual(b.buttons.map((x) => [x.label, x.role]), [['Accept all', 'generic'], ['Reject all', 'generic']]);
  await tapButton(page, b, 0);
  assert.equal(await findBlocker(page, article), null);
});

test('a box that stands on a sheet is read with it, and a bar the sheet covers is not', async () => {
  const b = await open('sheet');
  assert.match(b.text, /Before you go/);
  assert.deepEqual(b.buttons.map((x) => x.label), ['A story from a sponsor', '✕']);
  await tapButton(page, b, b.rule_button);
  assert.equal(await findBlocker(page, article), null);
});

test('a box laid on a fixed sheet without being fixed itself is part of the overlay', async () => {
  const b = await open('sheet-flow');
  assert.match(b.text, /Your choices regarding cookies/);
  assert.deepEqual(b.buttons.map((x) => x.label), ['Submit preferences']);
  assert.ok(b.largest > 0.9);
  // The sheet stays put when the page scrolls, so the overlay does too.
  await page.evaluate(() => scrollTo(0, 40));
  assert.equal((await findBlocker(page, article)).top, 0);
});

test('a page laid over a fixed backdrop is not an overlay', async () => {
  assert.equal(await open('backdrop'), null);
});

test('a lone drawing in the top right corner of a box is its way out when no control is named as one', async () => {
  const b = await open('corner');
  assert.deepEqual(b.buttons.map((x) => x.label), ['', 'Learn more']);
  assert.equal(b.rule_button, 0);
  await tapButton(page, b, 0);
  assert.equal(await findBlocker(page, article), null);
  const named = await open('corner-named');
  assert.equal(named.buttons[named.rule_button].label, 'Close');
  // A control in that corner that says what it is, and is not a close, is not the way out.
  assert.equal((await open('corner-share')).rule_button, null);
});

test('a known consent platform with no refusal in one tap is named with its accept control', async () => {
  const b = await open('consent-accept');
  assert.equal(b.rule_kind, 'consent');
  assert.equal(b.rule_button, null);
  assert.equal(b.rule_has_reject, null);
  assert.equal(b.buttons[b.rule_proceed].label, 'Consent');
  assert.equal((await open('consent')).rule_proceed, 0);
  assert.equal((await open('modal')).rule_proceed, null);
});

test('a control under another box is left out, and the box on top is read with the one it lies on', async () => {
  const b = await open('stacked');
  assert.deepEqual(b.buttons.map((x) => x.label), ['Learn more', 'Agree']);
  await tapButton(page, b, 1);
  assert.deepEqual((await findBlocker(page, article)).buttons.map((x) => x.label), ['Learn more', 'Consent']);
});

test('a control that another box half covers is tapped where a touch reaches it', async () => {
  const b = await open('half-covered');
  assert.deepEqual(b.buttons.map((x) => x.label), ['Reject all']);
  await tapButton(page, b, 0);
  assert.equal(await findBlocker(page, article), null);
});

test('a layer keeps one entry over the looks, and becomes what it turns out to be', () => {
  const at = (id, over = {}) => ({ id, kind: 'box', share: 0.06, box: { top: 0, bottom: 50, left: 0, right: 412 }, close: false, text: id, ad: false, ...over });
  const kinds = (...looks) => {
    const visit = { looks: [], layers: [], taps: [{ step: 'blocked_1', purpose: 'dismiss' }] };
    looks.forEach((layers, i) => recordLook(visit, layers.some((l) => l.alone) ? 'blocked_1' : `scroll_${i}`, { covered: 0, layers }));
    return visit.layers.map((l) => l.kind + (l.shrunk_from ? ' shrunk' : ''));
  };
  // A header half off the screen, on a page moved sideways, looks like a box for one look.
  assert.deepEqual(kinds([at('a')], [at('a', { kind: 'bar' })]), ['bar']);
  assert.deepEqual(kinds([at('a', { kind: 'bar' })], [at('a', { close: true })]), ['box']);
  // Another element in the same place, once the first is gone.
  assert.deepEqual(kinds([at('a')], [at('b')]), ['box']);
  assert.deepEqual(kinds([at('a', { kind: 'bar' })], [at('b')]), ['box']);
  assert.deepEqual(kinds([at('a')], [at('a'), at('b', { box: { top: 100, bottom: 150, left: 0, right: 412 } })]), ['box', 'box']);
  // The strip of the next story laid over the strip of the last: the reader sees one.
  assert.deepEqual(kinds([at('a')], [at('a', { share: 0.01 }), at('b')]), ['box']);
  // Without the tab its close mark was on, it is a little lower.
  assert.deepEqual(kinds([at('a')], [at('b', { share: 0.05, box: { top: 11, bottom: 50, left: 0, right: 412 } })]), ['box']);
  // It slid into that place from below.
  const low = { share: 0.02, box: { top: 30, bottom: 50, left: 0, right: 412 } };
  assert.deepEqual(kinds([at('a')], [at('a'), at('b', low)], [at('a', { share: 0.01 }), at('b', { kind: 'ad' })]), ['ad']);
  const big = at('a', { kind: 'overlay', alone: true, share: 0.45, ad: true });
  assert.deepEqual(kinds([big], [at('a', { kind: 'ad', share: 0.13 })]), ['ad shrunk']);
  // Folded away to a tab: that is closed.
  assert.deepEqual(kinds([big], [at('a', { kind: 'ad', share: 0.006 })]), ['ad']);
});

test('a big box that comes up between the look for one and the look at the layers is no layer', async () => {
  await page.goto('http://site.test/modal');
  assert.deepEqual((await findLayers(page, null, false)).layers.map((l) => [l.kind, l.alone]), [['overlay', false]]);
  assert.deepEqual((await findLayers(page, null, true)).layers.map((l) => [l.kind, l.alone]), [['overlay', true]]);
});

const layer = (id, over = {}) => ({ id, kind: 'box', share: 0.06, box: { top: 0, bottom: 50, left: 0, right: 412 }, close: false, text: id, ad: false, ...over });
const recorded = (steps, taps = []) => {
  const visit = { looks: [], layers: [], taps };
  for (const [step, layers] of steps) recordLook(visit, step, { covered: 0, layers });
  return visit;
};

test('a small box that grows until it covers the article alone is that overlay from the start', () => {
  const head = layer('h', { kind: 'bar', share: 0.0625 });
  const v = recorded([
    ['arrive_2s', [head, layer('n', { share: 0.28, box: { top: 600, bottom: 839, left: 0, right: 412 } })]],
    ['arrive_6s', [head, layer('n', { kind: 'overlay', alone: true, share: 0.75, box: { top: 210, bottom: 839, left: 0, right: 412 } })]],
  ]);
  assert.deepEqual(v.layers.map((l) => l.kind), ['bar']);
  assert.deepEqual(v.looks.map((l) => l.floating), [0, 0]);
  assert.deepEqual(v.looks[0].layers.map((l) => l.kind), ['bar', 'overlay']);
  // What only stands on the box that grew stays what it was.
  const on = recorded([['arrive_2s', [layer('t')]], ['arrive_6s', [layer('t', { kind: 'overlay' }), layer('n', { kind: 'overlay', alone: true, share: 0.75 })]]]);
  assert.deepEqual(on.layers.map((l) => l.kind), ['box']);
});

test('a box that took turns with another in one place, and then covers the article beside it, leaves the other in the record', () => {
  const slot = { share: 0.2, box: { top: 660, bottom: 839, left: 0, right: 412 } };
  const big = layer('a', { kind: 'overlay', alone: true, share: 0.6, box: { top: 0, bottom: 500, left: 0, right: 412 } });
  for (const last of [[big, layer('b', slot)], [layer('b', slot), big]]) {
    const v = recorded([['arrive_2s', [layer('a', slot)]], ['arrive_6s', [layer('b', slot)]], ['blocked_1', last]]);
    assert.deepEqual(v.layers.map(({ first_seen, ids, kind, share, text }) => ({ first_seen, ids, kind, share, text })), [{ first_seen: 'arrive_6s', ids: ['b'], kind: 'box', share: 0.2, text: 'b' }]);
    assert.deepEqual(v.looks.map((l) => l.floating), [0, 0.2, 0.2]);
  }
});

test('every look keeps what it saw, a big box too', () => {
  const box = { top: 210, bottom: 839, left: 0, right: 412 };
  const v = recorded([['blocked_1', [layer('n', { kind: 'overlay', alone: true, share: 0.75, box, close: null })]]]);
  assert.deepEqual(v.looks[0].layers, [{ id: 'n', kind: 'overlay', share: 0.75, box, close: null, ad: false }]);
});

test('a notice whose words come late is a consent notice in the looks before that too', () => {
  const slot = { share: 0.27, box: { top: 610, bottom: 839, left: 0, right: 412 } };
  const head = layer('h', { kind: 'bar', share: 0.0625 });
  for (const late of ['n', 'redrawn']) {
    const v = recorded([['arrive_2s', [head, layer('n', { ...slot, text: '' })]], ['arrive_6s', [head, layer(late, { ...slot, kind: 'consent', text: 'We use cookies' })]]]);
    assert.deepEqual(v.looks.map((l) => l.floating), [0, 0]);
    assert.deepEqual(v.layers.map((l) => l.kind), ['bar', 'consent']);
  }
  // A strip that comes up where the notice was is no notice.
  const strip = recorded([['arrive_2s', [layer('n', { ...slot, kind: 'consent' })]], ['linger', [layer('s', slot)]]]);
  assert.deepEqual(strip.layers.map((l) => l.kind), ['consent', 'box']);
  assert.deepEqual(strip.looks.map((l) => l.floating), [0, 0.27]);
});

test('an ad is one that could not be closed only after a tap on it', () => {
  const big = layer('a', { kind: 'overlay', alone: true, ad: true, share: 0.45 });
  const small = layer('a', { kind: 'ad', ad: true, share: 0.13 });
  const tap = [{ step: 'blocked_1', purpose: 'dismiss' }];
  assert.equal(recorded([['blocked_1', [big]], ['start', [small]]], tap).layers[0].shrunk_from, 0.45);
  // It folded by itself before anything was tapped.
  assert.equal(recorded([['arrive_2s', [big]], ['start', [small]]], tap).layers[0].shrunk_from, undefined);
  assert.equal(recorded([['blocked_1', [big]], ['start', [small]]]).layers[0].shrunk_from, undefined);
});

test('an ad slot that fills again at another height is one ad, and two seen together are two', () => {
  const ad = (id, top, over = {}) => layer(id, { kind: 'ad', ad: true, box: { top, bottom: 839, left: 0, right: 412 }, ...over });
  assert.equal(recorded([['start', [ad('a', 789)]], ['scroll_1', [ad('b', 739)]]]).layers.length, 1);
  // Known for an ad only at the second look.
  assert.equal(recorded([['start', [ad('a', 789)]], ['scroll_1', [{ ...ad('b', 739), kind: 'box' }]], ['scroll_2', [ad('b', 739)]]]).layers.length, 1);
  assert.equal(recorded([['start', [ad('a', 789)]], ['scroll_1', [ad('a', 789), ad('b', 739)]]]).layers.length, 2);
  const top = layer('t', { kind: 'ad', ad: true, box: { top: 0, bottom: 100, left: 0, right: 412 } });
  assert.equal(recorded([['start', [ad('a', 789)]], ['scroll_1', [top]]]).layers.length, 2);
});

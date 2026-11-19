import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright';
import { findBlocker, tapButton } from '../../src/detect/overlays.mjs';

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

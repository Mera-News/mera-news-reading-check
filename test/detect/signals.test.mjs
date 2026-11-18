import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { nativeAsks, readSpeed, openedElsewhere } from '../../src/detect/signals.mjs';

const doc = (body) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${body}</body></html>`;
// A 1x1 GIF, stretched by the page.
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');

const pages = {
  'http://site.test/quiet': doc('<p>Nothing here asks for anything.</p>'),
  'http://site.test/asks': doc(`<p>Story</p><script>
    Notification.requestPermission();
    window.dispatchEvent(new Event('beforeinstallprompt'));
  </script>`),
  'http://site.test/slow': doc(`<p id="p">Story text</p><script>
    setTimeout(() => {
      const img = new Image();
      img.src = '/late.gif';
      img.style.cssText = 'display:block;width:300px;height:300px';
      document.body.prepend(img);
    }, 900);
  </script>`),
  'http://site.test/opens': doc(`<p id="p" onclick="window.open('http://site.test/quiet')">Story text</p><a id="go" href="http://other.test/landing">More</a>`),
  'http://other.test/landing': doc('<p>Somewhere else</p>'),
};

let browser;
let context;
let page;
before(async () => {
  browser = await chromium.launch();
  context = await browser.newContext({ ...devices['Pixel 7'] });
  await context.addInitScript({ path: fileURLToPath(new URL('../../src/inpage/init.js', import.meta.url)) });
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url.endsWith('/late.gif')) return route.fulfill({ contentType: 'image/gif', body: GIF });
    return pages[url] ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: pages[url] }) : route.abort();
  });
  page = await context.newPage();
});
after(() => browser?.close());

test('a quiet page asks for nothing and leaves no enumerable trace', async () => {
  await page.goto('http://site.test/quiet');
  assert.deepEqual(await nativeAsks(page), { notification: false, install: false });
  assert.equal(await page.evaluate(() => Object.keys(window).includes('__readingCheck')), false);
});

test('nativeAsks sees a notification request made on load and an install prompt', async () => {
  await page.goto('http://site.test/asks');
  assert.deepEqual(await nativeAsks(page), { notification: true, install: true });
});

test('readSpeed returns numbers after a late image and a layout shift', async () => {
  await page.goto('http://site.test/slow');
  await page.waitForFunction(() => document.images[0]?.complete);
  await page.waitForTimeout(700);
  await page.touchscreen.tap(200, 500);
  await page.waitForTimeout(300);
  const speed = await readSpeed(page);
  assert.ok(speed.lcp_ms > 0, `lcp ${speed.lcp_ms}`);
  assert.ok(speed.cls > 0, `cls ${speed.cls}`);
  assert.equal(typeof speed.tap_response_ms, 'number');
  assert.equal(speed.throttled, false);
});

test('openedElsewhere sees a window.open and a navigation, once each', async () => {
  await page.goto('http://site.test/opens');
  assert.deepEqual(await openedElsewhere(page), { new_tab: false, navigated: false });
  await page.locator('#p').tap();
  assert.deepEqual(await openedElsewhere(page), { new_tab: true, navigated: false });
  assert.deepEqual(await openedElsewhere(page), { new_tab: false, navigated: false });
  await page.locator('#go').tap();
  await page.waitForURL('http://other.test/landing');
  assert.deepEqual(await openedElsewhere(page), { new_tab: false, navigated: true });
  await page.goto('http://site.test/quiet');
  assert.deepEqual(await openedElsewhere(page), { new_tab: false, navigated: false });
});

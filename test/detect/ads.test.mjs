import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { watchAds } from '../../src/detect/ads.mjs';

const listPath = fileURLToPath(new URL('./easylist-sample.txt', import.meta.url));
const viewport = { width: 400, height: 800 };
const article = { selector: 'article' };
const para = '<p style="height:400px;margin:0">Text</p>';
// A stream of drawn frames, so a test video really plays without any media file.
const stream = `<script>
  function frames() {
    const canvas = document.createElement('canvas');
    const pen = canvas.getContext('2d');
    setInterval(() => pen.fillRect(0, 0, Math.random() * 100, 100), 50);
    return canvas.captureStream();
  }
</script>`;
const shell = (body) => `<!doctype html><html><body style="margin:0">${body}</body></html>`;

let browser;
before(async () => {
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
});
after(() => browser.close());

// Serves one synthetic page and a fake ad host from memory, with the watcher attached first.
async function open(html) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const adRequests = [];
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (!url.includes('adhost.test')) return route.fulfill({ contentType: 'text/html', body: html });
    adRequests.push(url);
    return route.fulfill({ contentType: 'text/html', body: '<body style="margin:0">ad</body>' });
  });
  const ads = await watchAds(page, { listPath });
  await page.goto('https://news.test/story', { waitUntil: 'load' });
  return { page, ads, adRequests, close: () => context.close() };
}

test('two ads inside the article give the density, an unfilled page is not served, and nothing is blocked or hidden', async () => {
  const { page, ads, adRequests, close } = await open(
    shell(`
      <div data-ad-unit="top" style="height:100px"></div>
      <article>
        <div class="house-ad" style="height:0"><div style="height:100px;position:absolute;left:-999px;width:10px">excepted by the list</div></div>
        ${para}
        <div class="ad-slot"><div style="height:250px">ad</div></div>
        ${para}${para}
        <iframe src="https://ads.adhost.test/frame.html" style="display:block;border:0;width:300px;height:250px"></iframe>
        ${para}
      </article>
      <div class="sponsored-box" style="height:20px"></div>`),
  );
  const facts = await ads.facts(article, viewport);
  assert.equal(facts.article_height_px, 2100);
  assert.equal(facts.ad_height_in_article_px, 500);
  assert.equal(facts.density, 500 / 2100);
  assert.equal(facts.declared_slots, 3);
  assert.equal(facts.filled_slots, 1);
  assert.equal(facts.served, false);
  assert.equal(facts.sticky_max_share, 0);
  assert.equal(facts.autoplay_sound, false);
  assert.equal(facts.docking_video, false);

  const boxes = await ads.boxes(article);
  assert.deepEqual(
    boxes.map((b) => [b.top, b.bottom]),
    [[0, 100], [500, 750], [1550, 1800]],
  );

  assert.equal(adRequests.length, 1);
  assert.equal(await page.locator('.ad-slot:visible, [data-ad-unit]:visible').count(), 2);
  assert.equal(await page.frameLocator('iframe').locator('body').innerText(), 'ad');
  await close();
});

test('a sticky ad covering 40% of the screen is measured and counted once', async () => {
  const { ads, close } = await open(
    shell(`
      <article>${para}${para}</article>
      <div id="sticky-ad" style="position:fixed;bottom:0;left:0;width:100%;height:320px"><div style="height:320px">ad</div></div>`),
  );
  const facts = await ads.facts(article, viewport);
  assert.equal(facts.sticky_max_share, 0.4);
  assert.equal(facts.ad_height_in_article_px, 320);
  assert.equal(facts.served, true);
  await close();
});

test('googletag slots that mostly come back empty give served false', async () => {
  const { ads, close } = await open(
    shell(`
      <article>${para}<div id="slot-a"></div><div id="slot-b"></div><div id="slot-c"></div></article>
      <script>
        window.googletag = { cmd: [] };
        // Stands in for the ad library: it loads late, runs the queue, then reports only slot-a filled.
        setTimeout(() => {
          const slots = ['slot-a', 'slot-b', 'slot-c'].map((id) => ({ getSlotElementId: () => id, getResponseInformation: () => null }));
          const listeners = [];
          googletag.pubads = () => ({ getSlots: () => slots, addEventListener: (type, fn) => listeners.push(fn) });
          const queued = googletag.cmd;
          googletag.cmd = { push: (fn) => fn() };
          queued.forEach((fn) => fn());
          setTimeout(() => slots.forEach((slot) => listeners.forEach((fn) => fn({ slot, isEmpty: slot.getSlotElementId() !== 'slot-a' }))), 50);
        }, 300);
      </script>`),
  );
  await new Promise((r) => setTimeout(r, 600));
  const facts = await ads.facts(article, viewport);
  assert.equal(facts.declared_slots, 3);
  assert.equal(facts.filled_slots, 1);
  assert.equal(facts.served, false);
  await close();
});

test('a playing unmuted video the reader did not start gives autoplay_sound', async () => {
  const { page, ads, close } = await open(
    shell(`
      ${stream}<article>${para}<video style="display:block;width:300px;height:200px"></video>${para}</article>
      <script>
        const video = document.querySelector('video');
        const sound = new AudioContext().createMediaStreamDestination().stream.getAudioTracks();
        video.srcObject = new MediaStream([...frames().getVideoTracks(), ...sound]);
        window.started = video.play().then(() => true, (e) => String(e));
      </script>`),
  );
  assert.equal(await page.evaluate(() => window.started), true);
  assert.equal((await ads.facts(article, viewport)).autoplay_sound, true);
  await page.evaluate(() => (document.querySelector('video').muted = true));
  // It stays true: the sound was heard, even though it is off now.
  assert.equal((await ads.facts(article, viewport)).autoplay_sound, true);
  await close();
});

test('a muted video is not autoplay sound, and a video that turns fixed after scrolling away is docking', async () => {
  const { page, ads, close } = await open(
    shell(`
      ${stream}<article>${para}<video muted style="display:block;width:300px;height:200px"></video>${para}${para}${para}</article>
      <script>
        const video = document.querySelector('video');
        video.srcObject = frames();
        video.play();
        addEventListener('scroll', () => {
          if (scrollY > 700) video.style.cssText += ';position:fixed;bottom:0;right:0';
        });
      </script>`),
  );
  const first = await ads.facts(article, viewport);
  assert.equal(first.autoplay_sound, false);
  assert.equal(first.docking_video, false);
  await page.evaluate(() => scrollTo(0, 900));
  await page.waitForFunction(() => getComputedStyle(document.querySelector('video')).position === 'fixed');
  assert.equal((await ads.facts(article, viewport)).docking_video, true);
  await close();
});

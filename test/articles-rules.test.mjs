import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright';
import { findArticles, looksLikeArticle } from '../src/articles.mjs';

const agent = { token: 'reading-check', suffix: 'compatible; reading-check/0' };

// Prose in a script that is not Latin, with no article markup around it.
const prose = `<h1>عنوان الخبر الرئيسي لهذا اليوم</h1>${'<p>اجتمع المجلس يوم الثلاثاء للتصويت على خطة الميناء بعد شهور من الجدل بين التجار والسكان. </p>'.repeat(20)}`;
const links = `<ul>${'<li><a href="/?p=1">A headline that links to a story somewhere else on this site</a></li>'.repeat(30)}</ul>`;
const wall = (extra = '') => `<html><head><title>Your privacy</title></head><body><h1>Your privacy settings</h1>
  <p>We and our partners use cookies.</p><button>Agree</button><button>Settings</button>${extra}</body></html>`;
const pages = {
  'https://a.test/?p=12': '<html><head><meta property="og:type" content="article"></head><body><p>Short.</p></body></html>',
  'https://a.test/?p=13': `<html><head><title>عنوان الخبر الرئيسي لهذا اليوم</title></head><body><main>${prose}</main></body></html>`,
  'https://a.test/?page=2': `<html><head><title>News</title></head><body>${links}</body></html>`,
  'https://a.test/': '<html><head><meta property="og:type" content="article"></head><body></body></html>',
  'https://consent.test/consent?siteKey=k&callbackUrl=https%3A%2F%2Fa.test%2Fnews%2F1': wall('<p>We and our partners store and read information on your device to show you content and advertising that fits you.</p>'.repeat(8)),
  'https://check.test/?id=1&back=https%3A%2F%2Fa.test%2Fnews%2F1': wall(`<div class="h-captcha"><iframe src="/captcha/frame"></iframe></div>${'<p>Your activity on this website made us think that you are a bot. To protect it we cannot process your request right now.</p>'.repeat(8)}`),
  'https://a.test/consent': wall(),
};

let browser;
let page;
before(async () => {
  browser = await chromium.launch();
  const context = await browser.newContext(devices['Pixel 7']);
  await context.route('**/*', (route) => {
    const html = pages[route.request().url()];
    return html === undefined ? route.fulfill({ status: 404, body: '' }) : route.fulfill({ contentType: 'text/html', body: html });
  });
  page = await context.newPage();
});
after(() => browser?.close());

const looks = async (url) => {
  await page.goto(url);
  return looksLikeArticle(page);
};

test('looksLikeArticle: an article addressed by a query on the root path', async () => {
  assert.equal(await looks('https://a.test/?p=12'), true);
  assert.equal(await looks('https://a.test/?p=13'), true);
  assert.equal(await looks('https://a.test/?page=2'), false);
  assert.equal(await looks('https://a.test/'), false);
});

test('looksLikeArticle: a page whose address carries the address it will send the reader on to is not the article', async () => {
  assert.equal(await looks('https://consent.test/consent?siteKey=k&callbackUrl=https%3A%2F%2Fa.test%2Fnews%2F1'), false);
  assert.equal(await looks('https://check.test/?id=1&back=https%3A%2F%2Fa.test%2Fnews%2F1'), false);
  assert.equal(await looks('https://a.test/consent'), false);
});

const feedOf = (items) => {
  const xml = `<rss version="2.0"><channel><title>T</title><link>https://a.test/</link>${items}</channel></rss>`;
  return async (url) => (new URL(url).pathname === '/feed' ? { status: 200, headers: {}, text: xml } : { status: 404, headers: {}, text: '' });
};
const item = (link, day) => `<item><link>${link}</link><pubDate>${String(day).padStart(2, '0')} Nov 2026 10:00:00 GMT</pubDate></item>`;
const urlsOf = async (items, max = 3) => (await findArticles({ site: { id: 'a', feed_url: 'https://a.test/feed' }, agent, fetchText: feedOf(items), max })).urls;

test('findArticles: character references in a feed link are decoded', async () => {
  assert.deepEqual(await urlsOf(item('https://a.test/?p=1&#038;utm_source=rss&amp;utm_medium=rss&#x26;c=3', 5)), ['https://a.test/?p=1&utm_source=rss&utm_medium=rss&c=3']);
});

test('findArticles: an item with no link element is passed over', async () => {
  assert.deepEqual(await urlsOf(`<item>only text</item><item><title>No link</title></item>${item('https://a.test/news/1', 5)}`), ['https://a.test/news/1']);
});

test('findArticles: a link that is not an article gives way to the next newest', async () => {
  const items = item('https://a.test/video/9/clip.html', 9) + item('https://a.test/', 8) + item('https://a.test/news/7', 7)
    + item('https://a.test/photos/6', 6) + item('https://a.test/news/5', 5) + item('https://a.test/news', 4)
    + item('https://a.test/news/3-video-of-the-match', 3);
  assert.deepEqual(await urlsOf(items), ['https://a.test/news/7', 'https://a.test/news/5', 'https://a.test/news/3-video-of-the-match']);
  // With nothing better in the feed they are still tried, newest first.
  assert.deepEqual(await urlsOf(items, 5), [
    'https://a.test/news/7', 'https://a.test/news/5', 'https://a.test/news/3-video-of-the-match',
    'https://a.test/video/9/clip.html', 'https://a.test/',
  ]);
});

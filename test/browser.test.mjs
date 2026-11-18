import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser, openSession, proxyFor } from '../src/browser.mjs';
import { looksLikeArticle } from '../src/articles.mjs';

const agent = { token: 'reading-check', suffix: 'compatible; reading-check/0; +https://example.test/about' };

test('proxyFor: the {country} pattern, the countries list, the fallback, none', () => {
  const proxy = 'http://user-{country}:p%40ss@proxy.test:8000';
  const proxyFallback = 'http://plain.test:9000';
  assert.equal(proxyFor({ id: 'a', country: 'in' }, {}), null);
  assert.deepEqual(proxyFor({ id: 'a', country: 'in' }, { proxy }), {
    server: 'http://proxy.test:8000', username: 'user-in', password: 'p@ss', country: 'in',
  });
  assert.equal(proxyFor({ id: 'a', country: 'in' }, { proxy, proxyCountries: ['in', 'us'] }).country, 'in');
  assert.equal(proxyFor({ id: 'a', country: 'in' }, { proxy, proxyCountries: 'us,in' }).username, 'user-in');
  assert.deepEqual(proxyFor({ id: 'a', country: 'fr' }, { proxy, proxyFallback, proxyCountries: ['in', 'us'] }), {
    server: 'http://plain.test:9000', username: undefined, password: undefined, country: null,
  });
  assert.equal(proxyFor({ id: 'a', country: 'fr' }, { proxy, proxyCountries: ['in'] }), null);
  assert.equal(proxyFor({ id: 'a' }, { proxy, proxyFallback }).server, 'http://plain.test:9000');
  assert.equal(proxyFor({ id: 'a' }, { proxy }), null);
  assert.deepEqual(proxyFor({ id: 'a' }, { proxy: 'http://plain.test:9000' }), {
    server: 'http://plain.test:9000', username: undefined, password: undefined, country: null,
  });
});

const body = `<h1>A headline for the story</h1>${'<p>Plain words of a story that go on for a while and then a little more. </p>'.repeat(40)}`;
const pages = {
  '/news/marked': `<html lang="en"><head><meta property="og:type" content="article"></head><body><p>Short.</p></body></html>`,
  '/news/typed': `<html><head><script type="application/ld+json">{"@graph":[{"@type":"WebSite"},{"@type":["NewsArticle"]}]}</script></head><body></body></html>`,
  '/news/plain': `<html><head><title>A headline for the story</title></head><body><main><article>${body}</article></main></body></html>`,
  '/section': '<html><head><title>News</title></head><body><ul><li><a href="/news/1">One</a></li><li><a href="/news/2">Two</a></li></ul></body></html>',
  '/': `<html><head><meta property="og:type" content="article"></head><body></body></html>`,
};

let browser;
let session;
before(async () => {
  browser = await openBrowser();
  session = await openSession(browser, { agent });
  await session.context.route('**/*', (route) => {
    const html = pages[new URL(route.request().url()).pathname];
    return html === undefined ? route.fulfill({ status: 404, body: '' }) : route.fulfill({ contentType: 'text/html', body: html });
  });
});
after(async () => {
  await session?.close();
  await browser?.close();
});

test('a session is a phone that names the tool in its user agent', async () => {
  await session.page.goto('https://a.test/news/marked');
  const seen = await session.page.evaluate(() => ({ ua: navigator.userAgent, width: screen.width, touch: navigator.maxTouchPoints > 0 }));
  assert.match(seen.ua, /Pixel 7/);
  assert.ok(seen.ua.endsWith(` (${agent.suffix})`));
  assert.equal(seen.width, 412);
  assert.equal(seen.touch, true);
});

test('looksLikeArticle: markup, og:type, a reader parse, and never a home or section page', async () => {
  const looks = async (path) => {
    await session.page.goto(`https://a.test${path}`);
    return looksLikeArticle(session.page);
  };
  assert.equal(await looks('/news/marked'), true);
  assert.equal(await looks('/news/typed'), true);
  assert.equal(await looks('/news/plain'), true);
  assert.equal(await looks('/section'), false);
  assert.equal(await looks('/'), false);
});

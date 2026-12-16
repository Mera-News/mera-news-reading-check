import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findArticles, rightsReserved, robotsAllows } from '../src/articles.mjs';

const agent = { token: 'reading-check', suffix: 'compatible; reading-check/0' };

test('robotsAllows: allow, disallow, the token beats *, longest match', () => {
  assert.equal(robotsAllows('', 'reading-check', 'https://a.test/x'), true);
  assert.equal(robotsAllows('User-agent: *\nDisallow:', 'reading-check', 'https://a.test/x'), true);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /', 'reading-check', 'https://a.test/x'), false);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /private', 'reading-check', 'https://a.test/news/1'), true);

  const both = 'User-agent: *\nDisallow: /\n\nUser-agent: Reading-Check # ours\nDisallow: /drafts/\n';
  assert.equal(robotsAllows(both, 'reading-check', 'https://a.test/news/1'), true);
  assert.equal(robotsAllows(both, 'reading-check', 'https://a.test/drafts/1'), false);
  assert.equal(robotsAllows(both, 'other-bot', 'https://a.test/news/1'), false);

  const longest = 'User-agent: otherbot\nUser-agent: *\nDisallow: /news/\nAllow: /news/open/\nDisallow: /*.pdf$';
  assert.equal(robotsAllows(longest, 'reading-check', 'https://a.test/news/1'), false);
  assert.equal(robotsAllows(longest, 'reading-check', 'https://a.test/news/open/1'), true);
  assert.equal(robotsAllows(longest, 'reading-check', 'https://a.test/files/a.pdf'), false);
  assert.equal(robotsAllows(longest, 'reading-check', 'https://a.test/files/a.pdf?x=1'), true);
  assert.equal(robotsAllows(longest, 'otherbot', 'https://a.test/news/1'), false);
});

test('rightsReserved: header, meta, tdmrep', () => {
  assert.equal(rightsReserved({ headers: {}, html: '<html></html>', tdmrep: null }), false);
  assert.equal(rightsReserved({ headers: { 'TDM-Reservation': '1' } }), true);
  assert.equal(rightsReserved({ headers: { 'tdm-reservation': '0' } }), false);
  assert.equal(rightsReserved({ html: '<meta content="1" name="tdm-reservation">' }), true);
  assert.equal(rightsReserved({ html: "<meta name='tdm-reservation' content='0'/>" }), false);
  const tdmrep = JSON.stringify([{ location: '/archive/*', 'tdm-reservation': 1 }, { location: '/', 'tdm-reservation': 0 }]);
  assert.equal(rightsReserved({ tdmrep }), true);
  assert.equal(rightsReserved({ tdmrep, url: 'https://a.test/archive/2020/x' }), true);
  assert.equal(rightsReserved({ tdmrep, url: 'https://a.test/news/x' }), false);
  assert.equal(rightsReserved({ tdmrep: 'not json' }), false);
});

// A site held in memory: path or full URL to a body, a status, or a full response.
function fake(pages) {
  const calls = [];
  const fetchText = async (url) => {
    calls.push(url);
    const hit = pages[url] ?? pages[new URL(url).pathname];
    if (hit === undefined) return { status: 404, headers: {}, text: '' };
    if (typeof hit === 'number') return { status: hit, headers: {}, text: '' };
    return typeof hit === 'string' ? { status: 200, headers: {}, text: hit } : hit;
  };
  return { fetchText, calls };
}

const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>T</title><link>https://www.a.test/</link>
  <item><title>Old</title><link>https://www.a.test/news/old</link><pubDate>Mon, 02 Nov 2026 10:00:00 GMT</pubDate></item>
  <item><title>New</title><link><![CDATA[https://www.a.test/news/new]]></link><pubDate>Wed, 04 Nov 2026 10:00:00 GMT</pubDate></item>
  <item><title>Elsewhere</title><link>https://partner.test/story</link><pubDate>Thu, 05 Nov 2026 10:00:00 GMT</pubDate></item>
  <item><title>Mid</title><link>https://www.a.test/news/mid</link><pubDate>Tue, 03 Nov 2026 10:00:00 GMT</pubDate></item>
  <item><title>Oldest</title><link>/news/oldest</link><pubDate>Sun, 01 Nov 2026 10:00:00 GMT</pubDate></item>
</channel></rss>`;

test('findArticles: RSS gives the newest links of the site the feed links to', async () => {
  const { fetchText, calls } = fake({ 'https://feeds.a.test/rss': rss });
  const found = await findArticles({ site: { id: 'a', feed_url: 'https://feeds.a.test/rss' }, agent, fetchText });
  assert.deepEqual(found, {
    status: 'ok',
    urls: ['https://www.a.test/news/new', 'https://www.a.test/news/mid'],
    rights_reserved: false,
  });
  assert.ok(calls.includes('https://feeds.a.test/robots.txt'));
  assert.ok(calls.includes('https://www.a.test/robots.txt'));
});

test('findArticles: the newest article, then the one that was newest a day before', async () => {
  const at = (h) => new Date(Date.UTC(2026, 10, 10, 12) - h * 3_600_000).toUTCString();
  const feed = (hours) => `<rss><channel>${hours.map((h) => `<item><link>https://a.test/${h}h</link><pubDate>${at(h)}</pubDate></item>`).join('')}</channel></rss>`;
  const pick = async (hours) => {
    const { fetchText } = fake({ '/feed': feed(hours) });
    return (await findArticles({ site: { id: 'a', feed_url: 'https://a.test/feed' }, agent, fetchText, now: Date.UTC(2026, 10, 10, 12) })).urls;
  };
  assert.deepEqual(await pick([2, 5, 30, 50]), ['https://a.test/2h', 'https://a.test/30h']);
  // The newest is itself more than a day old, or nothing is: the second newest is taken.
  assert.deepEqual(await pick([26, 40, 60]), ['https://a.test/26h', 'https://a.test/40h']);
  assert.deepEqual(await pick([1, 2, 3]), ['https://a.test/1h', 'https://a.test/2h']);
});

test('findArticles: Atom, max, and a reservation in the feed header', async () => {
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom">
    <entry><link rel="enclosure" href="https://a.test/a.mp3"/><link rel="alternate" href="https://a.test/1"/><updated>2026-11-01T00:00:00Z</updated></entry>
    <entry><link href="https://a.test/2"/><updated>2026-11-03T00:00:00Z</updated></entry>
    <entry><link href="https://a.test/3"/><published>2026-11-02T00:00:00Z</published></entry>
  </feed>`;
  const { fetchText } = fake({ '/feed': { status: 200, headers: { 'tdm-reservation': '1' }, text: atom } });
  const found = await findArticles({ site: { id: 'a', feed_url: 'https://a.test/feed' }, agent, fetchText, max: 2 });
  assert.deepEqual(found, { status: 'ok', urls: ['https://a.test/2', 'https://a.test/3'], rights_reserved: true });
});

test('findArticles: robots.txt disallow gives blocked, for a feed and for URLs given by hand', async () => {
  const pages = { '/robots.txt': 'User-agent: reading-check\nDisallow: /', '/feed': rss };
  assert.deepEqual(
    await findArticles({ site: { id: 'a', feed_url: 'https://www.a.test/feed' }, agent, fetchText: fake(pages).fetchText }),
    { status: 'blocked', reason: 'robots' },
  );
  const byHand = fake({ '/robots.txt': 'User-agent: *\nDisallow: /paid/' });
  assert.deepEqual(
    await findArticles({ site: { id: 'a', urls: ['https://a.test/paid/1'] }, agent, fetchText: byHand.fetchText }),
    { status: 'blocked', reason: 'robots' },
  );
  assert.deepEqual(
    await findArticles({ site: { id: 'a', urls: ['https://a.test/paid/1', 'https://a.test/free/1'] }, agent, fetchText: byHand.fetchText }),
    { status: 'ok', urls: ['https://a.test/free/1'], rights_reserved: false },
  );
});

test('findArticles: a refused feed is blocked, an empty or missing feed has no articles', async () => {
  const site = { id: 'a', feed_url: 'https://a.test/feed' };
  assert.deepEqual(await findArticles({ site, agent, fetchText: fake({ '/feed': 403 }).fetchText }), { status: 'blocked', reason: 'http_403' });
  // Some sites answer a phone visitor's feed request with 406 now and then; the feed itself is fine.
  assert.deepEqual(await findArticles({ site, agent, fetchText: fake({ '/feed': 406 }).fetchText }), { status: 'blocked', reason: 'http_406' });
  assert.deepEqual(await findArticles({ site, agent, fetchText: fake({ '/robots.txt': 503 }).fetchText }), { status: 'blocked', reason: 'http_503' });
  const empty = '<rss version="2.0"><channel><title>T</title></channel></rss>';
  assert.deepEqual(await findArticles({ site, agent, fetchText: fake({ '/feed': empty }).fetchText }), { status: 'no_articles', reason: 'empty_feed' });
  assert.deepEqual(await findArticles({ site, agent, fetchText: fake({ '/feed': '<html>not a feed</html>' }).fetchText }), { status: 'blocked', reason: 'feed_not_served' });
  assert.deepEqual(await findArticles({ site, agent, fetchText: fake({}).fetchText }), { status: 'no_articles', reason: 'feed_http_404' });
  assert.deepEqual(await findArticles({ site: { id: 'a' }, agent, fetchText: fake({}).fetchText }), { status: 'no_articles', reason: 'no_feed_or_urls' });
});

test('findArticles: tdmrep.json reserves rights for the articles it covers', async () => {
  const { fetchText } = fake({ '/.well-known/tdmrep.json': JSON.stringify([{ location: '/news/', 'tdm-reservation': 1 }]) });
  const found = await findArticles({ site: { id: 'a', urls: ['https://a.test/news/1'] }, agent, fetchText });
  assert.equal(found.rights_reserved, true);
});

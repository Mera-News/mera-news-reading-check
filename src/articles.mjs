import { readFileSync } from 'node:fs';
import { XMLParser } from 'fast-xml-parser';

const READABILITY = readFileSync(new URL('./Readability.js', import.meta.resolve('@mozilla/readability')), 'utf8');
const MIN_READER_CHARS = 600;

// htmlEntities: without it a numeric reference such as &#038; stays in a link and cuts its query short.
const parser = new XMLParser({ ignoreAttributes: false, htmlEntities: true });
const list = (x) => (x == null ? [] : [].concat(x));
const text = (x) => (x !== null && typeof x === 'object' ? x['#text'] : x);
const pathOf = (url) => { const u = new URL(url); return u.pathname + u.search; };

// A robots.txt path pattern: a prefix, with * for any run of characters and a closing $ for the end.
function matches(pattern, path) {
  const source = pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${source.replace(/\\\$$/, '$')}`).test(path);
}

export function robotsAllows(robotsTxt, token, url) {
  const groups = new Map();
  let agents = [];
  let naming = true;
  for (const line of String(robotsTxt ?? '').split(/\r?\n/)) {
    const m = line.replace(/#.*/, '').match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === 'user-agent') {
      if (!naming) agents = [];
      naming = true;
      const name = m[2].toLowerCase();
      agents.push(name);
      if (!groups.has(name)) groups.set(name, []);
    } else if (key === 'allow' || key === 'disallow') {
      naming = false;
      if (m[2]) for (const a of agents) groups.get(a).push({ allow: key === 'allow', pattern: m[2] });
    }
  }
  const rules = groups.get(token.toLowerCase()) ?? groups.get('*') ?? [];
  const path = pathOf(url);
  let best = null;
  for (const r of rules) {
    if (!matches(r.pattern, path)) continue;
    // The longest pattern wins, and Allow wins a tie.
    if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow)) best = r;
  }
  return best ? best.allow : true;
}

// `url` is optional: with it, a tdmrep.json entry counts only when its location covers that URL.
export function rightsReserved({ headers, html, tdmrep, url }) {
  const header = Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === 'tdm-reservation')?.[1];
  if (String(header ?? '').trim() === '1') return true;
  const meta = String(html ?? '').match(/<meta\b[^>]*\bname\s*=\s*["']?tdm-reservation["']?[^>]*>/i)?.[0];
  if (meta && /\bcontent\s*=\s*["']?1["']?[\s/>]/i.test(meta)) return true;
  let entries = tdmrep;
  if (typeof tdmrep === 'string') {
    try { entries = JSON.parse(tdmrep); } catch { entries = null; }
  }
  return list(entries).some((e) => Number(e?.['tdm-reservation']) === 1
    && (!url || typeof e.location !== 'string' || matches(e.location, pathOf(url))));
}

// A feed also lists pages that are not articles. Their addresses give two of them away: a path
// segment that names a media format, and a path that other links in the feed sit under (a section).
const MEDIA_SEGMENT = /^(videos?|gallery|galleries|photos?|audio|podcasts?)$/i;
const unlikely = (url, all) => url.pathname.split('/').some((part) => MEDIA_SEGMENT.test(part))
  || (!url.search && all.some((o) => o.url.pathname.startsWith(`${url.pathname.replace(/\/$/, '')}/`) && o.url.pathname.length > url.pathname.length));

const DAY_MS = 86_400_000;

// Only the site most items link to: a feed is often served from another host. The newest link
// comes first, then the one that was newest a day earlier, so the two pages are a day apart and
// rarely share a story. When no such link exists the second newest follows. The rest come newest
// first. Links that are unlikely to be articles go last, used only when nothing else is left.
function feedLinks(xml, base, now) {
  let doc;
  try { doc = parser.parse(xml); } catch { return []; }
  const items = [];
  for (const it of list(doc?.rss?.channel?.item ?? doc?.['rdf:RDF']?.item ?? doc?.feed?.entry)) {
    if (it === null || typeof it !== 'object') continue;
    const link = list(it.link).find((l) => typeof l !== 'object' || !l['@_rel'] || l['@_rel'] === 'alternate');
    const href = typeof link === 'object' ? link['@_href'] ?? link['#text'] : link;
    if (!href) continue;
    let url;
    try { url = new URL(String(href).trim(), base); } catch { continue; }
    if (!/^https?:$/.test(url.protocol)) continue;
    const time = Date.parse(text(it.pubDate ?? it['dc:date'] ?? it.published ?? it.updated)) || 0;
    items.push({ url, time, host: url.hostname.replace(/^www\./, '') });
  }
  items.sort((a, b) => b.time - a.time);
  const counts = {};
  for (const i of items) counts[i.host] = (counts[i.host] ?? 0) + 1;
  const site = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  const own = items.filter((i) => i.host === site);
  const last = own.filter((i) => unlikely(i.url, own));
  const likely = own.filter((i) => !last.includes(i));
  const dayOld = likely.find((i, n) => n > 0 && i.time > 0 && i.time <= now - DAY_MS);
  return [...new Set([...likely.slice(0, 1), ...(dayOld ? [dayOld] : []), ...likely, ...last].map((i) => i.url.href))];
}

const refused = (status) => status === 0 || [401, 403, 406, 429].includes(status) || status >= 500;
const ok = (status) => status >= 200 && status < 300;

export async function findArticles({ site, agent, fetchText, max = 2, now = Date.now() }) {
  const robots = new Map();
  const refusal = async (url) => {
    const { origin } = new URL(url);
    if (!robots.has(origin)) robots.set(origin, await fetchText(`${origin}/robots.txt`));
    const r = robots.get(origin);
    if (r.status >= 500) return { status: 'blocked', reason: `http_${r.status}` };
    // A missing robots.txt disallows nothing.
    return ok(r.status) && !robotsAllows(r.text, agent.token, url) ? { status: 'blocked', reason: 'robots' } : null;
  };

  let links = site.urls ?? [];
  let headers = {};
  if (!links.length) {
    if (!site.feed_url) return { status: 'no_articles', reason: 'no_feed_or_urls' };
    const no = await refusal(site.feed_url);
    if (no) return no;
    const feed = await fetchText(site.feed_url);
    if (refused(feed.status)) return { status: 'blocked', reason: `http_${feed.status}` };
    if (!ok(feed.status)) return { status: 'no_articles', reason: `feed_http_${feed.status}` };
    headers = feed.headers;
    links = feedLinks(feed.text, site.feed_url, now);
    // A 200 that is not a feed at all is the site answering this visitor with something else.
    if (!links.length && !/<(rss|feed|rdf:RDF)[\s>]/i.test(feed.text)) return { status: 'blocked', reason: 'feed_not_served' };
    if (!links.length) return { status: 'no_articles', reason: 'empty_feed' };
  }

  const urls = [];
  for (const url of links) {
    const no = await refusal(url);
    if (no && no.reason !== 'robots') return no;
    if (!no) urls.push(url);
    if (urls.length === max) break;
  }
  if (!urls.length) return { status: 'blocked', reason: 'robots' };

  const rep = await fetchText(`${new URL(urls[0]).origin}/.well-known/tdmrep.json`);
  const tdmrep = rep.status === 200 ? rep.text : null;
  return { status: 'ok', urls, rights_reserved: urls.some((url) => rightsReserved({ headers, tdmrep, url })) };
}

const IN_PAGE = `(() => {
  // The root path with no query is a home page. With a query it can be an article (/?p=123).
  if (location.pathname === '/' && !location.search) return false;
  const types = [];
  const read = (n) => {
    if (Array.isArray(n)) n.forEach(read);
    else if (n && typeof n === 'object') { types.push(...[].concat(n['@type'] ?? [])); read(n['@graph']); }
  };
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { read(JSON.parse(s.textContent)); } catch {}
  }
  if (types.some((t) => /Article$|^BlogPosting$/.test(String(t)))) return true;
  if (document.querySelector('[itemtype*="schema.org/"][itemtype$="Article"]')) return true;
  if (document.querySelector('meta[property="og:type"]')?.content?.trim().toLowerCase() === 'article') return true;
  // An address that carries another page's address is a stop on the way to that page (a consent
  // screen, a sign-in, a bot check). However much it says, it is not the article.
  if ([...new URLSearchParams(location.search).values()].some((v) => /^https?:/i.test(v))) return false;
  READABILITY
  try {
    const parsed = new Readability(document.cloneNode(true)).parse();
    if (!parsed || parsed.length < ${MIN_READER_CHARS}) return false;
    // A home or section page is mostly links; an article is mostly prose.
    const box = document.createElement('div');
    box.innerHTML = parsed.content;
    const linked = [...box.querySelectorAll('a')].reduce((n, a) => n + a.textContent.length, 0);
    return linked < 0.5 * box.textContent.length;
  } catch { return false; }
})()`.replace('READABILITY', () => READABILITY);

export async function looksLikeArticle(page) {
  return page.evaluate(IN_PAGE);
}

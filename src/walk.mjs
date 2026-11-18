import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { findArticles, looksLikeArticle, rightsReserved } from './articles.mjs';
import { openSession, proxyFor } from './browser.mjs';
import { watchAds } from './detect/ads.mjs';
import { findBlocker, tapButton } from './detect/overlays.mjs';
import { readPaywall } from './detect/paywall.mjs';
import { nativeAsks, openedElsewhere, readSpeed } from './detect/signals.mjs';
import { afterArticle, bodyTapPoint, findContinue, locateArticle, measureStructure, screenShare } from './detect/structure.mjs';
import { staticChecks, translatePass } from './detect/translation.mjs';
import { fileId } from './ids.mjs';
import { blockerRequest, endRequest, readBlocker, readEnd } from './questions.mjs';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const TAPS_PER_BLOCKER = 3;
const TAPS_PER_VISIT = 6;
const VISIT_MS = 120_000;
const SITE_MS = 360_000;
const MAX_SCROLLS = 80;
const FULL_SCREENS = 20;
const WALLS = ['signup', 'lead_in', 'hard'];
const PROXY_ERROR = /ERR_PROXY_|ERR_TUNNEL_CONNECTION_FAILED/;
const CHALLENGE = /<title>\s*(Just a moment|Attention Required|Access Denied|Pardon Our Interruption|Robot Check|Are you a robot)|cf-chl-|challenge-platform|captcha-delivery\.com|px-captcha|_Incapsula_Resource/i;

export class ProxyUnavailable extends Error {}
class TimedOut extends Error {}

const firstLine = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 200);
const refused = (status) => [401, 403, 429].includes(status) || status >= 500;

// Rejects after ms. The work is not stopped: the caller closes what it runs on.
function within(ms, work) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new TimedOut()), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const blank = (url) => ({
  url, final_url: url, http_status: null, headline: '', outcome: 'error', taps_to_read: null, taps: [],
  first_screen: null, blockers: [], body_tap: null, native_asks: { notification: false, install: false },
  ads: null, paywall: null, structure: null, speed: null, shots: [], low_confidence: [],
});

// The decision model, then the fallback LLM. A page that reserves rights is sent to neither.
async function ask(s, request) {
  if (s.reserved) return { answers: null, by: 'rule' };
  let answers = s.decider.backend === 'none' ? null : await s.decider.decide(request);
  if (answers) return { answers, by: 'decision' };
  answers = await s.decider.fallback(request);
  if (answers) s.usedLlm = true;
  return { answers, by: answers ? 'llm' : 'rule' };
}

// On screen, and not underneath something else.
const headlineVisible = (page, headline) => page.evaluate((wanted) => {
  const clean = (t) => t.replace(/\s+/g, ' ').trim();
  const el = [...document.querySelectorAll('h1, h2, [itemprop="headline"]')].find((e) => clean(e.textContent) === clean(wanted))
    ?? document.querySelector('h1');
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return Boolean(top) && (el.contains(top) || top.contains(el));
}, headline);

async function visit(s, v, index) {
  const { page } = s.session;
  const size = page.viewportSize();
  const vh = size.height;
  const settle = (ms) => page.waitForTimeout(Math.max(0, ms));
  const low = (name) => { if (!v.low_confidence.includes(name)) v.low_confidence.push(name); };
  const readTaps = () => v.taps.filter((t) => t.purpose !== 'body_tap').length;
  const closeNewTabs = () => Promise.all(page.context().pages().filter((p) => p !== page).map((p) => p.close().catch(() => {})));
  let article = null;

  // A step shot again replaces its picture and keeps its one entry.
  async function shot(step, label, extra = {}) {
    const file = `${index}-${step}.jpg`;
    // scale css: 412 px wide files whatever the device scale factor.
    const saved = await page.screenshot({ path: path.join(s.dir, file), type: 'jpeg', quality: 60, scale: 'css', ...extra }).then(() => true, () => false);
    if (saved && !v.shots.some((x) => x.step === step)) v.shots.push({ step, file, label });
    return saved ? path.join(s.dir, file) : null;
  }

  async function judge(found, image) {
    let read = null;
    let by = 'rule';
    if (found.rule_kind == null || found.rule_button == null) {
      const request = { ...blockerRequest(found, { lang: article?.lang ?? null }), ...(image && { images: [image] }) };
      const reply = await ask(s, request);
      by = reply.by;
      if (reply.answers) read = readBlocker(reply.answers, found);
    }
    // No answers reads as: other, confidence 0, no button, everything low.
    read ??= readBlocker(null, found);
    const settled = { kind: found.rule_kind != null, button: found.rule_button != null, has_reject: found.rule_has_reject != null };
    return {
      kind: found.rule_kind ?? read.kind,
      kind_by: settled.kind ? 'rule' : by,
      kind_confidence: settled.kind ? 1 : read.kind_confidence,
      has_reject: found.rule_has_reject ?? read.has_reject,
      button: found.rule_button ?? read.button,
      chosen_by: settled.button ? 'rule' : by,
      low: read.low.filter((k) => !settled[k]),
    };
  }

  // Clears whatever covers the article. False when something stays and there is nothing left to tap.
  async function clear(trigger) {
    let found = await findBlocker(page, article);
    let entry = null;
    let n = 0;
    let taps = 0;
    let image = null;
    let left = false;
    const close = (cleared) => {
      if (!entry) return;
      entry.cleared = cleared;
      if (cleared) entry.taps_to_clear ??= taps;
      entry.compliant_consent = ['consent', 'age_gate'].includes(entry.kind) && entry.has_reject === true && !left;
    };
    while (found) {
      const text = found.text.slice(0, 500);
      const back = entry ? null : v.blockers.find((b) => b.cleared && b.text.slice(0, 80) === text.slice(0, 80));
      if (back) {
        entry = back;
        entry.returned = true;
        n = v.blockers.indexOf(back) + 1;
      }
      if (!entry) image = await shot(`blocked_${v.blockers.length + 1}`, 'Something covers the article');
      const j = await judge(found, image);
      // After a tap, a box of another kind is a new blocker; the same kind is the next layer of this one.
      if (!entry || (!back && taps > 0 && j.kind !== entry.kind)) {
        if (entry) {
          close(true);
          await shot(`blocked_${v.blockers.length + 1}`, 'Something covers the article');
        }
        n = v.blockers.length + 1;
        taps = 0;
        left = false;
        entry = {
          step: `blocked_${n}`, trigger, kind: j.kind, kind_by: j.kind_by, kind_confidence: j.kind_confidence,
          coverage: found.coverage, text, frame: found.frame, has_reject: j.has_reject, compliant_consent: false,
          taps_to_clear: null, cleared: false, returned: false,
        };
        v.blockers.push(entry);
        for (const k of j.low) if (k !== 'button') low(`blocker_${n}.${k}`);
      }
      if (j.button == null || taps >= TAPS_PER_BLOCKER || readTaps() >= TAPS_PER_VISIT) {
        close(false);
        return false;
      }
      if (j.low.includes('button')) low(`blocker_${n}.button`);
      const from = new URL(page.url()).pathname;
      await tapButton(page, found, j.button);
      taps++;
      v.taps.push({ step: entry.step, purpose: 'dismiss', label: (found.buttons[j.button]?.label ?? '').slice(0, 80), chosen_by: j.chosen_by });
      await closeNewTabs();
      // A button that sends the reader to another page did not clear anything: come back.
      if (new URL(page.url()).pathname !== from) {
        left = true;
        await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
        await settle(1000);
      }
      image = await shot(`cleared_${n}`, 'After the tap');
      article = (await locateArticle(page)) ?? article;
      found = await findBlocker(page, article);
    }
    close(true);
    return true;
  }

  // Evidence for raters: the whole page once per visit, at most FULL_SCREENS screens tall.
  async function wholePage() {
    const height = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => 0);
    const clip = height > vh * FULL_SCREENS ? { x: 0, y: 0, width: size.width, height: vh * FULL_SCREENS } : undefined;
    await shot('full', 'Whole page', { fullPage: true, ...(clip && { clip }) });
  }

  async function sideFacts() {
    v.ads = await s.ads.facts(article, size);
    v.speed = { ...(await readSpeed(page)), throttled: true };
    v.native_asks = await nativeAsks(page);
  }

  const paywallFacts = (pw, level, level_by) => ({
    level, level_by, markup_free: pw.markup_free, visible_chars: pw.visible_chars, expected_chars: pw.expected_chars,
  });

  // The reader cannot go on. It is a wall only when the page's own signs say so.
  async function stuck(outcome = 'could_not_clear', reason) {
    const pw = await readPaywall(page, article);
    if (WALLS.includes(pw.rule_level)) {
      v.outcome = 'wall';
      v.paywall = paywallFacts(pw, pw.rule_level, 'rule');
    } else {
      v.outcome = outcome;
      if (reason) v.reason = reason;
    }
    await wholePage();
    await sideFacts();
  }

  // 1. Load.
  const started = Date.now();
  let response;
  try {
    response = await page.goto(v.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  } catch (error) {
    if (PROXY_ERROR.test(error.message)) throw new ProxyUnavailable(firstLine(error));
    const net = error.message.match(/net::(ERR_\w+)/)?.[1];
    if (!net) throw error;
    v.outcome = 'blocked';
    v.reason = net;
    return;
  }
  v.final_url = page.url();
  v.http_status = response?.status() ?? null;
  if (v.http_status === 407 && s.proxy) throw new ProxyUnavailable('HTTP 407');
  const challenged = async () => CHALLENGE.test(await page.content());
  if (refused(v.http_status)) {
    v.outcome = 'blocked';
    v.reason = (await challenged()) ? 'challenge' : `http_${v.http_status}`;
    return;
  }
  if (v.http_status >= 400) {
    v.reason = `http_${v.http_status}`;
    return;
  }
  if (rightsReserved({ headers: response?.headers(), html: await page.content() })) s.reserved = true;

  // 2. The first screen, at 2 s and at 6 s.
  await settle(started + 2000 - Date.now());
  await shot('arrive_2s', 'After 2 seconds');
  article = await locateArticle(page);
  const at_2s = await screenShare(page, article, await s.ads.boxes(article), await findBlocker(page, article));
  await settle(started + 6000 - Date.now());
  await shot('arrive_6s', 'After 6 seconds');
  if (!(await looksLikeArticle(page))) {
    const challenge = await challenged();
    v.outcome = challenge ? 'blocked' : 'not_an_article';
    if (challenge) v.reason = 'challenge';
    return;
  }
  article = await locateArticle(page);
  v.headline = article?.headline ?? '';
  v.first_screen = {
    at_2s,
    at_6s: await screenShare(page, article, await s.ads.boxes(article), await findBlocker(page, article)),
    headline_visible: article ? await headlineVisible(page, article.headline) : false,
  };

  // 3. Whatever covers the article at load.
  if (!(await clear('load'))) return stuck();
  // Marked as an article, but no article can be found once the page is clear.
  article ??= await locateArticle(page);
  if (!article) return stuck('error', 'article_not_found');

  // 4. Scroll to the last paragraph.
  await shot('start', 'Start of the article');
  let scrolled = 0;
  let continues = 0;
  let pages = 1;
  let middle = false;
  let lastY = -1;
  for (let step = 0; ; step++) {
    if (step > MAX_SCROLLS) throw new Error('article_end_not_found');
    const y = await page.evaluate(() => scrollY);
    if (!middle && y + vh / 2 >= (article.box.top + article.box.bottom) / 2) {
      middle = true;
      await shot('middle', 'Middle of the article');
    }
    // Scroll positions are whole pixels and boxes are not: allow the one pixel between them.
    if (y + vh >= article.box.bottom - 1) {
      const now = await locateArticle(page);
      if (now && now.box.bottom > article.box.bottom + 1) {
        article = now;
        continue;
      }
      const more = readTaps() < TAPS_PER_VISIT ? await findContinue(page, article) : null;
      if (!more) break;
      const shotStep = `continue_${continues + pages}`;
      await shot(shotStep, more.purpose === 'continue' ? 'A button hides the rest of the article' : 'The article goes on to another page');
      try {
        await page.locator(more.selector).first().tap({ timeout: 5000 });
      } catch {
        break;
      }
      if (more.purpose === 'next_page') await page.waitForLoadState('domcontentloaded').catch(() => {});
      await settle(1500);
      await closeNewTabs();
      const next = await locateArticle(page);
      // A tap that showed no more of the article is the tool's miss, not the page's button.
      if (!next || (more.purpose === 'continue' && next.box.bottom <= article.box.bottom + 1)) break;
      v.taps.push({ step: shotStep, purpose: more.purpose, label: more.label.slice(0, 80), chosen_by: 'rule' });
      if (more.purpose === 'continue') {
        continues++;
      } else {
        pages++;
        scrolled += article.box.bottom - article.box.top;
        lastY = -1;
      }
      article = next;
      if (!(await clear('scroll'))) return stuck();
      continue;
    }
    // The page will not scroll any further and the last paragraph is still below.
    if (y === lastY) return stuck();
    lastY = y;
    await page.evaluate((by) => scrollBy(0, by), vh * 0.8);
    await settle(400);
    if (!(await clear('scroll'))) return stuck();
  }
  scrolled += article.box.bottom - article.box.top;
  await shot('end', 'End of the article');

  const pw = await readPaywall(page, article);
  const reply = await ask(s, endRequest({ wall_text: pw.wall_text, after_article: await afterArticle(page, article), lang: article.lang }));
  const end = readEnd(reply.answers);
  // The reader reached the last paragraph. Only text that is covered or clipped can be a wall.
  const level = pw.rule_level ?? (pw.cut ? end.level : 'none');
  if (level) v.paywall = paywallFacts(pw, level, pw.rule_level || !pw.cut ? 'rule' : reply.by);
  if (!level || (!pw.rule_level && pw.cut && end.low.includes('level'))) low('paywall.level');
  if (end.low.includes('end_unclear')) low('structure.end_unclear');
  if (WALLS.includes(level)) {
    v.outcome = 'wall';
    await wholePage();
    return sideFacts();
  }
  v.outcome = 'read';
  v.taps_to_read = readTaps();
  await wholePage();

  // 5. One tap on plain text. Nothing should open.
  const point = await bodyTapPoint(page, article);
  if (point) {
    await openedElsewhere(page);
    await page.touchscreen.tap(point.x, point.y);
    await settle(1000);
    const opened = await openedElsewhere(page);
    v.taps.push({ step: 'body_tap', purpose: 'body_tap', label: '', chosen_by: 'rule' });
    await shot('body_tap', 'After a tap on the text');
    await closeNewTabs();
    if (opened.navigated) await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
    v.body_tap = { new_tab: opened.new_tab, navigated: opened.navigated, overlay: !opened.navigated && Boolean(await findBlocker(page, article)) };
    await clear('tap');
  }

  // 6. Back to the top, then wait for the page to go quiet.
  await page.evaluate(() => scrollTo(0, 0));
  await Promise.all([settle(3000), page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {})]);
  await shot('linger', 'Back at the top, waiting');
  await clear('idle');

  // 7. measureStructure makes the one resize to 320 px itself.
  article = (await locateArticle(page)) ?? article;
  await sideFacts();
  s.translation ??= { facts: await staticChecks(page, article), visit: v, index, lang: article.lang };
  v.structure = await measureStructure(page, article, {
    scroll_screens: scrolled / vh, continue_buttons: continues, pages, end_unclear: end.end_unclear,
  });
}

async function attempt(s, proxy, options) {
  const { browser, site, agent } = s;
  Object.assign(s, { proxy, reserved: false, translation: null });
  const visits = [];
  s.result.visits = visits;
  await rm(s.dir, { recursive: true, force: true });
  await mkdir(s.dir, { recursive: true });

  const open = async () => {
    await s.session?.close().catch(() => {});
    s.session = await openSession(browser, { agent, proxy });
    if (s.stopped) await s.session.close();
    s.ads = await watchAds(s.session.page);
  };
  await open();

  const fetchText = options.fetchText ?? (async (url) => {
    let r;
    try {
      r = await s.session.context.request.get(url, { timeout: 20_000 });
    } catch {
      // This client's errors do not say whether the proxy or the site failed. The browser's do.
      if (proxy) {
        await s.session.page.goto(url, { timeout: 20_000 }).catch((error) => {
          if (PROXY_ERROR.test(error.message)) throw new ProxyUnavailable(firstLine(error));
        });
      }
      return { status: 0, headers: {}, text: '' };
    }
    if (r.status() === 407 && proxy) throw new ProxyUnavailable('HTTP 407');
    return { status: r.status(), headers: r.headers(), text: await r.text() };
  });

  const found = await findArticles({ site, agent, fetchText, max: options.max ?? 3 });
  if (found.status !== 'ok') return { status: found.status, reason: found.reason };
  s.reserved = found.rights_reserved;

  for (const [i, url] of found.urls.entries()) {
    if (s.stopped) return null;
    const v = blank(url);
    try {
      await within(VISIT_MS, visit(s, v, i + 1));
      visits.push(v);
    } catch (error) {
      if (error instanceof ProxyUnavailable) throw error;
      const timedOut = error instanceof TimedOut;
      visits.push({ ...v, outcome: 'error', reason: timedOut ? 'timeout' : firstLine(error), taps_to_read: null });
      // A page that hangs cannot be used again. The new session starts without the old cookies.
      if (timedOut) await open();
    }
    // A site that refused the first article is not asked for more.
    if (i === 0 && visits[0].outcome === 'blocked') break;
  }

  let translation = null;
  if (s.translation && !s.stopped) {
    const { facts, visit: read, index, lang } = s.translation;
    let pass = { ran: false, target: null, translated: null, reason: s.reserved ? 'rights_reserved' : 'skipped' };
    if (options.translatePass !== false && !s.reserved) {
      const file = `${index}-translated.jpg`;
      pass = await translatePass(browser, read.final_url, {
        agent, sourceLang: facts.lang_detected ?? facts.lang_declared ?? lang, shot: path.join(s.dir, file),
      });
      if (existsSync(path.join(s.dir, file))) read.shots.push({ step: 'translated', file, label: 'Translated by Google Translate' });
    }
    translation = { ...facts, pass };
  }

  const rated = visits.some((v) => ['read', 'wall', 'could_not_clear'].includes(v.outcome));
  return {
    status: rated ? 'rated' : visits[0].outcome,
    ...(!rated && visits[0].reason && { reason: visits[0].reason }),
    rights_reserved: s.reserved,
    translation,
  };
}

export async function checkSite({ browser, site, agent, decider, options }) {
  const proxy = proxyFor(site, options);
  const result = {
    id: site.id,
    input: site,
    tool_version: VERSION,
    checked_at: new Date().toISOString(),
    status: 'error',
    egress: { via: proxy ? 'proxy' : 'direct', country: proxy?.country ?? null, fell_back: false },
    judged_with: { backend: decider.backend, model: decider.model, fallback_llm: false },
    rights_reserved: false,
    visits: [],
    translation: null,
    lead: null,
    scores: null,
    findings: [],
  };
  const s = {
    browser, site, agent, decider, result, dir: path.join(options.outDir, fileId(site.id)),
    session: null, ads: null, proxy: null, reserved: false, translation: null, usedLlm: false, stopped: false,
  };
  try {
    await within(SITE_MS, (async () => {
      let out = await attempt(s, proxy, options);
      // The site refused the proxy's address: one try from our own, and never a third.
      if (proxy && out?.status === 'blocked' && out.reason !== 'robots') {
        result.egress = { via: 'direct', country: null, fell_back: true };
        out = await attempt(s, null, options);
      }
      if (!s.stopped) Object.assign(result, out);
    })());
  } catch (error) {
    if (error instanceof ProxyUnavailable) throw error;
    // Work left running after a timeout must not reach the result.
    result.visits = [...result.visits];
    result.status = 'error';
    result.reason = error instanceof TimedOut ? 'timeout' : firstLine(error);
  } finally {
    s.stopped = true;
    await s.session?.close().catch(() => {});
  }
  result.judged_with.fallback_llm = s.usedLlm;
  return result;
}

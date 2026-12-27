import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { findArticles, looksLikeArticle, rightsReserved } from './articles.mjs';
import { openSession, proxyFor } from './browser.mjs';
import { watchAds } from './detect/ads.mjs';
import { findBlocker, findLayers, recordLook, tapButton } from './detect/overlays.mjs';
import { readPaywall } from './detect/paywall.mjs';
import { nativeAsks, openedElsewhere, readSpeed } from './detect/signals.mjs';
import { afterArticle, bodyTapPoint, findContinue, locateArticle, measureStructure, screenShare } from './detect/structure.mjs';
import { staticChecks } from './detect/translation.mjs';
import { answer, KeyRefused } from './decide.mjs';
import { fileId } from './ids.mjs';
import { blockerRequest, endRequest, readBlocker, readEnd } from './questions.mjs';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const TAPS_PER_BLOCKER = 3;
const TAPS_PER_VISIT = 6;
const VISIT_MS = 240_000;
const LOAD_MS = 45_000;
const SPARE_LINKS = 2;
const ENDLESS_AFTER = 3;
const GONE = /^http_4(04|10)$/;
// Two articles, each read at most twice: once slowed, once at full speed.
const SITE_MS = 1_080_000;
const MAX_SCROLLS = 80;
const FULL_SCREENS = 20;
const WALL_BELOW_CHARS = 1500;
const WALLS = ['signup', 'lead_in', 'hard'];
// How sure the reading of a box as one that sells must be before the box is put to the model as a wall:
// a notice that offers ads or a subscription is read as one at about half this.
const WALL_BOX_SURE = 0.8;
// How long a reader sits through an ad a box makes them watch, how often the tool looks, and how
// long an ad that shows no count is left alone before its close mark is tried (half the wait at most).
const AD_WAIT_MS = 60_000;
const AD_POLL_MS = 2000;
const AD_QUIET_MS = 30_000;
const PROXY_ERROR = /ERR_PROXY_|ERR_TUNNEL_CONNECTION_FAILED/;
const CHALLENGE = /<title>\s*(Just a moment|Attention Required|Access Denied|Pardon Our Interruption|Robot Check|Are you a robot|Client Challenge)|cf-chl-|challenge-platform|captcha-delivery\.com|px-captcha|_Incapsula_Resource|perfdrive\.com|Radware Block Page|think that you are a bot|confirm you are human|awswaf|Enter the characters seen in the image/i;
// A captcha frame or widget on the page. The tool never solves one.
const CAPTCHA = '.h-captcha, .g-recaptcha, .cf-turnstile, iframe[src*="hcaptcha"], iframe[src*="recaptcha"], iframe[src*="turnstile"], #captcha-container';

// The page went to another document while the walk was reading it.
const MOVED = /navigating and changing the content|interrupted by another navigation|Execution context was destroyed|Cannot find context with specified id|navigated or was closed|[Ff]rame (was|got) detached/;

export class ProxyUnavailable extends Error {}
class TimedOut extends Error {}
// A model is set and did not answer. What the rules alone make of a page is not what is scored then.
class NoAnswer extends Error {}

const firstLine = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 200);
const refused = (status) => [401, 403, 429, 451].includes(status) || status >= 500;

// Rejects after ms. The work is not stopped: the caller closes what it runs on.
function within(ms, work) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new TimedOut()), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const blank = (url) => ({
  url, final_url: url, opened_url: url, http_status: null, headline: '', outcome: 'error', taps_to_read: null, taps: [],
  first_screen: null, blockers: [], looks: [], layers: [], body_tap: null, native_asks: { notification: false, install: false },
  ads: null, paywall: null, structure: null, speed: null, shots: [], low_confidence: [],
});

// Keeps one request and what came back in the record folder, with the pictures it was sent
// copied beside it, so the same request can be put to another model later.
async function record(s, request, reply, at) {
  const base = `${fileId(s.site.id)}-${at.visit}-${String(++s.asked).padStart(2, '0')}-${at.step}`;
  await mkdir(s.recordDir, { recursive: true });
  const images = [];
  for (const file of request.images ?? []) {
    const name = `${base}-${path.basename(file)}`;
    await copyFile(file, path.join(s.recordDir, name));
    images.push(name);
  }
  const kept = { site: s.site.id, visit: at.visit, step: at.step, questions: request.questions, state: request.state, answers: reply.answers, by: reply.by, by_key: reply.by_key, models: reply.models, images };
  await writeFile(path.join(s.recordDir, `${base}.json`), JSON.stringify(kept, null, 2));
}

// Takes what was kept of this site out of the record folder: a try at it is starting over, or it
// turned out to reserve its rights after a box on the way to the article had been put to a model.
async function forget(s) {
  if (!s.recordDir || !existsSync(s.recordDir)) return;
  for (const file of await readdir(s.recordDir)) if (file.startsWith(`${fileId(s.site.id)}-`)) await rm(path.join(s.recordDir, file), { force: true });
}

// The site reserves its rights: no model is asked from here on, and nothing asked so far is kept.
async function reserve(s) {
  s.reserved = true;
  await forget(s).catch((error) => console.error(`DECISIONS_RECORD: ${firstLine(error)}`));
}

// Each question goes to the endpoint set for its key, then to the other one. A page that reserves
// rights is sent to neither, and nothing of it is recorded. `at`: the visit's number and the
// step the question belongs to. `by_key` says who answered each key, and `by` who answered a
// key that got no answer of its own: the decision model when it answered any, else the chat model.
// With a model set, a question left without an answer ends the visit as an error.
async function ask(s, request, at) {
  if (s.reserved) return { answers: null, by: 'rule', by_key: {} };
  const { answers, by: by_key, models } = await answer(s.decider, { ...request, until: s.until });
  const who = Object.values(by_key);
  if (who.includes('llm')) s.usedLlm = true;
  const asked = s.result.judged_with.by_key;
  // A model that was given no name is known by the endpoint it answered on.
  for (const key of Object.keys(request.questions)) asked[key] = key in by_key ? models[key] ?? by_key[key] : null;
  const reply = { answers, by: who.includes('decision') ? 'decision' : who.includes('llm') ? 'llm' : 'rule', by_key, models };
  if (s.recordDir) await record(s, request, reply, at).catch((error) => console.error(`DECISIONS_RECORD: ${firstLine(error)}`));
  if (s.decider.configured && Object.keys(request.questions).some((key) => !(key in by_key))) throw new NoAnswer('model_no_answer');
  return reply;
}

// On screen, and not underneath something else.
const headlineVisible = (page, headline) => page.evaluate((wanted) => {
  const clean = (t) => (t ?? '').replace(/\s+/g, ' ').trim();
  const el = [...document.querySelectorAll('h1, h2, [itemprop="headline"]')].find((e) => clean(e.textContent) === clean(wanted))
    ?? document.querySelector('h1');
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return Boolean(top) && (el.contains(top) || top.contains(el));
}, headline);

// Whether any of the article is on screen with nothing on top of it. False when what lies over
// the page hides it. Null when the article is not in view at all, cannot be found, or its box
// holds mostly other blocks of the page's own flow: the box is then wrong, and nothing covers it.
const articleExposed = (page, selector) => page.evaluate((sel) => {
  const art = sel ? document.querySelector(sel) : null;
  if (!art) return null;
  const r = art.getBoundingClientRect();
  const box = { top: Math.max(0, r.top), bottom: Math.min(innerHeight, r.bottom), left: Math.max(0, r.left), right: Math.min(innerWidth, r.right) };
  if (box.bottom - box.top < 1 || box.right - box.left < 1) return null;
  // Taken out of the page's flow, or shown by something the page does not let in (a closed shadow tree).
  const lifted = (el, x, y) => {
    const at = el.getBoundingClientRect();
    if (x < at.left || x > at.right || y < at.top || y > at.bottom) return true;
    for (let n = el; n && n !== document.body; n = n.parentElement) if (/fixed|sticky|absolute/.test(getComputedStyle(n).position)) return true;
    return false;
  };
  // An element with nothing in it and nothing drawn hides nothing from the reader. The same
  // test as the one that finds what covers the page (inpage/overlays.js).
  const unseen = (el) => {
    const s = getComputedStyle(el);
    return !el.childNodes.length && !el.shadowRoot && !window.__readingCheck?.hosts?.has(el) && !/^(IMG|IFRAME|VIDEO|CANVAS|SVG|INPUT|OBJECT|EMBED)$/i.test(el.tagName) && s.backgroundImage === 'none'
      && (s.backgroundColor === 'transparent' || Number(s.backgroundColor.match(/^rgba\(.*,\s*([\d.]+)\)$/)?.[1] ?? 1) < 0.05)
      && s.backdropFilter === 'none' && parseFloat(s.borderTopWidth) === 0 && ['::before', '::after'].every((p) => getComputedStyle(el, p).content === 'none');
  };
  let covered = 0;
  let other = 0;
  for (let row = 0; row < 12; row++) {
    for (let col = 0; col < 4; col++) {
      const x = box.left + ((col + 0.5) * (box.right - box.left)) / 4;
      const y = box.top + ((row + 0.5) * (box.bottom - box.top)) / 12;
      const top = document.elementsFromPoint(x, y).find((el) => !unseen(el));
      if (top && art.contains(top)) return true;
      if (top && lifted(top, x, y)) covered++;
      else other++;
    }
  }
  return covered > other ? false : null;
}, selector).catch(() => null);

// The article's box as far as a reader can get down it: a box around the article that hides its
// overflow cuts it short. `inner`: the article scrolls inside a box of its own, not with the page.
const reach = (page, article) => (article ? page.evaluate((article) => {
  let { bottom } = article.box;
  let inner = false;
  for (let el = document.querySelector(article.selector)?.parentElement; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    const style = getComputedStyle(el);
    // An element that draws no box of its own cuts nothing, whatever overflow it names.
    if (style.display === 'contents') continue;
    const flow = style.overflowY;
    if (/hidden|clip/.test(flow)) bottom = Math.min(bottom, el.getBoundingClientRect().bottom + scrollY);
    if (/auto|scroll|overlay/.test(flow) && el.scrollHeight > el.clientHeight + 1) inner = true;
  }
  return { ...article, box: { ...article.box, bottom }, inner };
}, article).catch(() => article) : null);

// The article of a page the ruler finds too short to measure (a story of a sentence or two, or
// one told in pictures): the box the page itself marks as the article, next to its headline.
// `wide`: a page with no such box has its headline's nearest holder of a screen of content that is not the body.
const markedArticle = (page, wide = false) => page.evaluate((wide) => {
  const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
  const h1 = [...document.querySelectorAll('h1')].find(text);
  if (!h1) return null;
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const after = (el) => Boolean(h1.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  const art = [...document.querySelectorAll('[itemprop="articleBody"]')].find((el) => shown(el) && (el.contains(h1) || after(el)))
    ?? [...document.querySelectorAll('article')].find((el) => shown(el) && el.contains(h1))
    ?? [...document.querySelectorAll('main, [role="main"]')].find((el) => shown(el) && el.contains(h1))
    ?? (wide ? (() => { let el = h1.parentElement; while (el !== document.body && el.getBoundingClientRect().height < innerHeight) el = el.parentElement; return el === document.body ? null : el; })() : null);
  if (!art) return null;
  const parts = [];
  for (let el = art; el !== document.documentElement; el = el.parentElement) {
    let n = 1;
    for (let p = el.previousElementSibling; p; p = p.previousElementSibling) if (p.localName === el.localName) n++;
    parts.unshift(`${el.localName}:nth-of-type(${n})`);
  }
  const r = art.getBoundingClientRect();
  const ps = [...art.querySelectorAll('p')].filter(text);
  return {
    selector: ['html', ...parts].join(' > '),
    box: { top: r.top + scrollY, bottom: r.bottom + scrollY, left: r.left + scrollX, right: r.right + scrollX },
    headline: text(h1), chars: ps.reduce((n, p) => n + text(p).length, 0), paragraphs: ps.length,
    lang: art.closest('[lang]')?.getAttribute('lang') || null, marked: true,
  };
}, wide);

// `moved` is set when the page went to another document under an earlier walk of this visit: the
// walk starts again on the page as it stands, with the status the first load had.
async function visit(s, v, index, moved = null) {
  const { page } = s.session;
  const started = Date.now();
  const size = page.viewportSize();
  // A page with no phone viewport is laid out wide and shown small: its screen is taller than the phone's, in its own pixels.
  let vh = size.height;
  const settle = (ms) => page.waitForTimeout(Math.max(0, ms));
  const low = (name) => { if (!v.low_confidence.includes(name)) v.low_confidence.push(name); };
  const readTaps = () => v.taps.filter((t) => t.purpose !== 'body_tap').length;
  const closeNewTabs = () => Promise.all(page.context().pages().filter((p) => p !== page).map((p) => p.close().catch(() => {})));
  let article = null;
  // The marked box stands in only while the ruler has found no article on this page.
  const locate = async () => reach(page, (await locateArticle(page)) ?? (article && !article.marked ? null : await markedArticle(page)));
  // The page that loaded is not the article: a tap that leads elsewhere may be the way to it.
  let gate = false;
  // Where the boxes left in place sit and how big they are: what they show may change.
  const left_up = [];
  // Boxes recorded with no words and no control: nothing shows what they are.
  const bare = new Set();
  // Taps made on this visit, by box and control: one that left its box standing, or brought it
  // back, is not the way out of it.
  const tried = [];
  const CONSENT = ['consent', 'age_gate'];

  // A step shot again replaces its picture and keeps its one entry.
  async function shot(step, label, extra = {}) {
    const file = `${index}-${step}.jpg`;
    // scale css: 412 px wide files whatever the device scale factor.
    const saved = await page.screenshot({ path: path.join(s.dir, file), type: 'jpeg', quality: 60, scale: 'css', ...extra }).then(() => true, () => false);
    if (saved && !v.shots.some((x) => x.step === step)) v.shots.push({ step, file, label });
    return saved ? path.join(s.dir, file) : null;
  }

  // Records everything that floats over the page at this step, and keeps a picture the first time
  // it covers more than the rubric's 30% of the screen.
  // `first`: a look at the first screen, which the sticky ads of the Ads criterion are measured at too.
  async function look(step, blocked = v.blockers.some((b) => !b.cleared), first = false) {
    const boxes = await s.ads.boxes(article, first);
    const seen = await findLayers(page, article, blocked);
    const { floating } = recordLook(v, step, seen, Date.now() - started);
    if (floating > 0.3) await (v.shots.some((x) => x.step === 'layers') || shot('layers', 'Layers over the article'));
    return { ...seen, boxes };
  }

  // How the first screen divides, with what floats over it.
  async function firstScreen(step) {
    article = await locate();
    const blocker = await findBlocker(page, article);
    const { over, boxes } = await look(step, !!blocker, true);
    return screenShare(page, article, boxes, { coverage: Math.max(blocker?.coverage ?? 0, over) });
  }

  async function judge(found, image, step) {
    let read = null;
    let by = () => 'rule';
    if (found.rule_kind == null || found.rule_button == null) {
      const request = { ...blockerRequest(found, { lang: article?.lang ?? null }), ...(image && { images: [image] }) };
      const reply = await ask(s, request, { visit: index, step });
      by = (key) => reply.by_key[key] ?? reply.by;
      if (reply.answers) read = readBlocker(reply.answers, found);
    }
    // No answers reads as: other, confidence 0, no button, everything low.
    read ??= readBlocker(null, found);
    // A box once met as the next screen of a consent notice is one wherever it is met again.
    const layer = s.layers.has(found.text.slice(0, 80)) ? 'consent' : null;
    // Known for an ad: what stands on it does not make it a consent notice.
    const ad = found.rule_kind == null && found.ad && CONSENT.includes(layer ?? read.kind) ? 'ad' : null;
    const settled = { kind: (found.rule_kind ?? ad ?? layer) != null, button: found.rule_button != null, has_reject: found.rule_has_reject != null, proceed: found.rule_proceed != null };
    return {
      kind: found.rule_kind ?? ad ?? layer ?? read.kind,
      kind_by: settled.kind ? 'rule' : by('kind'),
      kind_confidence: settled.kind ? 1 : read.kind_confidence,
      has_reject: found.rule_has_reject ?? read.has_reject,
      button: found.rule_button ?? read.button,
      proceed: found.rule_proceed ?? read.proceed,
      chosen_by: settled.button ? 'rule' : by('button'),
      proceed_by: settled.proceed ? 'rule' : by('proceed'),
      low: read.low.filter((k) => !settled[k]),
    };
  }

  // One swipe up the middle of the screen. A page that does not move is scrolled by the caller.
  const touchScroll = (by) => page.context().newCDPSession(page)
    .then((cdp) => cdp.send('Input.synthesizeScrollGesture', {
      x: size.width / 2, y: size.height * 0.9, yDistance: -by, speed: 2400, preventFling: true, gestureSourceType: 'touch',
    }).finally(() => cdp.detach()))
    .catch(() => {});

  const whereOf = (url) => { const u = new URL(url); return u.origin + u.pathname; };
  const place = () => whereOf(page.url());

  // A box that scrolls away with the page lies in the page, not on top of it. Told by a short
  // scroll there and back.
  async function inPage(found) {
    if (found.top == null || found.locked) return false;
    const jump = (top) => page.evaluate((to) => { scrollTo({ top: to, behavior: 'instant' }); return scrollY; }, top);
    const y = await page.evaluate(() => scrollY);
    const now = await jump(y >= 120 ? y - 120 : y + 120);
    const again = now === y ? null : await findBlocker(page, article);
    await jump(y);
    if (now === y) return false;
    return !again || (again.top != null && Math.abs(again.top - found.top + (now - y)) < 4);
  }

  // The reader has tapped the control of a box that plays an ad before it lets them on. Waits until
  // nothing covers the page, or until the wait is over or the gate is back, and returns what is
  // still up and whether anything but the gate was seen. While what the ad shows keeps changing (a
  // count, a bar) nothing is tapped: a close mark then gives the reward up. Whatever has stood
  // still for two looks has its way out tapped, once: its close mark, or the control a model is
  // sure of, so the card an ad ends on and a box that follows it are passed too. An ad that never
  // showed a change gets that tap only after a wait. When that tap brings the gate back the ad was
  // not over: it is played once more, and left alone until the wait is over.
  // `control`: the label of the gate's control and who chose it.
  async function sitThrough(gate, entry, control, tapped) {
    const tap = async (box, i, by) => {
      await tapButton(page, box, i);
      tapped();
      v.taps.push({ step: entry.step, purpose: 'dismiss', label: (box.buttons[i].label ?? '').slice(0, 80), chosen_by: by });
      await closeNewTabs();
    };
    const shut = async (box) => {
      if (box.rule_button != null) return tap(box, box.rule_button, 'rule');
      const j = await judge(box, null, entry.step);
      if (j.button != null && !j.low.includes('button')) return tap(box, j.button, j.chosen_by);
      if (j.proceed != null && !j.low.includes('proceed') && !box.buttons[j.proceed].href) return tap(box, j.proceed, j.proceed_by);
    };
    const quiet = Math.min(AD_QUIET_MS, s.adWaitMs / 2);
    const since = Date.now();
    let until = since + s.adWaitMs;
    let up = null;
    let last = null;
    let still = 0;
    let moved = false;
    let seen = false;
    // What has had its way out tapped, by the start of its text.
    const done = new Set();
    // The last tap was made on an ad that had shown no change.
    let early = false;
    // The ad is being played a second time.
    let patient = false;
    while (Date.now() < until) {
      await settle(AD_POLL_MS);
      up = await findBlocker(page, article);
      if (!up) return { up: null, seen };
      const key = up.text.slice(0, 80);
      if (gate && key === gate) {
        if (!seen) continue;
        // The gate again after the ad was up: the reward was not given.
        const again = early && !patient ? up.buttons.findIndex((b) => b.label === control.label) : -1;
        if (again < 0) return { up, seen };
        patient = true;
        await tap(up, again, control.by);
        until = Date.now() + s.adWaitMs;
        last = null;
        still = 0;
        moved = false;
        done.clear();
        continue;
      }
      seen = true;
      const now = `${up.text}|${up.buttons.length}`;
      if (now !== last) {
        moved ||= last !== null;
        last = now;
        still = 0;
        continue;
      }
      still++;
      if (done.has(key) || still < 2 || (!moved && (patient || Date.now() - since < quiet))) continue;
      done.add(key);
      early = !moved;
      await shut(up);
    }
    // The second showing of an ad with no count: the wait is over, so its way out is tried now.
    if (patient && up && up.text.slice(0, 80) !== gate && !done.has(up.text.slice(0, 80))) {
      await shut(up);
      await settle(AD_POLL_MS);
      return { up: await findBlocker(page, article), seen };
    }
    return { up: up ?? (await findBlocker(page, article)), seen };
  }

  // Clears whatever covers the article. A box that stays does not end the walk unless it locks
  // the page: the reader scrolls on, and what counts is whether the article can be read at its end.
  async function clear(trigger) {
    let found = await findBlocker(page, article);
    if (found && (await inPage(found))) return true;
    let entry = null;
    let n = 0;
    let taps = 0;
    let image = null;
    let left = false;
    // The boxes recorded or met again in this run, in the order they came up.
    const run = [];
    // Whether the box was marked as one that came back before this run met it.
    let returnedBefore = false;
    // Boxes after `from` in this run came up by the tool's own taps and are gone again, or led
    // back to it: a reader who takes the way on never meets them. They are not the page's.
    // Nothing of them stays in the record: their taps were made on the way through `from`.
    const drop = (from) => {
      for (const b of run.splice(run.indexOf(from) + 1)) {
        // A box of this run is known by the number in its step: its place moves as others go.
        const number = b.step.split('_')[1];
        v.blockers.splice(v.blockers.indexOf(b), 1);
        v.low_confidence = v.low_confidence.filter((k) => !k.startsWith(`blocker_${number}.`));
        for (const t of v.taps) if (t.step === b.step) t.step = from.step;
        v.shots = v.shots.filter((x) => x.step !== `blocked_${number}` && x.step !== `cleared_${number}`);
        bare.delete(b);
      }
      entry = from;
      n = v.blockers.indexOf(from) + 1;
      Object.assign(entry, { cleared: false, taps_to_clear: null });
      taps = 1;
    };
    // The page was opened again just now, to be rid of a box a refusal put up.
    let orphan = false;
    // The last thing done was a tap, and the box it was made on.
    let fresh = false;
    let tapped = null;
    // The last tap was a refusal, and the page has been opened again after one that led nowhere.
    let refusing = false;
    let reopened = false;
    // A box that is back with no way out has had its second look.
    let looked = false;
    // The last tap has not been seen to leave anything up yet.
    let pending = false;
    // A box taken for a notice's next screen, whose way on was tapped just now.
    let layer = null;
    const close = (cleared) => {
      if (!entry) return;
      entry.cleared = cleared;
      if (cleared) entry.taps_to_clear ??= taps;
      entry.compliant_consent = ['consent', 'age_gate'].includes(entry.kind) && entry.has_reject === true && !left;
    };
    for (;; found = await findBlocker(page, article)) {
      // Nothing is up after the page was opened again: what the refusal put up went with it.
      if (!found && orphan) drop(run.at(-2));
      orphan = false;
      if (!found) {
        // Nothing is up after the last tap: it worked, and is no mark against its box or control.
        if (pending) tried.pop();
        // Remembered for the site's other articles only now that its way on has cleared it.
        if (layer) s.layers.add(layer);
        break;
      }
      const text = found.text.slice(0, 500);
      // The box that was just tapped is still up: it may be on its way out. Look once more
      // before anything is tapped again.
      if (fresh && text && text.slice(0, 80) === tapped) {
        fresh = false;
        await settle(1500);
        continue;
      }
      pending = false;
      layer = null;
      // Two boxes with no text are not known to be one box.
      const same = (b) => text !== '' && b.text.slice(0, 80) === text.slice(0, 80);
      // One that was left in place earlier is not judged or tapped again.
      const stayed = v.blockers.some((b) => !b.cleared && same(b))
        || left_up.some((b) => found.top != null && Math.abs(b.top - found.top) < 4 && Math.abs(b.largest - found.largest) < 0.1);
      if (!entry && stayed) return !found.locked;
      const back = entry ? null : v.blockers.find((b) => b.cleared && same(b));
      if (back) {
        entry = back;
        returnedBefore = entry.returned;
        entry.returned = true;
        n = v.blockers.indexOf(back) + 1;
        run.push(entry);
      }
      // The taps on what came after an earlier box of this run have led back to that box.
      const again = entry && !same(entry) ? run.find((b) => b !== entry && same(b)) : null;
      if (again) drop(again);
      if (!entry) image = await shot(`blocked_${v.blockers.length + 1}`, 'Something covers the article');
      // A control is known by its label, and one with none by its place.
      const boxKey = () => (text ? text.slice(0, 80) : entry?.step);
      const mark = (i) => `${boxKey()}|${found.buttons[i].label || `${Math.round(found.buttons[i].box.left)},${Math.round(found.buttons[i].box.top)}`}`;
      const times = (i) => (i == null ? 0 : tried.filter((t) => t === mark(i)).length);
      // A tap has already left this box standing, or brought the reader back to it.
      const failed = tried.some((t) => t.startsWith(`${boxKey()}|`));
      // The rule's control did not close it: the model is asked.
      const ruled = found.rule_button;
      if (times(ruled)) found = { ...found, rule_button: null, rule_has_reject: null };
      let j = await judge(found, image, entry?.step ?? `blocked_${v.blockers.length + 1}`);
      // A box with no refusal of its own and a way on, put up by a refusal on a consent notice, is
      // that notice's next screen when it sells or the model cannot place it. One the model is
      // sure is of another kind is a box of its own.
      let next = false;
      if (entry && !back && taps > 0 && refusing && CONSENT.includes(entry.kind) && j.kind !== entry.kind
        && (j.kind === 'paywall' || j.low.includes('kind')) && j.button == null && j.proceed != null && !j.low.includes('proceed') && text) {
        next = true;
        j = { ...j, kind: entry.kind, kind_by: 'rule', kind_confidence: 1, low: j.low.filter((k) => k !== 'kind') };
      }
      // A refusal that put an ad with no way out in the notice's place did not refuse. The reader
      // opens the page again, where that refusal counts as none. Once, and only when a second look
      // finds the ad still without a way out.
      if (entry && !back && refusing && !reopened && ['ad', 'ad_gate'].includes(j.kind) && j.button == null && ['consent', 'age_gate'].includes(entry.kind)) {
        if (fresh) {
          fresh = false;
          await settle(1500);
        } else {
          reopened = true;
          await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
          await page.waitForLoadState('load', { timeout: 10_000 }).catch(() => {});
          await settle(4000);
          image = await shot(`cleared_${n}`, 'After the tap');
          article = (await locate()) ?? article;
        }
        continue;
      }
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
        run.push(entry);
        await look(entry.step, true);
        if (!text && !found.buttons.length) bare.add(entry);
        for (const k of j.low) if (k !== 'button' && k !== 'proceed') low(`blocker_${n}.${k}`);
      }
      // A consent notice with no way to refuse: the reader taps the control that goes on, and the
      // notice is recorded as having no refusal. Never for a box that sells or signs up.
      // Only on a confident reading of both the kind and the control, and never a link to another
      // address, unless this is a consent page standing where the article should be.
      // A refusal that was tapped and did not refuse counts as none, and so does any other on a
      // notice where one has failed: the reader takes the way on.
      const on = j.proceed != null && !times(j.proceed) && CONSENT.includes(j.kind) && !j.low.includes('kind') && !j.low.includes('proceed');
      const refuse = times(j.button) || (failed && on) ? null : j.button;
      const way = j.proceed == null ? null : found.buttons[j.proceed].href;
      const accept = refuse == null && j.proceed != null && !times(j.proceed) && CONSENT.includes(j.kind)
        && !j.low.includes('kind') && !j.low.includes('proceed')
        && (!way || (gate && new URL(way).host === new URL(v.url).host));
      // A box the model cannot place, or reads as one that sells without being sure of it, still
      // gets the way on it names tried before the walk gives up. Never one the model is sure sells.
      const unplaced = j.kind_by !== 'rule' && (j.low.includes('kind') || (j.kind === 'paywall' && j.kind_confidence < WALL_BOX_SURE));
      // So does a box a refusal on a consent notice put up, unless it sells or signs the reader up.
      const follows = run.length > 1 && run.at(-1) === entry && CONSENT.includes(run.at(-2).kind) && !['paywall', 'newsletter'].includes(j.kind);
      const onward = !accept && refuse == null && (unplaced || follows) && j.proceed != null && !times(j.proceed) && !j.low.includes('proceed')
        && (!way || (gate && new URL(way).host === new URL(v.url).host));
      // A box whose only way on plays an ad: the reader taps it and sits through the ad. Only on a
      // sure reading of the kind: a box the model cannot place is tried like any other.
      const plays = !accept && refuse == null && entry.kind === 'ad_gate' && j.kind === 'ad_gate' && !j.low.includes('kind') && j.proceed != null && !times(j.proceed) && !j.low.includes('proceed') && !way;
      // With no other way, the same control gets one more tap: the first can come too early.
      const once = j.button ?? ruled;
      const button = accept || onward || plays ? j.proceed : refuse ?? (times(once) === 1 ? once : null);
      // No way out right after a tap: the box may be between two states. Look once more.
      if (button == null && fresh) {
        fresh = false;
        await settle(1500);
        continue;
      }
      // A box a tap of the tool's own left standing, or took away for a moment, may come back with
      // its buttons not yet drawn. Look once more.
      if (button == null && failed && !looked) {
        looked = true;
        await settle(1500);
        continue;
      }
      // A box that a refusal on a consent notice put up, with no way out of it: the reader would
      // not be here. They open the page again, once, where that refusal counts as none.
      if (button == null && !reopened && run.length > 1 && run.at(-1) === entry && CONSENT.includes(run.at(-2).kind) && !CONSENT.includes(entry.kind)) {
        reopened = true;
        orphan = true;
        await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
        await page.waitForLoadState('load', { timeout: 10_000 }).catch(() => {});
        await settle(4000);
        article = (await locate()) ?? article;
        continue;
      }
      if (button == null || (!accept && taps >= TAPS_PER_BLOCKER) || readTaps() >= TAPS_PER_VISIT) {
        close(false);
        if (found.top != null) left_up.push({ top: found.top, largest: found.largest });
        return !found.locked;
      }
      // Taking the way on means no refusal was offered, whatever the model said. The way on is
      // counted by itself: the taps before it were tries at a refusal that was not one.
      if (accept) {
        if (j.has_reject !== false) low(`blocker_${n}.has_reject`);
        entry.has_reject = false;
        taps = 0;
        // A notice that was only away while a tap of the tool's own was at work never went.
        if (failed) Object.assign(entry, { taps_to_clear: null, returned: returnedBefore });
      }
      if (j.low.includes(accept || onward || plays ? 'proceed' : 'button')) low(`blocker_${n}.button`);
      const from = place();
      tried.push(mark(button));
      pending = true;
      if (next && accept) layer = text.slice(0, 80);
      fresh = true;
      tapped = text.slice(0, 80);
      refusing = !accept;
      // A tap can send the reader to another page some time after it: on a slow line the page
      // that was tapped stays up until the next one answers.
      let going = false;
      const leaves = (request) => { going ||= request.isNavigationRequest() && request.frame() === page.mainFrame() && whereOf(request.url()) !== from; };
      page.on('request', leaves);
      await tapButton(page, found, button);
      page.off('request', leaves);
      if (going) await page.waitForURL((url) => whereOf(url.href) !== from, { waitUntil: 'domcontentloaded', timeout: 10_000 }).catch(() => {});
      taps++;
      v.taps.push({ step: entry.step, purpose: 'dismiss', label: (found.buttons[button]?.label ?? '').slice(0, 80), chosen_by: accept || onward || plays ? j.proceed_by : j.chosen_by });
      await closeNewTabs();
      // A control that sent the reader to another page played no ad: that is handled below.
      if (plays && place() === from) {
        const since = Date.now();
        const { up, seen } = await sitThrough(text.slice(0, 80), entry, { label: found.buttons[button].label, by: j.proceed_by }, () => { taps++; });
        if (place() === from) {
          // A box that went at the tap with no ad seen made nobody wait.
          if (seen) entry.ad_wait_ms = Date.now() - since;
          image = await shot(`cleared_${n}`, seen ? 'After the ad' : 'After the tap');
          article = (await locate()) ?? article;
          if (up) {
            close(false);
            if (up.top != null) left_up.push({ top: up.top, largest: up.largest });
            return !up.locked;
          }
          fresh = false;
          continue;
        }
      }
      if (place() !== from) {
        left = true;
        if (gate) {
          await page.waitForLoadState('load', { timeout: 10_000 }).catch(() => {});
        } else {
          // A button that sends the reader to another page did not clear anything: come back, and
          // give the page the time a fresh one gets to put its box up again.
          await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
          await settle(3000);
        }
        await settle(1000);
      }
      image = await shot(`cleared_${n}`, 'After the tap');
      article = (await locate()) ?? article;
    }
    close(true);
    return true;
  }

  // Evidence for a person checking the result: the whole page once per visit, at most FULL_SCREENS screens tall.
  async function wholePage() {
    const height = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => 0);
    const clip = height > size.height * FULL_SCREENS ? { x: 0, y: 0, width: size.width, height: size.height * FULL_SCREENS } : undefined;
    await shot('full', 'Whole page', { fullPage: true, ...(clip && { clip }) });
  }

  async function sideFacts() {
    v.ads = await s.ads.facts(article, size);
    v.speed = { ...(await readSpeed(page)), throttled: s.throttle };
    v.native_asks = await nativeAsks(page);
  }

  const paywallFacts = (pw, level, level_by) => ({
    level, level_by, markup_free: pw.markup_free, visible_chars: pw.visible_chars, expected_chars: pw.expected_chars,
  });

  // The reader cannot go on. It is a wall when the page's own signs say so, or when a box left
  // standing was read with confidence as one that sells or signs up and the model gives a wall
  // level for its text. A stop under no recorded box, or only under boxes with no words and no
  // control, is not known to be the page's doing.
  async function stuck(outcome = 'could_not_clear', reason) {
    const pw = await readPaywall(page, article);
    let wall = WALLS.includes(pw.rule_level) ? paywallFacts(pw, pw.rule_level, 'rule') : null;
    const up = v.blockers.filter((b) => !b.cleared);
    const box = wall || outcome !== 'could_not_clear' ? null : up.find((b) => b.kind === 'paywall' && b.text && b.kind_confidence >= WALL_BOX_SURE);
    if (box) {
      // Under a box that was there at load none of the article was read.
      const read = box.trigger === 'load' ? 0 : pw.visible_chars;
      const reply = await ask(s, endRequest({ wall_text: box.text, after_article: [], lang: article?.lang ?? null, visible_chars: read }), { visit: index, step: 'wall' });
      const end = readEnd(reply.answers);
      if (WALLS.includes(end.level) && !end.low.includes('level')) wall = { ...paywallFacts(pw, end.level, reply.by_key.level), visible_chars: read };
    }
    if (wall) {
      v.outcome = 'wall';
      v.paywall = wall;
    } else if (outcome === 'could_not_clear' && up.every((b) => bare.has(b))) {
      v.outcome = 'error';
      v.reason = 'cover_not_identified';
    } else {
      v.outcome = outcome;
      if (reason) v.reason = reason;
    }
    await wholePage();
    await sideFacts();
  }

  // A PDF, a bare XML or text file: the link leads to no web page, so there is no article to read.
  const notAPage = () => Object.assign(v, { outcome: 'not_an_article', reason: 'not_a_web_page' });

  // 1. Load.
  let response = null;
  try {
    if (!moved) response = await page.goto(v.url, { waitUntil: 'domcontentloaded', timeout: s.loadMs });
  } catch (error) {
    if (PROXY_ERROR.test(error.message)) throw new ProxyUnavailable(firstLine(error));
    if (/Download is starting/.test(error.message)) return notAPage();
    const net = error.message.match(/net::(ERR_\w+)/)?.[1];
    // The page did not arrive in time. Slowed, that can be the tool's doing: it is tried once
    // more at full speed. At full speed it is the site that did not answer.
    if (!net && /Timeout \d+ms exceeded/.test(error.message)) {
      if (s.throttle) throw new TimedOut();
      v.outcome = 'blocked';
      v.reason = 'load_timeout';
      return;
    }
    if (!net) throw error;
    v.outcome = 'blocked';
    v.reason = net;
    return;
  }
  v.final_url = page.url();
  // Where the page opened after the server's redirects, before a script on it moved the reader on.
  if (!moved) v.opened_url = response?.url() || v.final_url;
  if (!moved) s.headers = response?.headers() ?? null;
  v.http_status = moved ? moved.status : response?.status() ?? null;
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
  // Sent to another address, to a short page that names the status for a page withheld by law:
  // the site refuses this reader. An address that still holds the article's own name is the
  // article, moved, and a number written among other digits is a count.
  // shortcut: a short article that names 451 at an address that lost the article's name still reads as a refusal; if one turns up, open a second article and see whether it is sent to the same page.
  const paths = [v.url, v.final_url].map((u) => new URL(u).pathname.toLowerCase());
  const name = paths[0].split('/').filter(Boolean).at(-1)?.replace(/\.\w+$/, '');
  if (paths[1] !== paths[0] && !(name && paths[1].includes(name))
    && (await page.evaluate(() => { const t = (document.querySelector('main, article, [role="main"]') ?? document.body)?.innerText ?? ''; return t.length < 1000 && /(?<![\d.,])451(?![.,]?\d)/.test(t); }).catch(() => false))) {
    v.outcome = 'blocked';
    v.reason = 'http_451';
    return;
  }
  if (!/html/.test(await page.evaluate(() => document.contentType))) return notAPage();
  if (rightsReserved({ headers: s.headers, html: await page.content() })) await reserve(s);

  // 2. The first screen, at 2 s and at 6 s.
  await settle(started + 2000 - Date.now());
  await shot('arrive_2s', 'After 2 seconds');
  const at_2s = await firstScreen('arrive_2s');
  await settle(started + 6000 - Date.now());
  await shot('arrive_6s', 'After 6 seconds');
  const at_6s = await firstScreen('arrive_6s');
  let headline_visible = false;
  if (await looksLikeArticle(page)) {
    headline_visible = article ? await headlineVisible(page, article.headline) : false;
  } else {
    if (v.http_status === 202 || (await challenged()) || (await page.evaluate((sel) => Boolean(document.querySelector(sel)), CAPTCHA))) {
      v.outcome = 'blocked';
      v.reason = 'challenge';
      return;
    }
    // A consent page can stand where the article should be. Go through it as a reader would,
    // then look again.
    gate = true;
    const through = await clear('load');
    gate = false;
    if (!through) return stuck();
    if (page.url() !== v.final_url) {
      // The tap led to a fresh page: give it the time the first one had.
      await page.waitForLoadState('load', { timeout: 10_000 }).catch(() => {});
      await settle(4000);
    }
    if (!(await looksLikeArticle(page))) {
      // Behind a box that stayed over most of the screen, what the page is cannot be told.
      if (v.blockers.some((b) => !b.cleared && b.coverage > 0.5)) return stuck();
      v.outcome = 'not_an_article';
      return;
    }
    v.final_url = page.url();
    if (rightsReserved({ html: await page.content() })) await reserve(s);
    article = await locate();
  }
  v.headline = article?.headline ?? '';
  v.first_screen = { at_2s, at_6s, headline_visible };

  // 3. Whatever covers the article at load.
  if (!(await clear('load'))) return stuck();
  // Marked as an article, but no article can be found once the page is clear.
  article ??= (await locate()) ?? (await reach(page, await markedArticle(page, true)));
  if (!article) return stuck('error', 'article_not_found');
  if (article.marked) low('article');

  // 4. Scroll to the last paragraph.
  await shot('start', 'Start of the article');
  await look('start');
  vh = await page.evaluate(() => innerHeight);
  let scrolled = 0;
  // Where the page ended, when it ended before the article's box did.
  let pageEnd = Infinity;
  let continues = 0;
  let pages = 1;
  let middle = false;
  let lastY = -1;
  // The end of the article's box the first time the reader came to it, and how often it then moved on.
  let firstEnd = null;
  let grown = 0;
  for (let step = 0; ; step++) {
    if (step > MAX_SCROLLS) throw new Error('article_end_not_found');
    const y = await page.evaluate(() => scrollY);
    // A page can cut the article short once the reader is on their way down it.
    article = await reach(page, article);
    if (!middle && y + vh / 2 >= (article.box.top + article.box.bottom) / 2) {
      middle = true;
      await shot('middle', 'Middle of the article');
    }
    // Scroll positions are whole pixels and boxes are not: allow the one pixel between them.
    if (y + vh >= article.box.bottom - 1) {
      const now = await locate();
      if (now && now.box.bottom > article.box.bottom + 1) {
        // A page that puts more under the article each time the reader comes to its end is
        // adding other stories. The article ended where it first did: the reader goes back there.
        firstEnd ??= article.box.bottom;
        if (++grown >= ENDLESS_AFTER) {
          low('article_end');
          pageEnd = firstEnd;
          await page.evaluate((to) => scrollTo(0, to), Math.max(0, firstEnd - vh));
          await settle(400);
          break;
        }
        article = now;
        continue;
      }
      const more = readTaps() < TAPS_PER_VISIT ? await findContinue(page, article) : null;
      if (!more) break;
      const shotStep = `continue_${continues + pages}`;
      await shot(shotStep, more.purpose === 'continue' ? 'A button hides the rest of the article' : 'The article goes on to another page');
      const tapped = await page.locator(more.selector).first().tap({ timeout: 5000 }).then(() => true, () => false);
      if (tapped && more.purpose === 'next_page') await page.waitForLoadState('domcontentloaded').catch(() => {});
      if (tapped) await settle(1500);
      await closeNewTabs();
      const next = tapped ? await locate() : null;
      // A tap that showed no more of the article is the tool's miss, not the page's button: its picture is not kept.
      if (!next || (more.purpose === 'continue' && next.box.bottom <= article.box.bottom + 1)) {
        v.shots = v.shots.filter((x) => x.step !== shotStep);
        await rm(path.join(s.dir, `${index}-${shotStep}.jpg`), { force: true });
        break;
      }
      v.taps.push({ step: shotStep, purpose: more.purpose, label: more.label.slice(0, 80), chosen_by: 'rule' });
      lastY = -1;
      if (more.purpose === 'continue') {
        continues++;
      } else {
        pages++;
        scrolled += article.box.bottom - article.box.top;
      }
      article = next;
      if (!(await clear('scroll'))) return stuck();
      continue;
    }
    // The page will not scroll any further and the end of the article's box is still below. With
    // no box left in place this is never the page's fault.
    if (y === lastY) {
      if (v.blockers.some((b) => !b.cleared)) return stuck();
      const ended = y + vh >= (await page.evaluate(() => document.scrollingElement.scrollHeight)) - 1;
      if (!ended) return stuck('error', 'page_does_not_scroll');
      // The article is not on the page the reader scrolled: what they saw cannot be told.
      if (article.inner || article.box.top >= y + vh) return stuck('error', 'article_out_of_reach');
      // The reader is at the end of the page with the article's start behind them: that is as far as it goes.
      pageEnd = y + vh;
      break;
    }
    lastY = y;
    // The first scroll is a real touch: some pages hold a notice back until the reader touches them.
    if (step === 0) await touchScroll(size.height * 0.8);
    if (step > 0 || (await page.evaluate(() => scrollY)) === y) await page.evaluate((by) => scrollBy(0, by), vh * 0.8);
    await settle(400);
    const taps = v.taps.length;
    if (!(await clear('scroll'))) return stuck();
    await look(`scroll_${step + 1}`);
    // A box that came up can hold the page where it was: after a tap on it the reader scrolls again.
    if (v.taps.length > taps) lastY = -1;
  }
  // No part of the article's box can be reached: it is not what the reader read.
  if (article.box.bottom <= article.box.top) return stuck('error', 'article_out_of_reach');
  scrolled += Math.min(article.box.bottom, pageEnd) - article.box.top;
  await shot('end', 'End of the article');
  // A box that came up after the last scroll is cleared like any other.
  if (!(await clear('scroll'))) return stuck();
  // Read means the article was on screen at its end: nothing still over more than half the
  // screen, and nothing the tool cannot see standing over the text.
  const covered = async () => {
    const over = await findBlocker(page, article);
    let exposed = await articleExposed(page, article.selector);
    if (exposed === false) {
      // The last strip of the article can lie wholly under the page's own bars. Look again with a screen of it in view.
      await page.evaluate((top) => scrollTo({ top, behavior: 'instant' }), article.box.bottom - vh);
      await settle(400);
      exposed = await articleExposed(page, article.selector);
    }
    return (over && over.largest > 0.5 && !(await inPage(over))) || exposed === false;
  };
  // A box can come up between the last clearing and this look: it is cleared like any other, and
  // the look is taken once more.
  if (await covered()) {
    if (!(await clear('scroll')) || (await covered())) return stuck();
  }

  const pw = await readPaywall(page, article);
  const reply = await ask(s, endRequest({ wall_text: pw.wall_text, after_article: await afterArticle(page, article), lang: article.lang, visible_chars: pw.visible_chars }), { visit: index, step: 'end' });
  const end = readEnd(reply.answers);
  // The reader reached the last paragraph. Only text that is covered or clipped can be a wall.
  // Text that is covered, or a block that follows the text, is put to the model.
  const asked = !pw.rule_level && (pw.cut || pw.wall_text !== '');
  // Text that is whole and long is not a wall, whatever follows it: the model is heard only on a short read.
  const whole = !pw.cut && pw.visible_chars >= WALL_BELOW_CHARS;
  const answered = asked && end.level != null && !whole;
  let level = pw.rule_level ?? (answered ? end.level : pw.cut ? null : 'none');
  // A wall the model is unsure of is not charged to the page.
  if (answered && end.low.includes('level')) {
    low('paywall.level');
    if (level !== 'none') level = null;
  }
  // The markup that declares a wall says nothing of its price. A model sure that the block after
  // the text asks only for a free account is heard on that.
  const free = WALLS.includes(pw.rule_level) && pw.wall_text !== '' && end.level === 'signup' && !end.low.includes('level');
  if (free) level = 'signup';
  if (level) v.paywall = paywallFacts(pw, level, answered || free ? reply.by_key.level : 'rule');
  if (!level) low('paywall.level');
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
  // The reader scrolls up to it. A header can come back at that, with whatever it holds: what is over
  // the text before the tap was not raised by the tap.
  let point = await bodyTapPoint(page, article);
  if (point) {
    await settle(1000);
    await clear('scroll');
    point = await bodyTapPoint(page, article);
  }
  if (point) {
    await openedElsewhere(page);
    await page.touchscreen.tap(point.x, point.y);
    await settle(1000);
    const opened = await openedElsewhere(page);
    v.taps.push({ step: 'body_tap', purpose: 'body_tap', label: '', chosen_by: 'rule' });
    await shot('body_tap', 'After a tap on the text');
    await closeNewTabs();
    if (opened.navigated) await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
    const known = v.blockers.length;
    const returned = v.blockers.filter((x) => x.returned).length;
    await clear('tap');
    // What the tap raised is what was recorded just now. A compliant consent notice is not a
    // pop-up: some pages hold theirs back until the first touch.
    const overlay = !opened.navigated
      && (v.blockers.slice(known).some((x) => !x.compliant_consent) || v.blockers.filter((x) => x.returned).length > returned);
    v.body_tap = { new_tab: opened.new_tab, navigated: opened.navigated, overlay };
  }

  // 6. Back to the top, then wait for the page to go quiet.
  await page.evaluate(() => scrollTo(0, 0));
  await Promise.all([settle(3000), page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {})]);
  await shot('linger', 'Back at the top, waiting');
  await clear('idle');
  await look('linger');

  // 7. measureStructure makes the one resize to 320 px itself.
  article = (await locate()) ?? article;
  await sideFacts();
  s.translation ??= await staticChecks(page, article);
  v.structure = await measureStructure(page, article, {
    scroll_screens: scrolled / vh, continue_buttons: continues, pages, end_unclear: end.end_unclear,
  });
}

async function attempt(s, proxy, options) {
  const { browser, site, agent } = s;
  Object.assign(s, { proxy, reserved: false, translation: null, adWaitMs: options.adWaitMs ?? AD_WAIT_MS, loadMs: options.loadMs ?? LOAD_MS, recordDir: options.recordDir ?? null });
  const visits = [];
  s.result.visits = visits;
  s.asked = 0;
  await forget(s).catch((error) => console.error(`DECISIONS_RECORD: ${firstLine(error)}`));
  await rm(s.dir, { recursive: true, force: true });
  await mkdir(s.dir, { recursive: true });

  const open = async () => {
    await s.session?.close().catch(() => {});
    s.session = await openSession(browser, { agent, proxy, throttle: s.throttle });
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

  // Two more links than are read: a feed can still list a page that is gone.
  const want = options.max ?? 2;
  const found = await findArticles({ site, agent, fetchText, max: want + SPARE_LINKS });
  if (found.status !== 'ok') return { status: found.status, reason: found.reason };
  s.reserved = found.rights_reserved;

  for (const [i, url] of found.urls.entries()) {
    if (s.stopped) return null;
    if (visits.length === want) break;
    const n = visits.length + 1;
    let v;
    for (;;) {
      v = blank(url);
      const slowed = s.throttle;
      const visitMs = options.visitMs ?? VISIT_MS;
      // The last quarter of the visit's time is for the visit, not for trying a model again.
      s.until = Date.now() + visitMs * 0.75;
      try {
        await within(visitMs, visit(s, v, n).catch(async (error) => {
          if (!MOVED.test(error?.message) || s.stopped) throw error;
          // The page loaded another one under the walk, as a page that reloads itself does. Let that
          // finish, then walk what the reader is left with, once.
          await s.session.page.waitForLoadState('load', { timeout: 15_000 }).catch(() => {});
          const moved = { status: v.http_status };
          // The first response's headers stay with the visit: the page the reader is left with has its own.
          v = blank(url);
          return visit(s, v, n, moved);
        }));
        // The feed still lists a page the site has taken away: the next link is read in its place.
        if (!(GONE.test(v.reason ?? '') && v.outcome === 'error' && i < found.urls.length - 1)) visits.push(v);
      } catch (error) {
        if (error instanceof ProxyUnavailable || error instanceof KeyRefused) throw error;
        const timedOut = error instanceof TimedOut;
        const kept = timedOut && ['read', 'wall'].includes(v.outcome);
        // A page that hangs cannot be used again. The new session starts without the old cookies.
        // A page too heavy for the slowed CPU is read once more at full speed, and so is the
        // rest of the site: what is measured does not depend on the slowing, only the speed
        // readings do, and the record says which they were.
        if (timedOut) {
          if (!kept && slowed) s.throttle = false;
          await open();
          if (!kept && slowed && !s.stopped) continue;
        }
        // The clock ran out after the article was read to its end, or a wall was met: what was
        // measured by then stands.
        if (kept) visits.push({ ...v, low_confidence: [...v.low_confidence, 'timeout'] });
        else visits.push({ ...v, outcome: 'error', reason: timedOut ? 'timeout' : firstLine(error), taps_to_read: null });
      }
      break;
    }
    // A site that refused the first article is not asked for more.
    if (visits.length === 1 && visits[0].outcome === 'blocked') break;
  }

  // The facts that decide whether the article's text and its language can be read from the page.
  const translation = s.translation && !s.stopped ? s.translation : null;

  const rated = visits.some((v) => ['read', 'wall', 'could_not_clear'].includes(v.outcome));
  // Every link the feed gave leads to a page that is gone: there was no article to read.
  const gone = !rated && visits.every((v) => v.outcome === 'error' && GONE.test(v.reason ?? ''));
  // A link to a file says nothing about the site while another link says more.
  const first = visits.find((v) => v.reason !== 'not_a_web_page') ?? visits[0];
  return {
    status: rated ? 'rated' : gone ? 'no_articles' : first.outcome,
    ...(!rated && first.reason && { reason: gone ? `article_${first.reason}` : first.reason }),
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
    judged_with: { backend: decider.backend, model: decider.model, fallback_llm: false, by_key: {} },
    rights_reserved: false,
    visits: [],
    translation: null,
    lead: null,
    scores: null,
    findings: [],
  };
  const s = {
    browser, site, agent, decider, result, dir: path.join(options.outDir, fileId(site.id)),
    session: null, ads: null, proxy: null, reserved: false, translation: null, usedLlm: false, stopped: false, asked: 0,
    // The CPU is slowed to a phone's, until a page proves too heavy to be read that way in time.
    throttle: true,
    // Boxes met as the next screen of a consent notice, by the start of their text.
    layers: new Set(),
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
    if (error instanceof ProxyUnavailable || error instanceof KeyRefused) throw error;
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

// What covers the article, and the controls that might clear it.

import { readFileSync } from 'node:fs';
import { classifyButtonTextRegex, hasHeuristicPatterns } from '@duckduckgo/autoconsent/heuristics';

const SCAN = readFileSync(new URL('../inpage/overlays.js', import.meta.url), 'utf8');
const COLS = 8;
const ROWS = 16;
// How long a frame that stands in a layer gets to say what is in it.
const FRAME_MS = 1000;

// Google's card on how a visitor's data is used, and the one on their choice that takes its place, which it
// shows where the law asks for them. The names of their icons come first, in every language.
const DATA_CARD = /^(verified_user\s+gpp_maybe|verified_user\b.*\bIAB TCF|how your data is used)\b/i;
const scan = (frame, arg) => frame.evaluate(`(${SCAN})(${JSON.stringify({ ...arg, card: DATA_CARD.source })})`);

async function gridOver(frame, cols, rows) {
  const { w, h } = await frame.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  const points = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) points.push([((c + 0.5) * w) / cols, ((r + 0.5) * h) / rows]);
  }
  return points;
}

export async function findBlocker(page, article) {
  const top = page.mainFrame();
  const points = await gridOver(top, COLS, ROWS);

  const main = await scan(top, { points, article: article?.selector ?? null, whole: false });
  if (!main) return null;
  const covered = main.covered;
  const largest = main.largest;
  const parts = [{ frame: top, x: 0, y: 0, ...main }];
  // One box must pass the line by itself. A scroll-locked page with a box in the middle blocks
  // reading however small the box is. Asked before any frame is: a page of many ad frames is
  // otherwise asked about each of them at every step of the scroll.
  if (!(largest / points.length > 0.3 || (main.locked && main.centre))) return null;

  for (const frame of page.frames()) {
    if (frame === top) continue;
    // A frame can go away at any moment; one that did is not on screen.
    const part = await (async () => {
      const box = await (await frame.frameElement()).boundingBox();
      if (!box) return null;
      const inside = points.map(([x, y], i) =>
        main.inFrame[i] && x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height);
      const hits = inside.filter(Boolean).length;
      if (!hits) return null;
      // A frame that sits in an overlay of its parent is overlay through and through.
      const under = (flags) => inside.filter((v, i) => v && flags[i]).length * 2 > hits;
      // A frame in the page's own flow, or in a thin bar of it, only fills the room the page gave it:
      // what it shows, however big, covers no text. That room is counted under Ads.
      if (!under(main.kept)) return null;
      const found = await scan(frame, { points: points.map(([x, y]) => [x - box.x, y - box.y]), article: null, whole: true });
      return found ? { frame, x: box.x, y: box.y, ...found } : null;
    })().catch(() => null);
    if (part) parts.push(part);
  }

  const coverage = covered.filter(Boolean).length / points.length;

  const buttons = [];
  const closers = [];
  const corners = [];
  for (const part of parts) {
    part.first = buttons.length;
    for (const [i, b] of part.buttons.entries()) {
      if (b.close) closers.push(buttons.length);
      if (b.corner) corners.push(buttons.length);
      buttons.push({
        index: buttons.length,
        label: b.label,
        role: b.role,
        // Viewport coordinates of the page, whichever frame the control is in.
        box: { top: b.box.top + part.y, bottom: b.box.bottom + part.y, left: b.box.left + part.x, right: b.box.right + part.x },
        frame: part.frame === top ? 'top' : 'iframe',
        href: b.href,
        // Where a touch reaches it: the middle of the box, unless something lies over that.
        at: b.at ? { x: b.at[0] + part.x, y: b.at[1] + part.y } : null,
        // Out of sight in a box that scrolls inside itself: where to find it again, to scroll to it.
        scroll: b.scroll ? { frame: part.frame, i, x: part.x, y: part.y } : null,
      });
    }
  }

  const consent = (await Promise.all(parts.map(consentIn))).find(Boolean);
  const text = parts.map((p) => p.text).filter(Boolean).join(' ').slice(0, 500);
  // One control marked or named as a close. With none, one drawing in the corner of the box.
  const closer = closers.length ? closers : corners;
  const rule_button = consent?.reject ?? (closer.length === 1 ? closer[0] : null);
  return {
    coverage,
    // The share of the screen under the biggest single box.
    largest: largest / points.length,
    locked: main.locked,
    // Top edge of the boxes in the page itself, in its viewport. Null when they are all in frames.
    top: main.top,
    text,
    // One of the page's ads, that says nothing of cookies or consent.
    ad: main.ad && !saysConsent(text),
    frame: !main.text && parts.length > 1 ? 'iframe' : 'top',
    // A platform seen with none of its controls in this box may be a different box: leave it to the model.
    rule_kind: consent && (consent.reject !== null || consent.accept !== null) ? 'consent' : null,
    rule_has_reject: rule_button === null ? null : true,
    buttons,
    rule_button,
    // The platform's own accept control: the way on when no refusal is offered.
    rule_proceed: consent?.accept ?? null,
  };
}

// Everything that floats over the page right now, however small: which layers, and how much of the
// screen they cover together. Ads are told by the last look watchAds(...).boxes() took. `blocked`: findBlocker's box is up, or one was left standing.
export async function findLayers(page, article, blocked) {
  const top = page.mainFrame();
  // Finer than the grid for one big box, most of all down the screen: a wide bar must count for its height.
  const points = await gridOver(top, COLS * 2, ROWS * 4);
  const seen = await scan(top, { points, article: article?.selector ?? null, whole: false, layers: true, blocked });
  if (!seen) return { covered: 0, floating: 0, over: 0, layers: [] };
  const { hits, layers } = seen;

  // What a frame in a layer says, and whether it can be closed from there. A frame that does not answer
  // in time, or holds another one, leaves the second unknown.
  const closes = new Map();
  const framed = layers.filter((l) => l.framed && l.kind !== 'button');
  await Promise.all((framed.length ? page.frames() : []).filter((f) => f.parentFrame() === top).map(async (frame) => {
    let layer;
    const answer = async () => {
      const el = await frame.frameElement();
      const id = await el.evaluate((n) => {
        const { ids } = window[Symbol.for('reading-check.layers')];
        for (; n; n = n.parentElement ?? n.getRootNode().host) if (ids.has(n)) return ids.get(n);
        return null;
      });
      const box = framed.some((l) => l.id === id) && (await el.boundingBox());
      if (!box) return null;
      layer = framed.find((l) => l.id === id);
      return scan(frame, { points: [[box.width / 2, box.height / 2]], article: null, whole: true });
    };
    const part = await Promise.race([answer().catch(() => null), new Promise((resolve) => { setTimeout(resolve, FRAME_MS, null); })]);
    if (!layer) return;
    if (!closes.has(layer)) closes.set(layer, []);
    closes.get(layer).push(part?.buttons.some((b) => b.close) || (part && !part.inFrame[0] ? false : null));
    if (!part) return;
    layer.text = `${layer.text} ${part.text}`.trim().slice(0, 500);
    layer.labels.push(...part.buttons.map((b) => b.label));
  }));
  for (const l of framed) {
    const found = closes.get(l) ?? [null];
    l.close = l.close || found.includes(true) || (found.includes(null) ? null : false);
  }
  for (const l of layers) if (['box', 'bar'].includes(l.kind) && isConsentNotice(l)) l.kind = 'consent';
  // The share of the screen under any of them, each point counted once.
  const under = (...kinds) => hits.filter((i) => i >= 0 && !kinds.includes(layers[i].kind)).length / points.length;
  return {
    covered: under(),
    over: under('bar', 'ad'),
    layers: layers.map(({ labels, framed, ...l }) => l),
  };
}

// The refusals that published consent tools print on their button in the languages autoconsent has no word
// or only one for (klaro 0.7, tarteaucitron 1.40, @c15t/translations 3.2, Complianz, and the labels in
// autoconsent's own rules): Indonesian, Slovak, Czech, Greek, Chinese, Korean, Arabic, Hindi, Bengali,
// Hungarian, Romanian, Vietnamese and Turkish. Read with the accents of the Latin and Greek letters taken off.
const REFUSAL = /\btolak\b|\bodmietnut|\bodmitnout|\bzamitnout|\bneprijima[mt]|απορριψ|απορριπτω|δεν αποδεχομαι|拒[绝絕]|거부|رفض|अस्वीकार|প্রত্যাখ্যান|elutasit|\bresping|\brefuz[ai]|\bnu accept|\btu choi\b|reddet/;
const COOKIES = /cookie|cerez|\bsuti|μπισκοτ|쿠키|ملفات تعريف الارتباط|कुकी|কুকি/;
const plain = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase();
const saysConsent = (text) => hasHeuristicPatterns(text, 'popup') || COOKIES.test(plain(text));

// A notice that offers a refusal is a consent notice the rubric leaves alone.
// shortcut: told by its words and those of its buttons, in the languages of autoconsent and of the list above; in another language it is a box like any other.
function isConsentNotice({ text, labels }) {
  if (DATA_CARD.test(text)) return true;
  if (labels.some((t) => t.length <= 40 && REFUSAL.test(plain(t)))) return saysConsent(text);
  return hasHeuristicPatterns(text, 'popup') && labels.some((t) => classifyButtonTextRegex(t) === 'reject');
}

const RANK = ['button', 'bar', 'box', 'consent', 'ad'];
const higher = (a, b) => (RANK.indexOf(b) > RANK.indexOf(a) ? b : a);
// An ad that loads late, and a bar that turns out to be something to close, are what they became.
// A bar half off the screen, on a page that has moved sideways, is still the bar.
const became = (was, kind, close) => (!close && [kind, was].sort().join() === 'bar,box' ? 'bar' : higher(was, kind));

// The part of the screen the rubric counts at one look. No two layers share a point of it.
// The site's own bars cost nothing by themselves, but what else floats leaves the reader what they leave.
function floatingShare(layers) {
  const more = layers.some((l) => l.kind === 'box' || (l.kind === 'ad' && l.share >= 0.02));
  const free = ['overlay', 'consent', ...(more ? [] : ['bar'])];
  return layers.reduce((sum, l) => (free.includes(l.kind) ? sum : sum + l.share), 0);
}

const area = (r) => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);
// In one place: what the two share is three quarters of what they take together.
const near = (a, b) => {
  const both = area({ left: Math.max(a.left, b.left), right: Math.min(a.right, b.right), top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) });
  return both > 0.75 * (area(a) + area(b) - both);
};
const sameEdge = (a, b) => (Math.abs(a.top - b.top) <= 8 || Math.abs(a.bottom - b.bottom) <= 8) && Math.min(a.right, b.right) > Math.max(a.left, b.left);

// Adds one look to a visit's record, and returns it. A layer is one when it is the same element, or when
// it says the same as one that is gone, or stands in the same place as another: a page that draws its box
// again, or shows notices one after another in one place, has one layer there. An ad slot that fills again
// at another height is one ad. What a layer turns out to be later, it was in the looks before that too.
export function recordLook(record, step, { covered, layers }, at_ms = null) {
  const look = { step, at_ms, covered, floating: 0, layers: layers.map(({ id, kind, share, box, close, ad }) => ({ id, kind, share, box, close, ad })) };
  record.looks.push(look);
  const seen = (ids) => record.looks.flatMap((k) => k.layers).filter((e) => ids.includes(e.id));
  const together = (a, b) => record.looks.some((k) => [a, b].every((ids) => k.layers.some((e) => ids.includes(e.id))));
  // A strip that comes up where a consent notice was is no notice, unless nothing told what stood there.
  const alike = (a, b) => (a.kind === 'consent') === (b.kind === 'consent') || !a.text || !b.text;
  const onePlace = (a, b) => (near(a.box, b.box) && alike(a, b)) || (a.kind === 'ad' && b.kind === 'ad' && sameEdge(a.box, b.box) && !together(a.ids, b.ids));
  for (const { id, kind, share, box, close, text, alone } of layers) {
    const now = { ids: [id], kind, box, text };
    let old = record.layers.find((l) => l.ids.includes(id))
      ?? record.layers.find((l) => (kind !== 'overlay' && onePlace(l, now)) || (text && l.text.slice(0, 80) === text.slice(0, 80) && !together(l.ids, now.ids)));
    if (kind === 'overlay') {
      // A box that covers the article alone is charged for that, and not again for having been smaller first.
      if (alone && old && !old.shrunk_from) {
        // Another box that took turns with it in that place, and shows beside it now, stays a layer of its own.
        const beside = layers.filter((l) => l.id !== id && l.kind !== 'overlay' && old.ids.includes(l.id));
        const ids = beside.map((l) => l.id);
        for (const e of seen(old.ids.filter((i) => !ids.includes(i)))) e.kind = 'overlay';
        const mine = seen(ids).sort((a, b) => b.share - a.share);
        record.layers.splice(record.layers.indexOf(old), 1, ...(mine.length ? [{
          first_seen: record.looks.find((k) => k.layers.some((e) => ids.includes(e.id))).step, ids, kind: mine[0].kind, share: mine[0].share, box: mine[0].box,
          close: mine.some((e) => e.close) || mine[0].close, text: beside[0].text.slice(0, 200),
        }] : []));
      }
      continue;
    }
    const same = old?.ids.includes(id);
    if (!old) {
      old = { first_seen: step, ids: [], kind, share, box, close, text: '' };
      record.layers.push(old);
    }
    if (!same) old.ids.push(id);
    old.close = old.close || close || (old.close === null || close === null ? null : false);
    // An ad that covered the article alone and is still there, smaller, after its close mark was tapped.
    // One folded away to a tab the size of a button is closed.
    const tapped = record.looks.filter((k) => record.taps.some((t) => t.purpose === 'dismiss' && t.step === k.step));
    const big = tapped.flatMap((k) => k.layers).findLast((e) => e.id === id && e.kind === 'overlay' && e.ad && e.share > 0.25);
    if (kind !== 'button' && share >= 0.02 && big?.share > share * 1.2) old.shrunk_from = big.share;
    if (share > old.share) Object.assign(old, { share, box });
    const settled = same ? became(old.kind, kind, old.close) : higher(old.kind, kind);
    if (!old.text || (settled !== old.kind && settled === kind)) old.text = text.slice(0, 200);
    old.kind = settled;
    const mine = seen([id]).filter((e) => e.kind !== 'overlay');
    const own = became(mine[0].kind, kind, old.close);
    for (const e of mine) e.kind = own;
    if (settled === 'consent') for (const e of seen(old.ids)) if (e.kind !== 'overlay') e.kind = 'consent';
    // One that slid into the place of another.
    const twin = record.layers.find((l) => l !== old && onePlace(l, old));
    if (!twin) continue;
    twin.ids.push(...old.ids);
    twin.close ||= old.close;
    if (higher(twin.kind, old.kind) !== twin.kind) Object.assign(twin, { kind: old.kind, text: old.text });
    record.layers.splice(record.layers.indexOf(old), 1);
  }
  for (const k of record.looks) k.floating = floatingShare(k.layers);
  return look;
}

export async function tapButton(page, blocker, index) {
  const { box, scroll } = blocker.buttons[index];
  let { at } = blocker.buttons[index];
  if (scroll) {
    // The reader scrolls the box until the control shows.
    const shown = await scroll.frame.evaluate((i) => {
      const el = window[Symbol.for('reading-check.buttons')]?.[i];
      if (!el?.isConnected) return null;
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, scroll.i).catch(() => null);
    if (shown) at = { x: shown.x + scroll.x, y: shown.y + scroll.y };
    await page.waitForTimeout(300);
  }
  await page.touchscreen.tap(at?.x ?? (box.left + box.right) / 2, at?.y ?? (box.top + box.bottom) / 2);
  const quiet = () => new Promise((resolve) => {
    let idle = setTimeout(resolve, 500);
    new MutationObserver(() => {
      clearTimeout(idle);
      idle = setTimeout(resolve, 500);
    }).observe(document, { subtree: true, childList: true, attributes: true });
    setTimeout(resolve, 3000);
  });
  // A tap that navigates ends the wait early: the new document is then the settled page.
  await page.evaluate(quiet).catch(() => page.waitForLoadState('domcontentloaded').catch(() => {}));
}

// Consent platforms, recognised by running @duckduckgo/autoconsent's own engine in detect-only mode.

let autoconsent;
function loadAutoconsent() {
  const main = import.meta.resolve('@duckduckgo/autoconsent');
  return (autoconsent ??= {
    engine: readFileSync(new URL('autoconsent.playwright.js', main), 'utf8'),
    rules: JSON.parse(readFileSync(new URL('../rules/rules.json', main), 'utf8')).autoconsent,
  });
}

const SLOT = 'reading-check.consent';
// Platforms the engine knows in code, with no written rule: the controls its code taps.
const BUILT_IN = [
  { name: 'Onetrust', optIn: [{ click: '#onetrust-accept-btn-handler' }], optOut: [{ click: '#onetrust-reject-all-handler' }] },
  {
    name: 'Cybotcookiebot',
    optIn: [{ if: { visible: '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll' }, then: [{ click: '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll' }], else: [{ click: '#CybotCookiebotDialogBodyButtonAccept' }] }],
    optOut: [{ if: { visible: '#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll' }, then: [{ click: '#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll' }], else: [{ click: '#CybotCookiebotDialogBodyButtonDecline' }] }],
  },
];

async function consentIn(part) {
  const { engine, rules } = loadAutoconsent();
  const { frame } = part;
  const url = frame.url();
  const mine = rules.filter((r) => {
    const pattern = r.runContext?.urlPattern;
    try { return !pattern || new RegExp(pattern).test(url); } catch { return false; }
  });
  try {
    await frame.evaluate(listen, { slot: SLOT, rules: mine, builtIn: BUILT_IN });
    await frame.evaluate(engine);
    const found = await frame.evaluate(settle, SLOT);
    if (!found) return null;
    const at = (index) => (index === null ? null : part.first + index);
    return { cmp: found.cmp, reject: at(found.reject), accept: at(found.accept) };
  } catch {
    return null;
  }
}

// In the page: stand in for the extension's background script, and never let the engine act.
function listen({ slot, rules, builtIn }) {
  const quiet = { lifecycle: false, rulesteps: false, detectionsteps: false, evals: false, errors: false, messages: false, waits: false };
  const config = {
    enabled: true, autoAction: null, enablePrehide: false, detectRetries: 0, isMainWorld: true,
    enableHeuristicDetection: false, heuristicMode: 'off', logs: quiet,
  };
  const done = new Promise((resolve) => {
    setTimeout(resolve, 2000, null);
    window.autoconsentSendMessage = async (m) => {
      if (m.type === 'init') {
        // The engine sends this from its constructor, before it can receive.
        setTimeout(() => window.autoconsentReceiveMessage?.({ type: 'initResp', config, rules: { autoconsent: rules } }));
      }
      if (m.type === 'popupFound') resolve(m.cmp);
      if (m.type === 'report' && m.state.lifecycle === 'nothingDetected') resolve(null);
    };
  });
  window[Symbol.for(slot)] = { rules: [...rules, ...builtIn], done };
}

// In the page: the platform found, and its reject and accept controls when one tap on this screen does it.
async function settle(slot) {
  const { rules, done } = window[Symbol.for(slot)];
  const cmp = await done;
  delete window[Symbol.for(slot)];
  delete window.autoconsentSendMessage;
  delete window.autoconsentReceiveMessage;
  delete window.autoconsentHeuristics;
  if (!cmp) return null;

  const clicks = [];
  const walk = (steps) => {
    for (const step of steps ?? []) {
      if (step.if) {
        const sel = step.if.exists ?? step.if.visible;
        const el = typeof sel === 'string' ? document.querySelector(sel) : undefined;
        if (el === undefined) clicks.push(null);
        else walk((step.if.exists ? el : el?.checkVisibility()) ? step.then : step.else);
      } else if ('click' in step || 'waitForThenClick' in step) {
        clicks.push(step.click ?? step.waitForThenClick);
      } else if (!('wait' in step || 'waitFor' in step || 'waitForVisible' in step)) {
        clicks.push(null);
      }
    }
  };
  // The control in the overlay that a rule's steps tap, when they are one tap.
  const one = (steps) => {
    clicks.length = 0;
    try {
      walk(steps);
      if (clicks.length !== 1 || typeof clicks[0] !== 'string') return null;
      const el = document.querySelector(clicks[0]);
      const at = (window[Symbol.for('reading-check.buttons')] ?? []).findIndex((b) => el && (b === el || b.contains(el) || el.contains(b)));
      return at >= 0 ? at : null;
    } catch {
      return null;
    }
  };
  const rule = rules.find((r) => r.name === cmp);
  return { cmp, reject: one(rule?.optOut), accept: one(rule?.optIn) };
}

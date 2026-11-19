// What covers the article, and the controls that might clear it.

import { readFileSync } from 'node:fs';

const SCAN = readFileSync(new URL('../inpage/overlays.js', import.meta.url), 'utf8');
const COLS = 8;
const ROWS = 16;

const scan = (frame, arg) => frame.evaluate(`(${SCAN})(${JSON.stringify(arg)})`);

export async function findBlocker(page, article) {
  const top = page.mainFrame();
  const { w, h } = await top.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  const points = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) points.push([((c + 0.5) * w) / COLS, ((r + 0.5) * h) / ROWS]);
  }

  const main = await scan(top, { points, article: article?.selector ?? null, whole: false });
  if (!main) return null;
  const covered = [...main.covered];
  let largest = main.largest;
  const parts = [{ frame: top, x: 0, y: 0, ...main }];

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
      const whole = under(main.kept);
      // In a thin bar of its parent the frame is that bar's content, not an overlay of its own.
      if (!whole && under(main.covered)) return null;
      const found = await scan(frame, { points: points.map(([x, y]) => [x - box.x, y - box.y]), article: null, whole });
      if (!found) return null;
      let any = whole;
      if (!whole) {
        found.covered.forEach((v, i) => {
          if (v && inside[i]) any = covered[i] = true;
        });
        largest = Math.max(largest, found.largest);
      }
      return any ? { frame, x: box.x, y: box.y, ...found } : null;
    })().catch(() => null);
    if (part) parts.push(part);
  }

  const coverage = covered.filter(Boolean).length / points.length;
  // One box must pass the line by itself. A scroll-locked page with a box in the middle blocks
  // reading however small the box is.
  if (!(largest / points.length > 0.3 || (main.locked && main.centre))) return null;

  const buttons = [];
  const closers = [];
  for (const part of parts) {
    part.first = buttons.length;
    for (const b of part.buttons) {
      if (b.close) closers.push(buttons.length);
      buttons.push({
        index: buttons.length,
        label: b.label,
        role: b.role,
        // Viewport coordinates of the page, whichever frame the control is in.
        box: { top: b.box.top + part.y, bottom: b.box.bottom + part.y, left: b.box.left + part.x, right: b.box.right + part.x },
        frame: part.frame === top ? 'top' : 'iframe',
        href: b.href,
      });
    }
  }

  const consent = (await Promise.all(parts.map(consentIn))).find(Boolean);
  const rule_button = consent?.reject ?? (closers.length === 1 ? closers[0] : null);
  return {
    coverage,
    // The share of the screen under the biggest single box.
    largest: largest / points.length,
    locked: main.locked,
    // Top edge of the boxes in the page itself, in its viewport. Null when they are all in frames.
    top: main.top,
    text: parts.map((p) => p.text).filter(Boolean).join(' ').slice(0, 500),
    frame: !main.text && parts.length > 1 ? 'iframe' : 'top',
    // A platform seen with no one-tap reject on this screen may be a different box: leave it to the model.
    rule_kind: consent && consent.reject !== null ? 'consent' : null,
    rule_has_reject: rule_button === null ? null : true,
    buttons,
    rule_button,
  };
}

export async function tapButton(page, blocker, index) {
  const { box } = blocker.buttons[index];
  await page.touchscreen.tap((box.left + box.right) / 2, (box.top + box.bottom) / 2);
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

async function consentIn(part) {
  const { engine, rules } = loadAutoconsent();
  const { frame } = part;
  const url = frame.url();
  const mine = rules.filter((r) => {
    const pattern = r.runContext?.urlPattern;
    try { return !pattern || new RegExp(pattern).test(url); } catch { return false; }
  });
  try {
    await frame.evaluate(listen, { slot: SLOT, rules: mine });
    await frame.evaluate(engine);
    const found = await frame.evaluate(settle, SLOT);
    if (!found) return null;
    return { cmp: found.cmp, reject: found.reject === null ? null : part.first + found.reject };
  } catch {
    return null;
  }
}

// In the page: stand in for the extension's background script, and never let the engine act.
function listen({ slot, rules }) {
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
  window[Symbol.for(slot)] = { rules, done };
}

// In the page: the platform found, and its reject control when one tap on this screen does it.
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
  let reject = null;
  try {
    walk(rules.find((r) => r.name === cmp)?.optOut);
    if (clicks.length === 1 && typeof clicks[0] === 'string') {
      const el = document.querySelector(clicks[0]);
      const at = (window[Symbol.for('reading-check.buttons')] ?? []).findIndex((b) => el && (b === el || b.contains(el) || el.contains(b)));
      if (at >= 0) reject = at;
    }
  } catch {}
  return { cmp, reject };
}

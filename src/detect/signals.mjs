// Reads what src/inpage/init.js recorded on the page.

const read = (frame) => frame.evaluate(() => window.__readingCheck ?? null).catch(() => null);

export async function nativeAsks(page) {
  const all = await Promise.all(page.frames().map(read));
  return {
    notification: all.some((s) => s?.notification),
    install: all.some((s) => s?.install),
  };
}

export async function readSpeed(page) {
  const s = await read(page.mainFrame());
  return {
    lcp_ms: s?.lcp ?? null,
    cls: s?.cls ?? null,
    tap_response_ms: s?.tap ?? null,
    throttled: false,
  };
}

const seen = new WeakMap();

// Call once before the action under test, so the next call reports only what that action did.
export async function openedElsewhere(page) {
  const s = await read(page.mainFrame());
  const last = seen.get(page);
  const now = { doc: s?.doc, opens: s?.opens ?? 0, navs: s?.navs ?? 0, tabs: page.context().pages().length };
  seen.set(page, now);
  const same = last?.doc === now.doc;
  return {
    // The tab count also catches a link with target=_blank, which never calls window.open.
    new_tab: now.opens > (same ? last.opens : 0) || (!!last && now.tabs > last.tabs),
    // A document that is gone took its count with it, so a new one reached from a page counts too.
    navigated: now.navs > (same ? last.navs : 0) || (!!last && !same && !!s?.referred),
  };
}

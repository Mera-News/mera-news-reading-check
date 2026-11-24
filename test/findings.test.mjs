import { test } from 'node:test';
import assert from 'node:assert/strict';
import { score } from '../src/score.mjs';
import { findings, FINDING_KEYS } from '../src/findings.mjs';
import { visit, trans, site, blocker } from './score.test.mjs';

const run = (r) => findings(r, score(r).scores);

test('a clean site has no findings', () => assert.deepEqual(run(site()), []));

test('sentences carry facts', () => {
  const v = visit({ blockers: [blocker({ taps_to_clear: 2 })], ads: { ...visit().ads, density: 0.45 } });
  const texts = run(site([v])).map((f) => f.text);
  assert.ok(texts.includes('A box covers the article as soon as the page opens, and it takes 2 taps to close.'));
  assert.ok(texts.includes("Ads take up 45% of the article's length."));
});

test('ordered by points lost, capped at 6, each with a guide link', () => {
  const s = visit().structure;
  const v = visit({
    blockers: [blocker()],
    native_asks: { notification: true, install: true },
    body_tap: { new_tab: true, navigated: false, overlay: false },
    ads: { ...visit().ads, density: 0.4, sticky_max_share: 0.4, autoplay_sound: true, docking_video: true },
    paywall: { ...visit().paywall, level: 'signup' },
    structure: { ...s, first_paragraph_screens: 2, interruptions: 5, sideways_scroll: true, small_text: 1, body_font_px: 12 },
  });
  const f = run(site([v], trans({ notranslate: true })));
  assert.equal(f.length, 6);
  assert.equal(f[0].key, 'notranslate');
  assert.equal(f[1].key, 'paywall_signup');
  for (const x of f) assert.match(x.guide, /^https:\/\/mera\.news\/docs\/guide\/(popups-and-consent|ads|paywalls|page-structure)$/);
  assert.equal(f.find((x) => x.criterion === 'ads')?.guide, 'https://mera.news/docs/guide/ads');
});

test('sentences have no em dashes and never mention reader mode', () => {
  const v = visit({ blockers: [blocker({ returned: true })], ads: { ...visit().ads, density: 0.9, autoplay_sound: true } });
  for (const f of run(site([v], trans({ selection_blocked: true })))) assert.doesNotMatch(f.text, /[—–]|reader mode|drop ads/i);
});

test('a criterion that was not rated gives no findings', () => {
  const v = visit({ ads: { ...visit().ads, served: false, density: 0.9 } });
  assert.deepEqual(run(site([v])), []);
});

test('every finding key is listed in FINDING_KEYS and carries exactly the values listed', () => {
  const v0 = visit();
  const st = (o) => visit({ structure: { ...v0.structure, ...o } });
  const pay = (level) => visit({ paywall: { ...v0.paywall, level } });
  const scenarios = [
    site([visit({ blockers: [blocker({ taps_to_clear: 2, returned: true })], native_asks: { notification: true, install: true }, body_tap: { new_tab: true, navigated: false, overlay: false } })]),
    site([visit({ blockers: [blocker({ trigger: 'scroll' }), blocker({ trigger: 'idle' })] })]),
    site([visit({ blockers: [blocker({ kind: 'ad_gate', ad_wait_ms: 31_400 })] })]),
    site([visit({ outcome: 'could_not_clear', blockers: [blocker({ cleared: false, taps_to_clear: null })] })]),
    site([visit({ ads: { ...v0.ads, density: 0.4, sticky_max_share: 0.4, autoplay_sound: true, docking_video: true } })]),
    ...['metered', 'signup', 'lead_in', 'hard'].map((l) => site([pay(l)])),
    site([st({ first_paragraph_screens: 1.7, article_screens: 2, scroll_screens: 10, interruptions: 5, continue_buttons: 1, pages: 3, end_unclear: 2 })]),
    site([st({ article_screens: 2.4, scroll_screens: 5, sideways_scroll: true, sideways_scroll_320: true, body_font_px: 15, contrast_failures: 2, small_targets: 9 })]),
    site([v0], trans({ notranslate: true, lang_declared: null, text_as_image_share: 0.54, selection_blocked: true, pass: { ran: true, target: 'hi', translated: false } })),
    site([v0], trans({ lang_matches: false })),
    site([v0], trans({ pass: { ran: true, target: 'en', translated: false, left: true }, in_page: { ran: true, target: 'en', translated: false }, apple: { source: 'kn', target: 'en', supported: false } })),
  ];
  const seen = new Set();
  for (const r of scenarios) {
    for (const f of run(r)) {
      seen.add(f.key);
      assert.ok(f.key in FINDING_KEYS, f.key);
      assert.deepEqual(Object.keys(f.values).sort(), [...FINDING_KEYS[f.key]].sort(), f.key);
    }
  }
  assert.deepEqual([...seen].sort(), Object.keys(FINDING_KEYS).sort());
});

test('values hold the numbers the sentence was built from', () => {
  const byKey = (r) => Object.fromEntries(run(r).map((f) => [f.key, f.values]));
  const v = visit({ ads: { ...visit().ads, density: 0.54 }, structure: { ...visit().structure, first_paragraph_screens: 1.7, body_font_px: 15 } });
  assert.deepEqual(byKey(site([v])), { ad_density: { percent: 54 }, first_paragraph_far: { screens: 1.7 }, small_text: { px: 15 } });
});

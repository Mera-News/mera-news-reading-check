import { test } from 'node:test';
import assert from 'node:assert/strict';
import { score } from '../src/score.mjs';
import { findings } from '../src/findings.mjs';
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

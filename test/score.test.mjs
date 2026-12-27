import { test } from 'node:test';
import assert from 'node:assert/strict';
import { score, DEDUCTIONS } from '../src/score.mjs';

export const share = { article: 0.5, ads: 0.1, overlay: 0, chrome: 0.2 };
export const visit = (over = {}) => ({
  url: 'https://x.test/a', final_url: 'https://x.test/a', http_status: 200, headline: 'H', outcome: 'read',
  taps_to_read: 0, taps: [], first_screen: { at_2s: share, at_6s: share, headline_visible: true }, blockers: [],
  body_tap: { new_tab: false, navigated: false, overlay: false }, native_asks: { notification: false, install: false },
  ads: { declared_slots: 4, filled_slots: 4, served: true, article_height_px: 4000, ad_height_in_article_px: 0, density: 0,
    sticky_max_share: 0, autoplay_sound: false, docking_video: false },
  paywall: { level: 'none', level_by: 'rule', markup_free: null, visible_chars: 3000, expected_chars: null },
  structure: { first_paragraph_screens: 0.5, article_screens: 4, scroll_screens: 5, interruptions: 0, continue_buttons: 0, pages: 1,
    end_unclear: 0, sideways_scroll: false, sideways_scroll_320: false, body_font_px: 18, contrast_failures: 0, small_targets: 0 },
  speed: null, shots: [], low_confidence: [], ...over,
});
export const trans = (over = {}) => ({
  notranslate: false, lang_declared: 'en', lang_detected: 'eng', lang_matches: true, text_as_image_share: 0, ...over,
});
export const site = (visits = [visit()], translation = trans()) => ({ status: 'rated', visits, translation });
export const blocker = (over = {}) => ({
  step: 'blocked_1', trigger: 'load', kind: 'newsletter', kind_by: 'rule', kind_confidence: 1, coverage: 0.6, text: '', frame: 'top',
  has_reject: false, compliant_consent: false, taps_to_clear: 1, cleared: true, returned: false, ...over,
});
export const layer = (over = {}) => ({ first_seen: 'arrive_6s', kind: 'box', share: 0.06, box: { top: 0, bottom: 50, left: 0, right: 412 }, close: true, text: '', ...over });
const look = (floating, covered = floating) => ({ step: 'linger', covered, floating });
const withAds = (o) => (v) => ({ ...v, ads: { ...v.ads, ...o } });
const withStruct = (o) => (v) => ({ ...v, structure: { ...v.structure, ...o } });
const withPay = (level) => (v) => ({ ...v, paywall: { ...v.paywall, level } });

// [key, visit change, translation change, points lost]
const rows = [
  ['overlay_at_load', (v) => ({ ...v, blockers: [blocker()] }), null, 35],
  ['overlay_on_scroll', (v) => ({ ...v, blockers: [blocker({ trigger: 'scroll' })] }), null, 30],
  ['overlay_on_idle', (v) => ({ ...v, blockers: [blocker({ trigger: 'idle' })] }), null, 25],
  ['overlay_many_taps', (v) => ({ ...v, blockers: [blocker({ taps_to_clear: 2 })] }), null, 50],
  ['overlay_returned', (v) => ({ ...v, blockers: [blocker({ returned: true })] }), null, 50],
  ['overlay_ad_gate', (v) => ({ ...v, blockers: [blocker({ kind: 'ad_gate', trigger: 'idle', ad_wait_ms: 31_000 })] }), null, 70],
  ['layers_cover', (v) => ({ ...v, looks: [look(0.05), look(0.31), look(0.2)] }), null, 30],
  ['layers_many', (v) => ({ ...v, layers: [layer(), layer()] }), null, 15],
  ['layers_many', (v) => ({ ...v, layers: Array.from({ length: 6 }, () => layer()) }), null, 45],
  ['body_tap_opened', (v) => ({ ...v, body_tap: { new_tab: true, navigated: false, overlay: false } }), null, 40],
  ['notification_ask', (v) => ({ ...v, native_asks: { notification: true, install: false } }), null, 15],
  ['install_prompt', (v) => ({ ...v, native_asks: { notification: false, install: true } }), null, 10],
  ['sticky_ad', withAds({ sticky_max_share: 0.4 }), null, 30],
  ['autoplay_sound', withAds({ autoplay_sound: true }), null, 30],
  ['docking_video', withAds({ docking_video: true }), null, 15],
  ['paywall_metered', withPay('metered'), null, 10],
  ['paywall_signup', withPay('signup'), null, 50],
  ['paywall_lead_in', withPay('lead_in'), null, 80],
  ['paywall_hard', withPay('hard'), null, 100],
  ['first_paragraph_far', withStruct({ first_paragraph_screens: 1.6 }), null, 20],
  ['article_under_half', withStruct({ article_screens: 2 }), null, 20],
  ['article_under_third', withStruct({ article_screens: 1.5 }), null, 35],
  ['interrupted', withStruct({ interruptions: 4 }), null, 10],
  ['continue_button', withStruct({ continue_buttons: 3 }), null, 20],
  ['split_pages', withStruct({ pages: 2 }), null, 10],
  ['end_unclear', withStruct({ end_unclear: 3 }), null, 15],
  ['sideways_scroll', withStruct({ sideways_scroll: true }), null, 15],
  ['sideways_scroll_320', withStruct({ sideways_scroll_320: true }), null, 5],
  ['small_text', withStruct({ body_font_px: 15 }), null, 10],
  ['small_text', withStruct({ body_font_px: 13 }), null, 20],
  ['low_contrast', withStruct({ contrast_failures: 2 }), null, 10],
  ['small_targets', withStruct({ small_targets: 6 }), null, 5],
  ['notranslate', null, { notranslate: true }, 60],
  ['lang_missing', null, { lang_declared: null, lang_matches: null }, 15],
  ['lang_wrong', null, { lang_matches: false }, 15],
  ['text_as_images', null, { text_as_image_share: 0.3 }, 30],
];

for (const [key, fv, ft, pts] of rows) {
  test(`${key} costs ${pts}`, () => {
    const { scores } = score(site([fv ? fv(visit()) : visit()], ft ? trans(ft) : trans()));
    const c = scores.criteria[DEDUCTIONS[key].criterion];
    assert.ok(c.deductions.includes(key));
    assert.equal(c.score, Math.max(0, 100 - pts));
  });
}

test('one small box, the site\'s own bars, buttons and a notice that can be refused cost nothing, and neither does one ad', () => {
  const popups = (layers) => score(site([visit({ looks: [look(0.3, 0.5)], layers })])).scores.criteria.popups;
  const own = ['bar', 'bar', 'button', 'consent'].map((kind) => layer({ kind }));
  assert.deepEqual(popups([...own, layer()]), { score: 100, deductions: [] });
  assert.deepEqual(popups([...own, layer({ kind: 'ad' })]), { score: 100, deductions: [] });
});

test('a floating ad is one more box, unless it is a folded tab or was charged as an overlay already', () => {
  const popups = (...ads) => score(site([visit({ layers: [layer(), ...ads.map((a) => layer({ kind: 'ad', ...a }))] })])).scores.criteria.popups.score;
  assert.equal(popups({}), 85);
  assert.equal(popups({ close: false }, {}), 70);
  assert.equal(popups({ share: 0.006 }), 100);
  assert.equal(popups({ shrunk_from: 0.45 }), 85);
});

test('a stored result from an earlier rubric loses nothing for the translator checks it carries', () => {
  const old = trans({
    selection_blocked: true,
    pass: { ran: true, target: 'hi', translated: false },
    in_page: { ran: true, target: 'hi', translated: false },
    apple: { source: 'kn', target: 'en', supported: false },
  });
  const { scores } = score(site([visit()], old));
  assert.equal(scores.rubric_version, 7);
  assert.deepEqual(scores.criteria.translation, { score: 100, deductions: [] });
});

test('a clean site scores 100', () => {
  const { scores, lead } = score(site());
  assert.equal(scores.overall, 100);
  assert.equal(scores.capped, false);
  assert.equal(lead.taps_to_read, 0);
});

test('ad density line at 0.30, 0.45 and 0.60', () => {
  const s = (d) => score(site([withAds({ density: d })(visit())])).scores.criteria.ads.score;
  assert.deepEqual([s(0.3), s(0.45), s(0.6), s(0.8)], [100, 50, 0, 0]);
});

test('a compliant consent notice costs nothing', () => {
  const b = blocker({ kind: 'consent', has_reject: true, compliant_consent: true, taps_to_clear: 3 });
  assert.equal(score(site([visit({ blockers: [b] })])).scores.criteria.popups.score, 100);
});

test('a box that could not be closed is scored whoever judged it, and paywall is not rated', () => {
  for (const judge of [{}, { kind_by: 'decision', kind_confidence: 0.2 }, { kind_by: 'rule', kind_confidence: 0 }]) {
    const stuck = visit({ outcome: 'could_not_clear', taps_to_read: null, blockers: [blocker({ cleared: false, taps_to_clear: null, ...judge })] });
    const { scores } = score(site([stuck, stuck]));
    assert.deepEqual(scores.criteria.popups, { score: 50, deductions: ['overlay_at_load', 'overlay_many_taps'] });
    assert.equal(scores.criteria.paywall.not_rated, 'could_not_clear');
    assert.equal(scores.capped, true);
    assert.ok(scores.overall <= 40);
  }
  const lone = visit({ outcome: 'could_not_clear', taps_to_read: null, blockers: [] });
  assert.equal(score(site([lone])).scores.criteria.popups.not_rated, 'could_not_clear');
});

test('ads_not_served is not rated and does not lower the overall', () => {
  const quiet = visit({ ads: { ...visit().ads, served: false, density: 0.9 } });
  const r = score(site([quiet])).scores;
  assert.equal(r.criteria.ads.not_rated, 'ads_not_served');
  assert.equal(r.overall, 100);
});

test('blocked visits are not rated for anything', () => {
  const { scores } = score(site([visit({ outcome: 'blocked' })], null));
  for (const c of ['popups', 'ads', 'paywall', 'structure']) assert.equal(scores.criteria[c].score, null);
  assert.equal(scores.criteria.translation.not_rated, 'no_translation');
  assert.equal(scores.overall, null);
});

test('only rated visits are averaged', () => {
  const bad = visit({ blockers: [blocker()] });
  assert.equal(score(site([bad, visit(), visit({ outcome: 'error' })])).scores.criteria.popups.score, 83);
});

test('weights rescale when a criterion is not rated', () => {
  const { scores } = score(site([withPay('hard')(visit()), visit()], null));
  // popups 100 (25), ads 100 (20), paywall 50 (20), structure 100 (20); translation missing
  assert.equal(scores.overall, Math.round((100 * 25 + 100 * 20 + 50 * 20 + 100 * 20) / 85));
});

test('Pop-ups alone is enough for an overall', () => {
  const v = visit({ ads: { ...visit().ads, served: false }, structure: null, paywall: null });
  const { scores } = score(site([v], null));
  const unopened = visit({ outcome: 'could_not_clear', paywall: null, structure: null });
  assert.equal(score(site([unopened], null)).scores.overall, null);
  assert.equal(scores.overall, 100);
  assert.equal(scores.capped, false);
});

test('the cap applies on 2 of 3 visits and not on 1', () => {
  const hit = () => visit({ blockers: [blocker({ taps_to_clear: 2 })] });
  const two = score(site([hit(), hit(), visit()])).scores;
  assert.equal(two.overall, 40);
  assert.equal(two.capped, true);
  const one = score(site([hit(), visit(), visit()])).scores;
  assert.equal(one.capped, false);
  assert.ok(one.overall > 40);
  const wall = () => visit({ outcome: 'wall', taps_to_read: null, ...{ paywall: { ...visit().paywall, level: 'hard' } } });
  assert.equal(score(site([wall(), wall()])).scores.capped, true);
});

test('a site whose Pop-ups score is under 50 is capped at 40 too', () => {
  const asks = (install) => score(site([visit({ blockers: [blocker()], native_asks: { notification: true, install } })])).scores;
  const low = asks(true);
  assert.deepEqual([low.criteria.popups.score, low.overall, low.capped], [40, 40, true]);
  const fifty = asks(false);
  assert.deepEqual([fifty.criteria.popups.score, fifty.overall, fifty.capped], [50, 88, false]);
  // One number, however low Pop-ups is.
  const worst = score(site([visit({ blockers: [blocker(), blocker({ trigger: 'scroll' }), blocker({ trigger: 'idle', returned: true })] })])).scores;
  assert.deepEqual([worst.criteria.popups.score, worst.overall], [0, 40]);
});

test('a box passed by watching its ad costs more than any box that closes, and is not a box that blocks', () => {
  const worstClosable = score(site([visit({ blockers: [blocker({ taps_to_clear: 3, returned: true })] })])).scores.criteria.popups.score;
  const gate = () => visit({ blockers: [blocker({ kind: 'ad_gate', trigger: 'idle', taps_to_clear: 2, ad_wait_ms: 31_000 })] });
  const { scores } = score(site([gate(), gate()]));
  assert.ok(scores.criteria.popups.score < worstClosable);
  assert.deepEqual(scores.criteria.popups.deductions, ['overlay_on_idle', 'overlay_ad_gate']);
  assert.equal(score(site([gate(), gate(), visit(), visit()])).scores.capped, false);
  // Closed by a close mark of its own, with no ad watched, it is a box like any other.
  const shut = visit({ blockers: [blocker({ kind: 'ad_gate' })] });
  assert.deepEqual(score(site([shut])).scores.criteria.popups.deductions, ['overlay_at_load']);
});

const adOver = (over = {}, share = 0.5, ad = true) => visit({
  blockers: [blocker({ kind: 'ad', coverage: share, ...over })],
  looks: [{ step: 'blocked_1', covered: share, floating: 0, layers: [{ id: 'a', kind: 'overlay', share, ad }] }],
});

test('a large ad there on opening costs 45 under Ads on top of its box, and lands a site with no other fault 18 points lower', () => {
  const both = score(site([adOver(), adOver()])).scores;
  assert.deepEqual([both.criteria.popups.score, both.criteria.ads.score, both.overall, both.capped], [65, 55, 82, false]);
  assert.deepEqual(both.criteria.ads.deductions, ['ad_on_opening']);
  // On one of two articles it is half of that.
  assert.equal(score(site([adOver(), visit()])).scores.overall, 91);
  // It takes the place of the row for a sticky ad: one ad has one row under Ads.
  assert.equal(score(site([withAds({ sticky_max_share: 0.5 })(adOver())])).scores.criteria.ads.score, 55);
});

test('only an overlay that is an ad and was there at load is a large ad on opening', () => {
  const ads = (v) => score(site([v])).scores.criteria.ads.score;
  assert.equal(ads(adOver({ trigger: 'scroll' })), 100);
  // Frames the ad lists know also carry notices, walls and lists of more stories.
  for (const kind of ['consent', 'paywall', 'newsletter', 'other']) assert.equal(ads(adOver({ kind })), 100);
  // An ad for an app is read as either.
  assert.equal(ads(adOver({ kind: 'app_prompt' })), 55);
  // The publisher's own offer, which no ad list knows.
  assert.equal(ads(adOver({}, 0.5, false)), 100);
  assert.equal(ads(visit({ blockers: [blocker({ kind: 'ad' })] })), 100);
});

test('a site whose every article opens on a large ad is rated for that ad, and only for it, however few of its slots were filled', () => {
  const few = withAds({ served: false, density: 0.6, sticky_max_share: 0.5 });
  assert.deepEqual(score(site([few(adOver()), few(adOver())])).scores.criteria.ads, { score: 55, deductions: ['ad_on_opening'] });
  assert.equal(score(site([few(adOver()), few(visit())])).scores.criteria.ads.score, null);
  assert.equal(score(site([few(visit()), few(visit())])).scores.criteria.ads.score, null);
});

test('a non-rated status gives null scores and lead', () => {
  assert.deepEqual(score({ status: 'blocked', visits: [], translation: null }), { scores: null, lead: null });
});

test('lead takes the highest taps and means the rest', () => {
  const b = visit({ taps_to_read: 3, first_screen: { at_2s: share, at_6s: { ...share, article: 0.7 }, headline_visible: true } });
  const { lead } = score(site([visit({ taps_to_read: 1 }), b]));
  assert.equal(lead.taps_to_read, 3);
  assert.ok(Math.abs(lead.first_screen.article - 0.6) < 1e-9);
  assert.deepEqual(lead.scroll_cost, { scroll_screens: 5, article_screens: 4 });
});

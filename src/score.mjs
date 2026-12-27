// Facts to scores, exactly as RUBRIC.md says. Pure: no I/O.
export const RUBRIC_VERSION = 7;

const D = (criterion, points, label) => ({ criterion, points, label });
export const DEDUCTIONS = {
  overlay_at_load: D('popups', 35, 'Overlay there at load'),
  overlay_on_scroll: D('popups', 30, 'Overlay appeared on scroll'),
  overlay_on_idle: D('popups', 25, 'Overlay appeared while idle'),
  overlay_many_taps: D('popups', 15, 'Overlay took more than one tap to clear'),
  overlay_returned: D('popups', 15, 'Overlay came back after being cleared'),
  overlay_ad_gate: D('popups', 45, 'Overlay let the reader on only after an ad'),
  layers_cover: D('popups', 30, 'What floats and the site\'s own bars together cover more than 30% of the screen'),
  layers_many: D('popups', 45, 'More than one floating box or ad'),
  body_tap_opened: D('popups', 40, 'Tapping article text opened something'),
  notification_ask: D('popups', 15, 'Asked for notification permission'),
  install_prompt: D('popups', 10, 'App install prompt'),
  ad_density: D('ads', 100, 'Ad density above 30% of the article'),
  ad_on_opening: D('ads', 45, 'A large ad covers the article on opening'),
  sticky_ad: D('ads', 30, 'Sticky ad covers more than 30% of the screen'),
  autoplay_sound: D('ads', 30, 'Video plays with sound'),
  docking_video: D('ads', 15, 'Video follows the reader'),
  paywall_metered: D('paywall', 10, 'Free articles are limited'),
  paywall_signup: D('paywall', 50, 'Article only after a free sign-up'),
  paywall_lead_in: D('paywall', 80, 'Opening lines, then a wall'),
  paywall_hard: D('paywall', 100, 'A wall and nothing else'),
  first_paragraph_far: D('structure', 20, 'First paragraph more than 1.5 screens down'),
  article_under_half: D('structure', 20, 'Less than half of the scroll is article'),
  article_under_third: D('structure', 35, 'Less than a third of the scroll is article'),
  interrupted: D('structure', 10, 'Article interrupted more than 3 times'),
  continue_button: D('structure', 20, 'Continue reading button hides text'),
  split_pages: D('structure', 10, 'Article split over several pages'),
  end_unclear: D('structure', 20, 'Where the article ends is unclear'),
  sideways_scroll: D('structure', 15, 'Page scrolls sideways at phone width'),
  sideways_scroll_320: D('structure', 5, 'Page scrolls sideways at 320 px'),
  small_text: D('structure', 20, 'Body text smaller than 16 px'),
  low_contrast: D('structure', 10, 'Body text fails contrast'),
  small_targets: D('structure', 5, 'More than 5 tap targets too small'),
  notranslate: D('translation', 60, 'Marked not to be translated'),
  lang_missing: D('translation', 15, 'Language not declared'),
  lang_wrong: D('translation', 15, 'Declared language is wrong'),
  text_as_images: D('translation', 30, 'More than 20% of the text is images'),
};

export const WEIGHTS = { popups: 25, ads: 20, paywall: 20, structure: 20, translation: 15 };
const CRITERIA = Object.keys(WEIGHTS);

// A box the reader got past by watching the ad it asked for.
const adGate = (b) => b.cleared && b.ad_wait_ms != null;

// A layer that counts as a box: an ad too, unless it is folded to a tab, or covered the article alone
// and was charged for that.
export const isBox = (l) => l.kind === 'box' || (l.kind === 'ad' && l.share >= 0.02 && !l.shrunk_from);

// An overlay there at load that is an ad: the look it was met at saw an element of the ad lists there, and it was
// read as an ad or as one for an app. Such elements also carry notices, walls and lists of more stories.
export const adOnOpening = (v) => v.blockers.find((b) => b.trigger === 'load' && ['ad', 'app_prompt'].includes(b.kind) && !b.compliant_consent
  && v.looks?.some((k) => k.step === b.step && k.layers?.some((l) => l.kind === 'overlay' && l.ad && l.share > 0.3)));

// Each rater returns [[key, points], ...], the rows that applied.
function popups(v) {
  const out = [];
  for (const b of v.blockers) {
    if (b.compliant_consent) continue;
    const base = { load: 'overlay_at_load', scroll: 'overlay_on_scroll', idle: 'overlay_on_idle' }[b.trigger];
    if (base) out.push([base, DEDUCTIONS[base].points]);
    if (adGate(b)) out.push(['overlay_ad_gate', 45]);
    else if (b.taps_to_clear > 1 || (!b.cleared && v.outcome === 'could_not_clear')) out.push(['overlay_many_taps', 15]);
    if (b.returned) out.push(['overlay_returned', 15]);
  }
  // An ad that covered the article and can only be made smaller was never closed.
  if (v.layers?.some((l) => l.shrunk_from) && !out.some(([k]) => k === 'overlay_many_taps')) out.push(['overlay_many_taps', 15]);
  // Visits from before the looks were kept have none of these.
  if (v.looks?.some((l) => l.floating > 0.3)) out.push(['layers_cover', 30]);
  const boxes = v.layers?.filter(isBox).length ?? 0;
  if (boxes > 1) out.push(['layers_many', Math.min(45, 15 * (boxes - 1))]);
  const t = v.body_tap;
  if (t && (t.new_tab || t.navigated || t.overlay)) out.push(['body_tap_opened', 40]);
  if (v.native_asks.notification) out.push(['notification_ask', 15]);
  if (v.native_asks.install) out.push(['install_prompt', 10]);
  return out;
}

function ads(v) {
  const a = v.ads;
  const out = [];
  // Few slots were filled, and the site is rated for the ad it opened on alone: the others are not known.
  const few = a.served === false;
  const d = a.density;
  if (!few && d > 0.3) out.push(['ad_density', d >= 0.6 ? 100 : ((d - 0.3) / 0.3) * 100]);
  // The same ad has one row here.
  if (adOnOpening(v)) out.push(['ad_on_opening', 45]);
  else if (a.sticky_max_share > 0.3) out.push(['sticky_ad', 30]);
  if (few) return out;
  if (a.autoplay_sound) out.push(['autoplay_sound', 30]);
  if (a.docking_video) out.push(['docking_video', 15]);
  return out;
}

const PAYWALL = { metered: 'paywall_metered', signup: 'paywall_signup', lead_in: 'paywall_lead_in', hard: 'paywall_hard' };
function paywall(v) {
  const key = PAYWALL[v.paywall.level];
  return key ? [[key, DEDUCTIONS[key].points]] : [];
}

function structure(v) {
  const s = v.structure;
  const out = [];
  if (s.first_paragraph_screens > 1.5) out.push(['first_paragraph_far', 20]);
  const share = s.scroll_screens > 0 ? s.article_screens / s.scroll_screens : 1;
  if (share < 1 / 3) out.push(['article_under_third', 35]);
  else if (share < 0.5) out.push(['article_under_half', 20]);
  if (s.interruptions > 3) out.push(['interrupted', 10]);
  if (s.continue_buttons > 0) out.push(['continue_button', Math.min(20, 10 * s.continue_buttons)]);
  if (s.pages > 1) out.push(['split_pages', 10]);
  if (s.end_unclear > 0) out.push(['end_unclear', 5 * s.end_unclear]);
  if (s.sideways_scroll) out.push(['sideways_scroll', 15]);
  if (s.sideways_scroll_320) out.push(['sideways_scroll_320', 5]);
  if (s.body_font_px != null && s.body_font_px < 16) out.push(['small_text', s.body_font_px < 14 ? 20 : 10]);
  if (s.contrast_failures > 0) out.push(['low_contrast', 10]);
  if (s.small_targets > 5) out.push(['small_targets', 5]);
  return out;
}

function translation(t) {
  const out = [];
  if (t.notranslate) out.push(['notranslate', 60]);
  if (!t.lang_declared) out.push(['lang_missing', 15]);
  else if (t.lang_matches === false) out.push(['lang_wrong', 15]);
  if (t.text_as_image_share > 0.2) out.push(['text_as_images', 30]);
  return out;
}

// A visit that ended on a box that stayed: the page opened that way, so it is scored, whoever judged the box.
export const stuckOnOverlay = (v) => v.outcome === 'could_not_clear' && v.blockers.some((b) => !b.cleared && !b.compliant_consent);

const RATERS = { popups, ads, paywall, structure };
const FACTS = { popups: 'blockers', ads: 'ads', paywall: 'paywall', structure: 'structure' };

// Why a visit is not rated for a criterion, or null when it is. `opened`: every article opened on a large ad.
function skip(c, v, opened) {
  if (['blocked', 'not_an_article', 'error'].includes(v.outcome)) return v.outcome;
  if (v.outcome === 'could_not_clear' && (c === 'paywall' || (c === 'popups' && !stuckOnOverlay(v)))) return 'could_not_clear';
  if (c === 'ads' && v.ads && v.ads.served === false && !opened) return 'ads_not_served';
  // The clock ran out on a read before the wait at the top was over: what a tap on the text or the wait brings up is not known.
  if (c === 'popups' && v.outcome === 'read' && !v.ads && v.low_confidence?.includes('timeout')) return 'timeout';
  if (!v[FACTS[c]]) return 'no_facts';
  return null;
}

// Per criterion: { rows: [[key, points], ...] per rated visit, why: reason of the first skipped visit }.
function rate(result) {
  const out = {};
  const seen = result.visits.filter((v) => !['blocked', 'not_an_article', 'error'].includes(v.outcome));
  const opened = seen.every(adOnOpening);
  for (const c of ['popups', 'ads', 'paywall', 'structure']) {
    const rows = [];
    let why = null;
    for (const v of result.visits) {
      const r = skip(c, v, opened);
      if (r) why ??= r;
      else rows.push(RATERS[c](v));
    }
    out[c] = { rows, why: why ?? 'no_visits' };
  }
  const t = result.translation;
  out.translation = t ? { rows: [translation(t)], why: '' } : { rows: [], why: 'no_translation' };
  return out;
}

// Points lost per rule, averaged over the visits rated for its criterion. For findings.
export function lost(result) {
  const rated = rate(result);
  const out = [];
  for (const c of CRITERIA) {
    const { rows } = rated[c];
    const sums = new Map();
    for (const r of rows) for (const [k, p] of r) sums.set(k, (sums.get(k) ?? 0) + p);
    for (const [key, sum] of sums) out.push({ criterion: c, key, points: sum / rows.length });
  }
  return out;
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

// A wall with nothing readable, or an overlay that took more than one tap or could not be closed.
const blocking = (v) =>
  v.paywall?.level === 'hard' || stuckOnOverlay(v) || v.blockers.some((b) => !b.compliant_consent && b.taps_to_clear > 1 && !adGate(b));

export function score(result) {
  if (result.status !== 'rated') return { scores: null, lead: null };
  const rated = rate(result);
  const criteria = {};
  for (const c of CRITERIA) {
    const { rows, why } = rated[c];
    if (!rows.length) {
      criteria[c] = { score: null, not_rated: why, deductions: [] };
      continue;
    }
    const per = rows.map((r) => Math.max(0, 100 - r.reduce((a, [, p]) => a + p, 0)));
    criteria[c] = { score: mean(per), deductions: [...new Set(rows.flat().map(([k]) => k))] };
  }
  const live = CRITERIA.filter((c) => criteria[c].score !== null);
  let overall = null;
  let capped = false;
  // Pop-ups is rated only where an article page opened as a reader meets it: without it there is nothing to sum up.
  if (criteria.popups.score !== null) {
    const w = live.reduce((a, c) => a + WEIGHTS[c], 0);
    overall = live.reduce((a, c) => a + criteria[c].score * WEIGHTS[c], 0) / w;
    capped = result.visits.filter(blocking).length >= 2 || Math.round(criteria.popups.score) < 50;
    if (capped) overall = Math.min(overall, 40);
  }
  for (const c of live) criteria[c].score = Math.round(criteria[c].score);
  const scores = { rubric_version: RUBRIC_VERSION, overall: overall === null ? null : Math.round(overall), capped, criteria };

  const read = result.visits.filter((v) => v.outcome === 'read');
  const fs = result.visits.filter((v) => v.first_screen);
  const st = result.visits.filter((v) => v.structure);
  const share = (k) => mean(fs.map((v) => v.first_screen.at_6s[k]));
  const lead = {
    taps_to_read: read.length ? Math.max(...read.map((v) => v.taps_to_read)) : null,
    first_screen: fs.length ? { article: share('article'), ads: share('ads'), overlay: share('overlay'), chrome: share('chrome') } : null,
    scroll_cost: st.length
      ? { scroll_screens: mean(st.map((v) => v.structure.scroll_screens)), article_screens: mean(st.map((v) => v.structure.article_screens)) }
      : null,
  };
  return { scores, lead };
}

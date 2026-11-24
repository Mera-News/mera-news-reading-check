// One plain sentence per rule that cost points. Pure: no I/O.
import { lost, stuckOnOverlay } from './score.mjs';

const G = 'https://mera.news/docs/guide/';
const GUIDE = {
  popups: G + 'popups-and-consent',
  ads: G + 'ads',
  paywall: G + 'paywalls',
  structure: G + 'page-structure',
  translation: G + 'page-structure',
};

// Every finding key and the names of the values its sentence is built from.
export const FINDING_KEYS = {
  overlay_at_load: ['taps'],
  overlay_on_scroll: ['taps'],
  overlay_on_idle: ['taps'],
  overlay_many_taps: ['cleared'],
  overlay_returned: [],
  overlay_ad_gate: ['seconds'],
  body_tap_opened: [],
  notification_ask: [],
  install_prompt: [],
  ad_density: ['percent'],
  sticky_ad: [],
  autoplay_sound: [],
  docking_video: [],
  paywall_metered: [],
  paywall_signup: [],
  paywall_lead_in: [],
  paywall_hard: [],
  first_paragraph_far: ['screens'],
  article_under_half: [],
  article_under_third: [],
  interrupted: ['times'],
  continue_button: [],
  split_pages: ['pages'],
  end_unclear: [],
  sideways_scroll: [],
  sideways_scroll_320: [],
  small_text: ['px'],
  low_contrast: [],
  small_targets: ['count'],
  notranslate: [],
  lang_missing: [],
  lang_wrong: [],
  text_as_images: ['percent'],
  selection_blocked: [],
  translate_failed: ['target', 'left'],
  android_failed: ['target'],
  iphone_unsupported: ['language'],
};

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// Each template gets helpers over the site's visits and returns [sentence, values].
const TEXT = {
  overlay_at_load: ({ taps }) => { const n = taps('load'); return [`A box covers the article as soon as the page opens, and it takes ${plural(n, 'tap')} to close.`, { taps: n }]; },
  overlay_on_scroll: ({ taps }) => { const n = taps('scroll'); return [`A box covers the article once the reader scrolls, and it takes ${plural(n, 'tap')} to close.`, { taps: n }]; },
  overlay_on_idle: ({ taps }) => { const n = taps('idle'); return [`A box covers the article while the reader pauses, and it takes ${plural(n, 'tap')} to close.`, { taps: n }]; },
  overlay_many_taps: ({ visits }) => visits.some(stuckOnOverlay)
    ? ['A box over the article could not be closed.', { cleared: 'no' }]
    : ['Closing a box over the article takes more than one tap.', { cleared: 'yes' }],
  overlay_ad_gate: ({ visits }) => { const seconds = Math.round(Math.max(0, ...visits.flatMap((v) => v.blockers.filter((b) => b.cleared && b.ad_wait_ms != null).map((b) => b.ad_wait_ms))) / 1000); return [`A box lets the reader go on only after watching an ad, a wait of ${plural(seconds, 'second')}.`, { seconds }]; },
  overlay_returned: () => ['A box comes back after the reader closes it.', {}],
  body_tap_opened: () => ['Tapping plain article text opens another page, a new tab or a box.', {}],
  notification_ask: () => ['The page asks to send notifications before the reader has asked for anything.', {}],
  install_prompt: () => ['The page offers an app install over the article.', {}],
  ad_density: ({ max }) => { const percent = Math.round(max((v) => v.ads?.density) * 100); return [`Ads take up ${percent}% of the article's length.`, { percent }]; },
  sticky_ad: () => ['A fixed ad covers more than 30% of the screen.', {}],
  autoplay_sound: () => ['A video plays with sound without being asked to.', {}],
  docking_video: () => ['A video detaches and follows the reader while scrolling.', {}],
  paywall_metered: () => ['The full article opens, with a notice that free articles are limited.', {}],
  paywall_signup: () => ['A first-time reader gets the article only after a free sign-up.', {}],
  paywall_lead_in: () => ['A first-time reader sees the opening lines, then a wall.', {}],
  paywall_hard: () => ['A first-time reader sees a wall and nothing else.', {}],
  first_paragraph_far: ({ max }) => { const screens = +max((v) => v.structure?.first_paragraph_screens).toFixed(1); return [`The first paragraph starts ${screens.toFixed(1)} screens down.`, { screens }]; },
  article_under_half: () => ['Less than half of what the reader scrolls through is the article.', {}],
  article_under_third: () => ['Less than a third of what the reader scrolls through is the article.', {}],
  interrupted: ({ max }) => { const times = max((v) => v.structure?.interruptions); return [`Other blocks interrupt the article ${times} times.`, { times }]; },
  continue_button: () => ['A continue reading button hides part of the article.', {}],
  split_pages: ({ max }) => { const pages = max((v) => v.structure?.pages); return [`The article is split over ${pages} pages.`, { pages }]; },
  end_unclear: () => ['It is hard to tell where the article ends.', {}],
  sideways_scroll: () => ['The page scrolls sideways at phone width.', {}],
  sideways_scroll_320: () => ['The page scrolls sideways at 320 px wide.', {}],
  small_text: ({ min }) => { const px = min((v) => v.structure?.body_font_px); return [`Body text is ${px} px, smaller than 16 px.`, { px }]; },
  low_contrast: () => ['Some body text is hard to read against its background.', {}],
  small_targets: ({ max }) => { const count = max((v) => v.structure?.small_targets); return [`${count} tap targets in the article are too small.`, { count }]; },
  notranslate: () => ['The page or the article is marked not to be translated.', {}],
  lang_missing: () => ['The page does not declare its language.', {}],
  lang_wrong: () => ['The declared language is not the language of the text.', {}],
  text_as_images: ({ t }) => { const percent = Math.round(t.text_as_image_share * 100); return [`${percent}% of the article's text is images of text.`, { percent }]; },
  selection_blocked: () => ['Text cannot be selected.', {}],
  translate_failed: ({ t }) => {
    const target = t.pass.target ?? '';
    const left = t.pass.left ? 'yes' : 'no';
    const into = target ? ` into ${target}` : '';
    return [t.pass.left
      ? `The Google Translate website could not translate the article${into}: a script on the page sends a phone reader back to the untranslated page.`
      : `The Google Translate website could not translate the article${into}.`, { target, left }];
  },
  android_failed: ({ t }) => { const target = t.in_page.target ?? ''; return [`Chrome on Android could not translate the article${target ? ` into ${target}` : ''}.`, { target }]; },
  iphone_unsupported: ({ t }) => { const language = t.apple.source; return [`Safari on iPhone cannot translate ${language} pages, because Apple does not translate this language. The site cannot change this.`, { language }]; },
};

export function findings(result, scores) {
  const nums = (f) => result.visits.map(f).filter((x) => typeof x === 'number');
  const h = {
    t: result.translation,
    visits: result.visits,
    max: (f) => Math.max(0, ...nums(f)),
    min: (f) => Math.min(...nums(f)),
    // Slowest-to-clear overlay that fired on this trigger.
    taps: (trigger) =>
      Math.max(1, ...result.visits.flatMap((v) => v.blockers.filter((b) => b.trigger === trigger && !b.compliant_consent).map((b) => b.taps_to_clear ?? 1))),
  };
  return lost(result)
    .filter((l) => scores?.criteria[l.criterion]?.deductions.includes(l.key))
    .sort((a, b) => b.points - a.points)
    .slice(0, 6)
    .map((l) => {
      const [text, values] = TEXT[l.key](h);
      return { criterion: l.criterion, key: l.key, text, values, guide: GUIDE[l.criterion] };
    });
}

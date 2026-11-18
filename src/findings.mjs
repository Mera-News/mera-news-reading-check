// One plain sentence per rule that cost points. Pure: no I/O.
import { lost } from './score.mjs';

const G = 'https://mera.news/docs/guide/';
const GUIDE = {
  popups: G + 'popups-and-consent',
  ads: G + 'ads',
  paywall: G + 'paywalls',
  structure: G + 'page-structure',
  translation: G + 'page-structure',
};

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// Each template gets helpers over the site's visits and returns the sentence.
const TEXT = {
  overlay_at_load: ({ taps }) => `A box covers the article as soon as the page opens, and it takes ${plural(taps('load'), 'tap')} to close.`,
  overlay_on_scroll: ({ taps }) => `A box covers the article once the reader scrolls, and it takes ${plural(taps('scroll'), 'tap')} to close.`,
  overlay_on_idle: ({ taps }) => `A box covers the article while the reader pauses, and it takes ${plural(taps('idle'), 'tap')} to close.`,
  overlay_many_taps: () => 'Closing a box over the article takes more than one tap.',
  overlay_returned: () => 'A box comes back after the reader closes it.',
  body_tap_opened: () => 'Tapping plain article text opens another page, a new tab or a box.',
  notification_ask: () => 'The page asks to send notifications before the reader has asked for anything.',
  install_prompt: () => 'The page offers an app install over the article.',
  ad_density: ({ max }) => `Ads take up ${Math.round(max((v) => v.ads?.density) * 100)}% of the article's length.`,
  sticky_ad: () => 'A fixed ad covers more than 30% of the screen.',
  autoplay_sound: () => 'A video plays with sound without being asked to.',
  docking_video: () => 'A video detaches and follows the reader while scrolling.',
  paywall_metered: () => 'The full article opens, with a notice that free articles are limited.',
  paywall_signup: () => 'A first-time reader gets the article only after a free sign-up.',
  paywall_lead_in: () => 'A first-time reader sees the opening lines, then a wall.',
  paywall_hard: () => 'A first-time reader sees a wall and nothing else.',
  first_paragraph_far: ({ max }) => `The first paragraph starts ${max((v) => v.structure?.first_paragraph_screens).toFixed(1)} screens down.`,
  article_under_half: () => 'Less than half of what the reader scrolls through is the article.',
  article_under_third: () => 'Less than a third of what the reader scrolls through is the article.',
  interrupted: ({ max }) => `Other blocks interrupt the article ${max((v) => v.structure?.interruptions)} times.`,
  continue_button: () => 'A continue reading button hides part of the article.',
  split_pages: ({ max }) => `The article is split over ${max((v) => v.structure?.pages)} pages.`,
  end_unclear: () => 'It is hard to tell where the article ends.',
  sideways_scroll: () => 'The page scrolls sideways at phone width.',
  sideways_scroll_320: () => 'The page scrolls sideways at 320 px wide.',
  small_text: ({ min }) => `Body text is ${min((v) => v.structure?.body_font_px)} px, smaller than 16 px.`,
  low_contrast: () => 'Some body text is hard to read against its background.',
  small_targets: ({ max }) => `${max((v) => v.structure?.small_targets)} tap targets in the article are too small.`,
  notranslate: () => 'The page or the article is marked not to be translated.',
  lang_missing: () => 'The page does not declare its language.',
  lang_wrong: () => 'The declared language is not the language of the text.',
  text_as_images: ({ t }) => `${Math.round(t.text_as_image_share * 100)}% of the article's text is images of text.`,
  selection_blocked: () => 'Text cannot be selected.',
  translate_failed: ({ t }) => `Google Translate could not translate the article${t.pass.target ? ` into ${t.pass.target}` : ''}.`,
};

export function findings(result, scores) {
  const nums = (f) => result.visits.map(f).filter((x) => typeof x === 'number');
  const h = {
    t: result.translation,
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
    .map((l) => ({ criterion: l.criterion, key: l.key, text: TEXT[l.key](h), guide: GUIDE[l.criterion] }));
}

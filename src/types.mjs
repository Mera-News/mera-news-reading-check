// The shapes every module passes around. Types only; nothing here runs.
//
// One rule holds for all of them: a result keeps no article text beyond the
// headline. Counts, lengths, positions and the text of overlays and buttons only.

/**
 * One site to check.
 * @typedef {Object} SiteInput
 * @property {string} id            Stable id chosen by the caller. Used as the output file name.
 * @property {string} [feed_url]    RSS or Atom feed to take the newest article links from.
 * @property {string[]} [urls]      Article URLs given by hand. Used instead of the feed.
 * @property {string} [country]     ISO 3166-1 alpha-2, lower case. Picks the proxy country.
 */

/**
 * How the tool names itself.
 * @typedef {Object} Agent
 * @property {string} token   Product token for robots.txt, such as "mera-news-reading-check".
 * @property {string} suffix  Appended to the browser's user agent in brackets,
 *                            such as "compatible; mera-news-reading-check/0.1.0; +https://...".
 */

/**
 * How the site was reached.
 * @typedef {Object} Egress
 * @property {'direct'|'proxy'} via
 * @property {string|null} country   Proxy country used, or null for the untagged proxy or direct.
 * @property {boolean} fell_back     True when the proxy was refused by the site and direct was used.
 */

/**
 * Share of one screen, each 0 to 1. They need not sum to 1: an overlay sits on top of the rest.
 * @typedef {Object} ScreenShare
 * @property {number} article
 * @property {number} ads
 * @property {number} overlay  Everything that floats over the page except the site's own bars and ads.
 * @property {number} chrome   The site's own header, navigation and bars.
 */

/**
 * @typedef {'consent'|'newsletter'|'paywall'|'app_prompt'|'notification'|'ad'|'ad_gate'|'age_gate'|'other'} BlockerKind
 *   ad_gate: a box whose only way on is a control that plays an ad.
 * @typedef {'load'|'scroll'|'idle'|'tap'} BlockerTrigger
 * @typedef {'rule'|'decision'|'llm'} JudgedBy
 */

/**
 * Something that sat on top of the article and covered more than 30% of the screen.
 * @typedef {Object} Blocker
 * @property {string} step               The step id of the screenshot taken when it was seen.
 * @property {BlockerTrigger} trigger
 * @property {BlockerKind} kind
 * @property {JudgedBy} kind_by
 * @property {number} kind_confidence    0 to 1. 1 for a rule that is certain.
 * @property {number} coverage           Share of the screen covered, 0 to 1.
 * @property {string} text               The overlay's own text, at most 500 characters.
 * @property {'top'|'iframe'} frame
 * @property {boolean|null} has_reject   A way to refuse on this screen. Null when unknown.
 *                                       Always false for a notice the walk accepted through its accept path.
 * @property {boolean} compliant_consent kind is consent or age_gate, has_reject is true,
 *                                       it carries no promotion and it did not navigate away.
 * @property {number|null} taps_to_clear Null when it was never cleared.
 * @property {boolean} cleared
 * @property {boolean} returned          It came back after being cleared.
 * @property {number} [ad_wait_ms]       Set on an ad_gate whose control was tapped and showed an ad: how long the reader
 *                                       was made to wait, until the ad was gone or the wait was given up.
 */

/**
 * How much of the screen was under what floats over the page, at one moment. Shares are 0 to 1, each point counted once.
 * @typedef {Object} Look
 * @property {LookLayer[]} layers   Everything that floated, a big box too. Its kind is what it turned out to be.
 * @property {string} step      'arrive_2s' | 'arrive_6s' | 'blocked_N' | 'start' | 'scroll_N' | 'linger'
 * @property {number} at_ms     Time since the page was asked for.
 * @property {number} covered   Everything that floats, the site's own bars and a big box too.
 * @property {number} floating  What the rubric counts: without a consent notice that can be refused and an
 *                              overlay charged as a Blocker, and without the site's own bars when no box
 *                              and no ad floats with them.
 */

/**
 * One layer at one look. The shares of a look's layers add up to what they cover: no two share a point.
 * @typedef {Object} LookLayer
 * @property {string} id        The same for the same element through the visit. See Layer.ids.
 * @property {'bar'|'ad'|'consent'|'button'|'box'|'overlay'} kind   overlay: charged as a Blocker, or standing on one.
 * @property {number} share
 * @property {{top: number, bottom: number, left: number, right: number}} box   In the viewport.
 * @property {boolean|null} close   It has a close control. Null when a frame in it could not be read.
 * @property {boolean} ad
 */

/**
 * Something that floats over the page and does not cover the article by itself.
 * @typedef {Object} Layer
 * @property {string} first_seen   The step of the look that first saw it.
 * @property {string[]} ids        Its elements in the looks: more than one when the page drew it again or put another in its place.
 * @property {'bar'|'ad'|'consent'|'button'|'box'} kind
 *   bar: the site's own header or its one navigation bar. consent: a notice with a refusal, or
 *   one of Google's cards on how a visitor's data is used.
 *   button: under 2% of the screen with nothing to close. box: anything else a reader has to close.
 * @property {number} share        Largest share of the screen seen, 0 to 1.
 * @property {{top: number, bottom: number, left: number, right: number}} box   In the viewport, where it was largest.
 * @property {boolean|null} close  It has a close control. Null when a frame in it could not be read.
 * @property {string} text         Its own text, at most 200 characters.
 * @property {number} [shrunk_from]  Set on an ad that covered more than 30% of the screen and was still there, smaller,
 *                                 after its close mark was tapped: the share it had.
 */

/**
 * One tap the tool made.
 * @typedef {Object} Tap
 * @property {string} step
 * @property {'dismiss'|'continue'|'next_page'|'body_tap'} purpose
 * @property {string} label   The button's visible text or accessible name, at most 80 characters.
 * @property {JudgedBy} chosen_by
 */

/**
 * @typedef {Object} AdsFacts
 * @property {number} declared_slots      Ad slots the page declared.
 * @property {number} filled_slots        Slots that rendered an ad.
 * @property {boolean} served             False when fewer than half the declared slots filled.
 *                                        True when the page declares no slots at all.
 * @property {number} article_height_px
 * @property {number} ad_height_in_article_px
 * @property {number|null} density        ad_height_in_article_px / article_height_px. Null without an article box.
 * @property {number} sticky_max_share    Largest share of the screen a sticky ad covered, 0 to 1.
 * @property {boolean} autoplay_sound
 * @property {boolean} docking_video
 */

/**
 * @typedef {'none'|'metered'|'signup'|'lead_in'|'hard'} PaywallLevel
 *
 * @typedef {Object} PaywallFacts
 * @property {PaywallLevel} level
 * @property {JudgedBy} level_by
 * @property {boolean|null} markup_free   isAccessibleForFree from the page's markup. Null when absent.
 * @property {number} visible_chars       Characters of article text a reader can see.
 * @property {number|null} expected_chars Characters the page's markup says the article has. Null when unknown.
 */

/**
 * @typedef {Object} StructureFacts
 * @property {number} first_paragraph_screens  Screens from the top to the first paragraph.
 * @property {number} article_screens          Height of the article's own text, in screens.
 * @property {number} scroll_screens           Screens scrolled from the headline to the last paragraph.
 * @property {number} interruptions            Blocks that are not the article, inside the article.
 * @property {number} continue_buttons         "Continue reading" buttons that hid part of the article.
 * @property {number} pages                    Pages the article is split over. 1 when it is not split.
 * @property {number|null} end_unclear         0 clear to 4 very unclear. Null when not judged.
 * @property {boolean} sideways_scroll
 * @property {boolean} sideways_scroll_320
 * @property {number|null} body_font_px
 * @property {number} contrast_failures
 * @property {number} small_targets
 */

/**
 * Diagnostics. Never scored.
 * @typedef {Object} SpeedFacts
 * @property {number|null} lcp_ms
 * @property {number|null} cls
 * @property {number|null} tap_response_ms
 * @property {boolean} throttled   The browser's CPU was slowed for the visit.
 */

/**
 * @typedef {Object} Shot
 * @property {string} step   'arrive_2s' | 'arrive_6s' | 'blocked_N' | 'cleared_N' | 'start' | 'middle' | 'end' | 'body_tap' | 'linger' | 'layers' | 'full'
 * @property {string} file   Path relative to the site's output folder.
 * @property {string} label  Short caption for the report.
 */

/**
 * One article page, walked the way a reader would.
 * @typedef {Object} VisitFacts
 * @property {string} url
 * @property {string} final_url
 * @property {string} opened_url                 Where the page opened after the server's redirects, before a script moved the reader.
 * @property {number|null} http_status
 * @property {string} headline                  The only article text a result keeps.
 * @property {'read'|'wall'|'could_not_clear'|'blocked'|'not_an_article'|'error'} outcome
 *   read: the last paragraph was reached. wall: a paywall or sign-in form stopped the reader,
 *   in the page or in a box over it that could not be closed.
 *   could_not_clear: an overlay stayed and nothing closed it, and it locks the page or still covers
 *   the article at the end. It is scored under Pop-ups (trigger row plus the not-cleared 15), and Paywall
 *   is not rated. A box that stays but leaves the article readable is recorded as not
 *   cleared (`cleared: false`) and the visit is still read.
 * @property {string} [reason]                  For blocked and error. Errors of the walk itself: article_not_found,
 *   page_does_not_scroll, article_out_of_reach, cover_not_identified (the article was covered and
 *   no box was recorded, or only one with no words and no control), model_no_answer (a model is set and
 *   did not answer, also at a second try), timeout (also after one more
 *   try at full speed). For blocked: load_timeout is a page that did not arrive, slowed or not.
 *   article_end_not_found is no longer given: a page that keeps adding to the article is read to
 *   where the article first ended, with article_end in low_confidence.
 * @property {number|null} taps_to_read         Null unless outcome is read.
 * @property {Tap[]} taps
 * @property {{at_2s: ScreenShare, at_6s: ScreenShare, headline_visible: boolean}|null} first_screen
 * @property {Blocker[]} blockers
 * @property {Look[]} looks                     Absent in results from before rubric 7.
 * @property {Layer[]} layers                   Absent in results from before rubric 7.
 * @property {{new_tab: boolean, navigated: boolean, overlay: boolean}|null} body_tap
 * @property {{notification: boolean, install: boolean}} native_asks
 * @property {AdsFacts|null} ads
 * @property {PaywallFacts|null} paywall
 * @property {StructureFacts|null} structure
 * @property {SpeedFacts|null} speed
 * @property {Shot[]} shots
 * @property {string[]} low_confidence          Judgements below the confidence floor, such as "blocker_1.kind",
 *   "blocker_1.has_reject" (the model said there was a refusal but the walk took the accept path),
 *   "paywall.level" or "article" (the article was found from the box the page marks, or from the
 *   headline's nearest holder of a screen of content when the page marks none).
 */

/**
 * @typedef {Object} TranslationFacts   Whether the article's text and its language can be read from the page.
 * @property {boolean} notranslate              The page or the article is marked not to be translated.
 * @property {string|null} lang_declared        The html lang attribute.
 * @property {string|null} lang_detected        ISO 639-3 code from the text.
 * @property {boolean|null} lang_matches
 * @property {number} text_as_image_share       0 to 1.
 */

/**
 * @typedef {Object} CriterionScore
 * @property {number|null} score     0 to 100, or null when not rated.
 * @property {string} [not_rated]    Why, such as "ads_not_served" or "could_not_clear".
 * @property {string[]} deductions   Keys of the rubric rows that applied, such as "overlay_at_load".
 *
 * @typedef {Object} Scores
 * @property {number} rubric_version
 * @property {number|null} overall
 * @property {boolean} capped    The overall score is 40 at most.
 * @property {{popups: CriterionScore, ads: CriterionScore, paywall: CriterionScore, structure: CriterionScore, translation: CriterionScore}} criteria
 *
 * @typedef {Object} Lead
 * @property {number|null} taps_to_read   Highest taps_to_read across the visits that were read.
 * @property {ScreenShare|null} first_screen   Mean of at_6s across visits.
 * @property {{scroll_screens: number, article_screens: number}|null} scroll_cost   Means across visits.
 *
 * @typedef {Object} Finding
 * @property {'popups'|'ads'|'paywall'|'structure'|'translation'} criterion
 * @property {string} key     The deduction key it explains.
 * @property {string} text    One plain sentence.
 * @property {Object<string, number|string>} values  The numbers and strings the sentence was built from, `{}` when it has none.
 * @property {string} guide   Link to the guide chapter that covers the fix.
 */

/**
 * Everything known about one site after a check. Written as out/<id>.json.
 * @typedef {Object} SiteResult
 * @property {string} id
 * @property {SiteInput} input
 * @property {string} tool_version
 * @property {string} checked_at                ISO 8601. When the result was last written: the check, or a rescore.
 * @property {'rated'|'blocked'|'no_articles'|'not_an_article'|'excluded'|'error'} status
 * @property {string} [reason]
 * @property {Egress} egress
 * @property {{backend: 'hosted'|'local'|'none', model: string|null, fallback_llm: boolean, by_key: Object<string, string|null>}} judged_with
 *   backend and model: the decisions endpoint. fallback_llm: the chat endpoint answered at least once.
 *   by_key: for every question key that was asked, the model that answered it last ('decision' or 'llm' for
 *   an endpoint given no model name), or null when the last time it was asked none did.
 * @property {boolean} rights_reserved          The site reserves text and data mining rights, so no model was used.
 * @property {VisitFacts[]} visits
 * @property {TranslationFacts|null} translation
 * @property {Lead|null} lead
 * @property {Scores|null} scores
 * @property {Finding[]} findings
 */

export {};

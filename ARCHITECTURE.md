# How the tool is put together

Plain Node modules (`.mjs`), no build step. Playwright drives one Chromium. Every shape passed
between modules is declared in `src/types.mjs`. Scoring rules are in `RUBRIC.md`.

## Rules that hold everywhere

- **Article pages only.** A home or section page is refused, never scored.
- **No article text is kept** beyond the headline. Facts are counts, lengths, positions, and the
  text of overlays and buttons.
- **A page that opened is scored as it opened.** A site has no score only when it could not be
  reached, refused the visit, or had no article pages. Unknown is `null`, and a criterion that
  could not be judged for its own reason (ads not served, no wall identified) is not rated.
- **The tool names itself.** It sends a real phone user agent with its own product token added,
  reads robots.txt and obeys it. There is no stealth mode, no captcha solving, and no retrying
  through other addresses to get past a refusal.
- **Pages are untrusted.** Page text can reach a decision model only as the state it is asked
  about. A model can only pick from the options it is given.
- **Nothing outside the page is required.** With no decision model and no proxy the tool still
  produces a full report.

## Modules

```
src/cli.mjs            command line: one site, many sites, collect, rescore
src/walk.mjs           the reader's path for one site
src/browser.mjs        Chromium, the phone profile, the user agent, the proxy
src/articles.mjs       robots.txt, rights reservations, feed to article links
src/detect/            what is on the page: overlays, ads, paywall, structure, translation
src/inpage/            scripts injected into the page (run in the browser, not in Node)
src/decide.mjs         the decision port and its backends
src/questions.mjs      the questions asked of a decision model, and how answers are read
src/score.mjs          facts to scores (pure)
src/findings.mjs       facts and scores to plain sentences (pure)
src/report.mjs         the HTML report and the index (pure)
src/types.mjs          shapes
lists/                 filter lists, vendored
test/                  node:test; pages are synthetic and served from memory
```

## Interfaces

Names and argument shapes below are fixed. A module may add private helpers.

### `src/browser.mjs`

```js
// One Chromium for the whole run.
export async function openBrowser({ headless = true } = {})            // -> Browser (Playwright)

// One session per site: a fresh context with the phone profile, cookies kept across the
// site's articles. `proxy` is a Playwright proxy object or null.
export async function openSession(browser, { agent, proxy = null, throttle = true })
// -> { context, page, close() }
//    - device profile: Playwright's 'Pixel 7'
//    - user agent: the profile's, with " (" + agent.suffix + ")" appended
//    - src/inpage/init.js added as an init script on every page and frame
//    - CPU slowed 4x through CDP when throttle is true

// Picks the proxy for a site. Returns null when no proxy is configured.
export function proxyFor(site, { proxy, proxyFallback, proxyCountries })
// -> { server, username, password, country: string|null } | null
//    `proxy` may contain the literal text {country}. It is used when site.country is in
//    proxyCountries (or proxyCountries is empty). Otherwise proxyFallback is used.
```

### `src/articles.mjs`

```js
// fetchText(url) -> { status, headers, text } is passed in so tests can fake it.
export async function findArticles({ site, agent, fetchText, max = 3 })
// -> { status: 'ok', urls: string[], rights_reserved: boolean }
//  | { status: 'blocked', reason: 'robots' | 'http_<code>' }   (http_0: could not be reached)
//  | { status: 'no_articles', reason: string }
// A feed's links are kept only for the host most of them point to. Links that are unlikely to
// be articles (a media-format path, a section other links sit under) are tried last.

export function robotsAllows(robotsTxt, token, url)          // -> boolean
export function rightsReserved({ headers, html, tdmrep, url })    // -> boolean
// tdm-reservation: 1 in a response header, a <meta name="tdm-reservation" content="1">,
// or an entry in /.well-known/tdmrep.json (text or parsed). With `url`, the entry's location
// must cover it.

export async function looksLikeArticle(page)                 // -> boolean
// Article or NewsArticle markup, og:type "article", or a reader-mode parse with enough text.
// The root path with no query is a home page; with a query (/?p=123) it can be an article.
```

### `src/detect/structure.mjs`

```js
// Finds the article on the live page. Uses a reader-mode parse only as a ruler. Text in the
// page's footer is never the article.
export async function locateArticle(page)
// -> { selector, box: {top, bottom, left, right}, headline, chars, paragraphs, lang } | null
//    box is in page coordinates (CSS px). A fixed or modal box, or anything in one, lies over the
//    page: it is left out of the parse and is never the article, whatever text it holds.

export async function screenShare(page, article, adBoxes, blocker)   // -> ScreenShare
export async function measureStructure(page, article, walk)          // -> StructureFacts | null
//    walk: { scroll_screens, continue_buttons, pages, end_unclear }
//    Call at phone width. It resizes to 320 px for the sideways check and puts the size back.
//    Null when the article is gone. contrast_failures and small_targets are null when the
//    accessibility engine could not run.
export async function sidewaysScroll(page)                           // -> boolean

// A "continue reading" button that hides part of the article, or a link to its next page.
// The button is a control by its markup, or a short label the page gave a pointer cursor, unless
// the label opens an app, subscribes, signs in or shares.
export async function findContinue(page, article)
// -> { purpose: 'continue'|'next_page', label, selector } | null

// Headings and labels of the blocks that follow the article's last paragraph.
export async function afterArticle(page, article)     // -> string[]  (at most 8, 80 characters each)

// A point on plain text in a paragraph near the middle of the article, not on a link.
export async function bodyTapPoint(page, article)     // -> { x, y } | null   (viewport coordinates)
```

### `src/detect/signals.mjs`

```js
// Read what src/inpage/init.js recorded on the page.
export async function nativeAsks(page)     // -> { notification, install }
export async function readSpeed(page)      // -> SpeedFacts (throttled is filled in by the caller)
export async function openedElsewhere(page)
// -> { new_tab, navigated }   since the last call; counts window.open and top-level navigations
```

### `src/ids.mjs`

```js
export function fileId(id)        // -> a file-safe, unique name for a site id
export function shardOf(id, n)    // -> 0..n-1, stable across runs and machines
```

### `src/detect/overlays.mjs`

```js
// What, if anything, is covering the article right now.
export async function findBlocker(page, article)
// -> null | {
//      coverage, text, frame: 'top'|'iframe',
//      locked: boolean,                    // the page cannot scroll while the box is up, or its body hides
//                                          // more than it shows and so cuts the page short
//      top: number|null,                   // top edge of the boxes in the page itself; null when all are in frames
//      largest: number,                    // share of the screen under the biggest single box, 0 to 1
//      rule_kind: BlockerKind|null,        // set only when a rule is certain
//      rule_has_reject: boolean|null,
//      // A frame is part of it only when the frame lies over the page (it sits in a fixed or modal box
//      // of its parent). A frame in the page's own flow only fills room the page gave it, however
//      // big, and is counted under Ads.
//      buttons: [{ index, label, role, box, at, frame, href }],   // every control in it a touch reaches, all frames;
//                                          // at: { x, y } where a touch reaches it, the middle of its box first
//                                          // href: where a link goes, null when it stays in the document
//                                          // box: { top, bottom, left, right } in the page's viewport
//                                          // label: its text or accessible name; ✕ for a close control with neither
//      rule_button: number|null,           // index of the button a rule says clears it
//      rule_proceed: number|null           // index of a known consent platform's own accept control
//    }
// A control is a button or link, or a plain box that shows a pointer and a short label. A box
// marked as a button that holds controls of its own is read through to them. A control that
// lies under another box is not listed: a touch there reaches the other box.
// A box that stands on a fixed sheet (a dimmed layer with the box beside it in the markup, fixed or
// not) is one overlay with the sheet: its text and controls are read, and its points count for the sheet.
// A box that draws a fixed sheet itself (a fixed ::before or ::after) lies over the page where the
// sheet shows, wherever the box is, and so does an absolute box outside the body.
// ad: the box is one of the page's ads and says nothing of cookies or consent; a model that calls it a
// consent notice is not heard. Google's card on how data is used is never read as part of a big box.
// rule_button is, in order: a known consent platform's one-tap reject; else the one control that
// a touch reaches and that is a close mark (×), is named close or dismiss, is a textless icon
// whose id, class, alt or file name says close or dismiss, or is the grip of Google's anchor ad
// (drawn in a closed shadow tree, found by where its host answers a touch); else, with none of
// those, the one drawing with no text and no name that a finger can hit in the top right corner of the box.

// Everything that floats over the page right now, however small.
export async function findLayers(page, article, blocked)
// -> { covered, over, layers: [{ id, kind, share, box, close, text, ad, alone }] }
//    Call watchAds(...).boxes() first: ads are told by the look it took. blocked: findBlocker's box is up, or one was left standing.
//    covered: see Look in src/types.mjs. over: everything but the site's own bars and ads.
//    Shares are points of a 16 by 64 grid that show something the layer draws: a wrapper that draws
//    nothing covers nothing. kind 'overlay' is a box that covers the article alone
//    (`alone`, when findBlocker has met it), and what stands on it.
//    A layer is an element that is fixed, sticky away from its own place, or modal (absolute only on a
//    locked page). A frame in one is asked for its words and its close control, 1 s at most; close is
//    null when the frame does not answer or only holds another frame.
export function recordLook(visit, step, seen, at_ms)     // adds one look to visit.looks and visit.layers, and returns it
//    Also puts the looks before it right: a box that grew into an overlay, words or an ad that came late.

export async function tapButton(page, blocker, index)     // taps it; resolves when the page settles
```

### `src/detect/ads.mjs`

```js
// Attach before the first navigation.
export async function watchAds(page, { listPath } = {})    // listPath: default lists/easylist.txt
// -> { boxes(article, sticky = true): Promise<Box[]>, facts(article, viewport): Promise<AdsFacts> }
// sticky: false for a look that is not to count for sticky_max_share or docking_video.
// Box: { top, bottom, left, right } in page coordinates. Call it once per page, not per visit.
// Uses the filter engine to recognise ad requests and ad elements. It never blocks anything.
```

### `src/detect/paywall.mjs`

```js
export async function readPaywall(page, article)
// -> { rule_level: PaywallLevel|null, markup_free, visible_chars, expected_chars,
//      wall_text: string }   // wall_text: the first block after the readable text, at most
//                            // 500 characters, and empty when no paragraph was measured. `article` may be null.
```

### `src/detect/translation.mjs`

```js
export async function staticChecks(page, article)
// -> TranslationFacts: whether the article's text and its language can be read from the page.
// `notranslate` follows what a text reader in the page skips: `translate="no"` or `.notranslate`
// on the article or an ancestor. Google's meta tag is not read.
```

### `src/decide.mjs`

```js
export function createDecider(env = process.env, fetchImpl = fetch, pause = wait)
// -> { backend: 'hosted'|'local'|'none', model: string|null,
//      configured: boolean,                        // a model is set, at either endpoint
//      decide(request): Promise<Answers|null>,     // null on any failure or invalid reply, after two more
//                                                  // tries on a 429, a 5xx, no reply in time or broken JSON
//      fallback(request): Promise<Answers|null>,   // the chat endpoint, or always null
//      chatKeys: Set<string>,                      // question keys that go to the chat endpoint first
//      chatModel(key): string|null }               // the chat model for a key
//
// request: { state, questions: { [key]: Question }, images?: string[], until?: ms }   (System One shape;
//          no new try starts after `until`)
// Question: { type: 'choice', instructions, criteria: { [option]: description } }
//         | { type: 'noul',   instructions, criteria?: { true?, false? } }
//         | { type: 'score',  instructions, criteria: string[] }
// Answers:  { [key]: { type: 'choice', choice, probabilities, confidence }
//                  | { type: 'noul',   yes: number, confidence }      // yes: probability of yes
//                  | { type: 'score',  score: number, confidence } }
//
// Environment:
//   DECISIONS_URL       the full endpoint URL: a hosted decisions API
//                       (https://openrouter.ai/api/alpha/decisions) or a local System One
//                       server (http://127.0.0.1:8090/v1/systemone). A loopback or private
//                       host is reported as 'local', anything else as 'hosted'.
//   DECISIONS_MODEL     model id, needed by hosted APIs.
//   DECISIONS_API_KEY   bearer key, when the server needs one.
//   DECISIONS_IMAGES    "1" when the model reads images; screenshots are then sent with the state.
//   FALLBACK_LLM_URL, FALLBACK_LLM_MODEL, FALLBACK_LLM_API_KEY   optional, OpenAI-compatible chat.
//                       The chat model is asked for {"key": {"answer": ..., "confidence": 0 to 1}};
//                       a bare answer is taken at confidence 0.6. One request per model, 45 s each.
//   DECISIONS_CHAT_KEYS    comma-separated question keys that go to the chat endpoint first.
//   DECISIONS_CHAT_MODELS  JSON { key: model }: the chat model per key, FALLBACK_LLM_MODEL otherwise.

// Puts one request to both endpoints: chatKeys to the chat endpoint and the rest to the decisions
// endpoint, at once. A chat key with no usable answer is put to the decisions endpoint; the rest
// are put to the chat endpoint when the decisions endpoint answers none of them. A decider with
// no chatKeys (a test's fake) is asked decide first, then fallback.
export async function answer(decider, request)
// -> { answers: Answers|null, by: { [key]: 'decision'|'llm' }, models: { [key]: string|null } }
```

### `src/questions.mjs`

```js
export const CONFIDENCE_FLOOR = 0.4;   // a choice below this is low confidence
export const MARGIN_FLOOR = 0.15;      // so is a top-two gap below this
// proceed is not low when the doubt is only between controls: "none" at 0.15 or less.
// button: when the model is sure a refusal is offered (0.8 or more) and still picks none, its
// best guess at the control (0.25 or more) is given, marked low.

export function blockerRequest(blocker, { lang })           // -> request
export function readBlocker(answers, blocker)
// -> { kind, kind_confidence, has_reject, button: number|null, proceed: number|null, low: string[] }
//    proceed: the control that makes a box with no refusal go away (accept, continue, close,
//    or the control that plays the ad on a box that asks for one).

export function endRequest({ wall_text, after_article, lang, visible_chars })   // -> request
export function readEnd(answers)
// -> { level: PaywallLevel|null, end_unclear: number|null, low: string[] }
```

### `src/walk.mjs`

```js
export async function checkSite({ browser, site, agent, decider, options })
// -> SiteResult with lead, scores and findings left null/empty; the caller fills them.
// options: { outDir, proxy, proxyFallback, proxyCountries, max = 3,
//            fetchText, recordDir }
// recordDir (DECISIONS_RECORD): when set, every request put to a model is written there as
// <site>-<visit>-<n>-<step>.json: { site, visit, step, questions, state, answers, by, by_key,
// models, images }, with the pictures it was sent copied beside it under the names in `images`.
// `by_key` and `models` say which endpoint ('decision' or 'llm') and which model answered each
// key; `by` is 'decision', 'llm' or, when no model answered, 'rule'. Nothing is kept of a site
// that reserves its rights, and a new try at a site takes the place of what an earlier one left.
// fetchText defaults to the session's own HTTP client.
// Throws ProxyUnavailable when the proxy itself fails (HTTP 407 or a tunnel error).
export class ProxyUnavailable extends Error {}
```

### `src/score.mjs`, `src/findings.mjs`, `src/report.mjs`

```js
export const RUBRIC_VERSION = 7;
export function score(result)                 // -> { scores: Scores, lead: Lead }
export function lost(result)                  // -> [{ criterion, key, points }], used by findings
export function findings(result, scores)      // -> Finding[]: { criterion, key, text, values, guide }
export const FINDING_KEYS                     // finding key -> names of the values its sentence carries
//    `values` is a flat object of the numbers and strings `text` was built from, {} when it has none.
export function renderReport(result, loadShot)   // -> string (one self-contained HTML page)
//    loadShot(file) -> base64 JPEG or null; without it the report has no pictures
//    The `full` shot is for a person checking the result and is left out of the reader's path.
export function renderIndex(results)          // -> string
```

### `src/cli.mjs`

```
reading-check <article-url>...            check one site from article URLs
reading-check --feed <feed-url>           check one site from its feed
reading-check --input sites.jsonl         check many sites, one JSON SiteInput per line
reading-check collect --out <dir>         build results.jsonl and index.html from <dir>/*.json
reading-check rescore --out <dir>         score again, with no visit, the scored results that
                                          today's rules score otherwise. One from before the floating layers were
                                          recorded is left as it is: it needs a new visit

--out <dir>              output folder (default: out)
--agent <text>           user agent suffix (default names this tool and links this repository)
--agent-token <token>    robots.txt product token (default: mera-news-reading-check)
--proxy <url>            HTTP proxy; may contain {country}       (or READING_CHECK_PROXY)
--proxy-fallback <url>   proxy for countries not in --proxy-countries   (or READING_CHECK_PROXY_FALLBACK)
--proxy-countries <a,b>  countries the {country} proxy serves    (or READING_CHECK_PROXY_COUNTRIES)
--max-age <days>d        batch: skip sites whose result is newer than this
--limit <n>              batch: at most n sites, never-checked first, then oldest result first
--exclude <file>         batch: JSON array of ids to skip
--shard <i>/<n>          batch: only sites whose id hashes to shard i of n
                         (default: CLOUD_RUN_TASK_INDEX / CLOUD_RUN_TASK_COUNT when set)
--concurrency <n>        batch: sites checked at once (default: 2)
```

`main(argv, deps, { log, env })` is exported. `deps` replaces the modules it would import
(`openBrowser`, `checkSite`, `createDecider`, `score`, `RUBRIC_VERSION`, `findings`, `renderReport`, `renderIndex`),
which is how the tests point it at synthetic pages. Exit code 1 means a single site was not rated.

Batch mode writes one `<out>/<id>.json` and one `<out>/<id>/` folder of screenshots per site, and
never a shared file, so many copies can run side by side on one folder. `collect` reads them.
Exit code 3 means the proxy was unavailable, or the decisions or chat endpoint refused the key (401) or had no credit left (402), and the run stopped without recording a result for that site. A 403 stops the run only when the endpoint also refuses a plain question that holds nothing of a page, which is asked once per run; otherwise that question has no answer. A 429, a 5xx, no reply in time and broken JSON are tried twice more, after about 2 and 8 seconds or the longer wait the endpoint asks for, as long as three quarters of the visit's time are not over. A question that still has no answer ends the visit as `error` with the reason `model_no_answer`. The rules decide alone only when no model is set, or the page reserves its rights.

## The reader's path (`src/walk.mjs`)

For each article, in order. A screenshot is taken at every step named in brackets.

1. Load the article. Refuse it if it does not look like an article. A page that loads itself
   again under the walk is walked once more, with the first response's status and headers.
   A bot challenge or a captcha in place of the article (the common firewalls' pages, a captcha
   frame or widget) ends the visit as `blocked` with reason `challenge`.
   A page answered with status 451, or one the reader is sent on to that is short and names
   that status, ends the visit as `blocked` with reason `http_451`. An address that still holds
   the last part of the article's own path is the article, moved, and a 451 written among other
   digits is a count.
2. Wait 2 s [arrive_2s], then to 6 s [arrive_6s]. Record what the first screen holds.
3. While something covers the article: record it [blocked_N], choose a button (a rule first, then
   the model set for the question, then the other endpoint), tap it, record the result [cleared_N]. At most 3
   taps per blocker and 6 per visit. A consent notice with no way to refuse is accepted when the
   kind and the control are sure (a known platform's own accept control, or a model sure of both),
   and the control is not a link to another address. A control that was tapped and left its box
   standing is not the way out: a refusal that did not refuse (it led to an offer, to settings, or
   back to the same notice) counts as none, so the accept path is taken; with no other way the same
   control gets one more tap and no third. When no way out is seen right after a tap, the box is
   looked at once more 1.5 s later: it may be between two states. A tap that sends the reader to
   another page is waited for, the walk comes back, and the page gets the time a fresh one gets to
   put its box up again. A refusal that put an ad with no way out in the notice's
   place (a row of ads to watch) did not refuse either: the page is opened again, once, and the
   accept path is taken there. Whenever the accept path is taken the blocker is stored
   with `has_reject: false`, its `taps_to_clear` counts from the accept tap (the taps before it
   were tries at a refusal that was not one; they stay in `taps` and in taps to read), the 3-tap
   limit does not stop it, and `blocker_N.has_reject` is added to `low_confidence` unless the
   model had said there was no refusal.
   Taps that left something up are remembered for the whole visit, by box and control: once any
   tap has left a notice standing or put up something that led back to it, no other refusal is
   tried on it. A tap after which nothing was up worked and is forgotten: a notice the page shows
   once more is refused again and marked as returned. A box that the
   tool's own tap put up and that led back to an earlier box is taken out of `blockers`, with its
   pictures and its `low_confidence` keys, and its taps are kept under the earlier box: a reader
   who takes the way on never meets it. A box with a sure way on and no refusal of its own that a
   refusal on a consent notice put up is that notice's next screen when it sells or the model
   cannot place it, and, once its way on has cleared it, is one wherever the site's other articles
   meet it. One the model is sure is of another kind is recorded as a box of its own and its way on
   is taken, unless it asks for a sign-up. A box that such a refusal put up and that
   has no way out gets the page opened again, once, like the row of ads.
   A box whose kind the model is unsure of (or reads as one that sells with confidence under 0.8)
   still gets the way on the model names tried before the walk gives up, under the same guard
   against links. A control below the visible part of a box that scrolls inside itself is listed,
   and the box is scrolled to it before the tap. A control under an empty sheet of its own size
   that shows a pointer is tapped through the sheet.
   A thin bar (a quarter of the screen or less) that only stands on a big box's sheet is the
   site's own bar or another notice: its text and controls are left out of the big box unless it
   holds most of the words or lies over one of the box's controls, so its close mark is never
   taken for the box's and its tap is never charged to the box. A bar that says nothing but what
   its controls say is the box's own close mark or row of buttons, shown apart from it, and is
   read with it. A lifted box shown wholly outside
   the lifted box that holds it in the markup is a box of its own. An element with nothing in it
   and nothing drawn covers nothing, though it still takes the touch. A box still up right after
   a tap on it is looked at once more 1.5 s later before anything is tapped again.
   A box the model is sure is an `ad_gate` (the reader is told to watch an ad to go on), with no
   refusal and a sure way on, has that control tapped; a box it only guesses is one is tried like
   any other box. A control that sends the reader to another page played no ad: the walk comes
   back, and the control is no way on. Otherwise the walk looks every 2 s, for 60 s at most, until
   nothing covers the page. While what the ad shows keeps changing (a count, a bar) nothing is
   tapped, since a close mark then gives the reward up and puts the gate back. Whatever has stood
   still for two looks has its way out tapped, once: its one close mark, or else the control a
   model is sure of, so the card an ad ends on and a box of another kind that follows the ad are
   passed under the gate's own entry. An ad that never showed a change gets that tap only after
   30 s; when the tap puts the gate back the ad was not over, so it is played once more and left
   alone until a second wait is over, and only then closed. The wait is stored on the blocker as
   `ad_wait_ms` when anything but the gate was seen after the tap: a box that simply went made
   nobody wait and is a box like any other. The gate seen again after the ad, or anything still up
   when the wait is over, leaves the box not cleared. An ad gate that a refusal on a consent notice put up
   is treated like the row of ads above: the page is opened again and the accept path is taken.
   A box that stays is recorded as not cleared. The outcome is `could_not_clear` when the box locks
   the page or still covers the article at the end, unless a wall was detected, in which case it
   is `wall`. A wall is detected by the page's markup and measured text, or, when a box left
   standing was read as one that asks the reader to subscribe, pay or log in (confidence 0.8 or more), by
   the model's answer to the end-of-article question put for that box's text (`level_by` says who
   answered; under a box that was there at load the characters read are 0). A model that is unsure
   of the level, or says the box is no wall, leaves the visit `could_not_clear`.
   `could_not_clear` is never the outcome without a recorded box that says what it is: when the
   article is covered and no box was recorded, or the only boxes left standing have no words and
   no control, the visit ends as `error` with reason `cover_not_identified`.
   A `could_not_clear` visit is scored under Pop-ups (trigger row plus 15 for a box that
   could not be cleared, counted toward the cap), whoever judged the box; Paywall is not rated for
   it. A box that stays but leaves the article readable is only recorded as not cleared, and is
   charged by its trigger row. A page that reserves rights is judged
   by the rules alone here and at the end.
   A wall the markup declares is stored as `signup` when the model is sure the block after the
   text asks only for a free account. A visit whose clock runs out after the outcome was set to
   `read` or `wall` keeps that outcome and what was measured by then, with `timeout` in
   `low_confidence`. A `read` cut short before the wait at the top was over is not rated under
   Pop-ups (`not_rated: timeout`): what a tap on the text or the wait brings up is not known.
4. Scroll 80% of a screen at a time to the last paragraph [start, middle, end]. The first scroll
   of a visit is a touch, since some pages hold a notice back until the reader touches them. Clear any new
   blocker the same way. Tap a "continue reading" button or next-page link [continue_N] and
   count the taps. A tap that showed no more of the article is not counted and its picture is not kept.
   Screens are measured in the page's own pixels (`innerHeight`): a page with no phone viewport is
   laid out wide and shown small. The article's box ends where a box around it that hides its
   overflow ends. After a tap on a box that came up, the reader scrolls again from where the page
   was held. When the page ends before the article's box does and the article's start is behind
   the reader, the end of the page is the end of the walk. With nothing over the article the walk
   never ends as `could_not_clear`: a page that will not scroll (`page_does_not_scroll`), or an
   article that is not on the page being scrolled, because it scrolls in a box of its own or its
   box cannot be reached (`article_out_of_reach`), ends the visit as `error` with that reason.
   A box that came up after the last scroll is cleared like any other before the end is judged.
   At the end the article must be on screen with nothing over it; when only its last strip is in
   view and that is covered, the check is made once more with a screen of the article in view.
   Only what lies over the page (fixed, sticky or absolute, or shown from a closed shadow tree)
   counts as a cover. Where the article's box holds mostly other blocks of the page's own flow,
   the box is wrong and nothing covers it.
   At the last paragraph the paywall level comes from the page's markup and the measured text when
   they are certain. Otherwise a wall level from the model is obeyed only when the text read is cut
   (clipped, covered, or short of the length the markup declares) or short, under 1500 characters.
   A whole text of 1500 characters or more has level `none` by rule, whatever follows it.
   When no box is found for the article (no ruler result, no `articleBody`, `article`, `main`), the
   box is the nearest ancestor of the headline that holds a screen of content and is not the body.
   The visit then carries `article` in `low_confidence`.
5. Scroll up to a paragraph, clear what comes up at that (a header can come back with an ad in it),
   then tap its plain text once [body_tap]. Nothing should open. Where something still lies over the
   text there is no tap.
6. Scroll back up quickly and wait until the page is quiet, 3 s at least and 10 s at most [linger].
   By then a page has been open for about 20 s. A box that comes later is not seen.
7. Resize once to 320 px wide and check for sideways scroll (`measureStructure` does it).

What floats over the page is looked at (`findLayers`) after 2 s and 6 s, at the start, after every scroll
step, when a box is first met, and after the wait at the top. A big box is cleared before the look,
so it is charged once. The first time the layers together pass the rubric's 30% a picture is kept [layers].

Every screenshot is a 60 quality JPEG at CSS scale, so 412 px wide whatever the device scale factor.
Once per visit, when the article has been read to its end or the walk stops (`wall`,
`could_not_clear`), one more shot is saved [full], "Whole page": the whole document, clipped to
its first 20 screens when it is taller. A failed shot never fails the visit.

The translation facts are read once per site, on the first article that reached its structure step.
A site where no article was read to the end has no translation facts.
If the first article is refused, the others are not visited.

# The reading check rubric

Rubric version: 7

This is how a news article page is judged. It is the single source for every score the tool
reports. `src/score.mjs` implements exactly what is written here, and a result carries the rubric
version it was scored with.

## What is being judged

The page as the publisher serves it, on a phone, with its ads. A good page is one where the reader
never thinks of switching to reader mode. Reader mode is not the goal and earns nothing: it removes
the ads publishers live on. The tool uses a reader-mode parser only as a ruler, to know which part
of the page is the article, and then judges the real page against it. No finding ever tells a
publisher to rely on reader mode or to drop ads.

Only article pages are judged, never a home page or a section page.

## The three lead numbers

These are reported first because they are what a reader feels. They are not scores.

- **Taps to read**: taps needed between opening the article and reaching its last paragraph. 0 is
  the goal. It is the path the tool found, so it can be higher than the true minimum. Every tap is
  listed.
- **First screen**: how the first screen divides between the article, ads, overlays and the site's
  own chrome, and whether the headline is visible. Overlays are everything that floats over the page,
  of any size, except the site's own bars and ads.
- **Scroll cost**: screens of scrolling needed to finish, against screens of actual article.

## The five criteria

Each is scored 0 to 100 per article visit and averaged across the site's visits (up to 2: the newest article and the one that was newest a day earlier).

### 1. Pop-ups and overlays (weight 25)

Two things are judged: a box big enough to cover the article alone, and what floats over the article
together.

**One big box.** An overlay is anything that sits on top of the article and covers more than 30% of the
screen. Start at 100 and subtract, per overlay that is not a compliant consent notice:

| What happened | Points |
|---|---|
| It was there at load | 35 |
| It appeared on scroll | 30 |
| It appeared while the reader was idle | 25 |
| It took more than one tap to clear, or could not be cleared at all. An ad that its close mark only makes smaller could not be cleared, unless what is left is as small as a button | 15 more |
| It came back after being cleared | 15 more |
| The only way past it was to watch an ad | 45 more |

**A box that makes the reader watch an ad.** Some boxes offer one way on: a control that plays an
ad, after which the article can be read. The tool taps it, waits for the ad to end (60 seconds at
most, and once more when an ad that shows no count was closed too early) and reads on, so the
visit is judged like any other that was read. This is the worst box a reader can get past, and it
costs more than a box that appeared the same way and closes: 45 points on top of the row for when
it appeared, where a box that closes adds 30 at most. A box whose control closes it with no ad
shown is a box like any other. The taps the ad takes are not charged again as "more than one tap", and the
visit is not one of the two that cap the overall score at 40. The time the reader was made to wait is recorded. An
ad that is still up when the wait is over leaves a box that could not be cleared. A box of this
kind that also has a close control of its own is closed by that, and is a box like any other.

**Layers together.** Small boxes, bars and ads cover the article as surely as one big box when there
are enough of them, and each has to be closed by itself. Also subtract, once per visit:

| What happened | Points |
|---|---|
| Boxes, ads and the site's own bars cover more than 30% of the screen together, at any one look | 30 |
| More than one floating box or ad in the visit | 15 for each after the first, 45 at most |

- **When it is looked at.** After 2 seconds and 6 seconds, at the start of the article, after every step
  of the scroll, each time a big box is first met, and after the wait back at the top, about 20 seconds
  after the page opened. The result lists every look with its time, the share covered and everything that
  floated at it: its kind, share and place, and whether it has a close control (unknown for an ad whose
  frame does not show one). A big box is in the list too.
- **The share** is the part of the screen under any of them. Where two lie over each other the screen is
  counted once. What an overlay above was charged for is left out.
- **A box is charged once.** One that is small at first and then covers the article alone is charged as an
  overlay from the start, and not for the time it was small. What a layer turns out to be at a later look
  (a notice whose words come late, an ad that loads late) it was at the looks before that too.
- **The site's own bars** are its header at the top edge, up to a quarter of the screen, one
  navigation bar at the bottom edge, up to a tenth of it, and anywhere above the bottom edge what the
  page itself marks as a header, navigation or footer, up to a quarter of it. They are never a box, and by themselves they cost
  nothing, whatever they cover together. Once a box or an ad floats with them they count for the share:
  the reader has only what all of them leave. A bar with something to close is a box, unless it is the
  header with a link to the front page, or to the front page of one language such as `/en/`.
- **What is never counted:** a consent notice that can be refused, and Google's cards "How your data is
  used" and "Privacy and cookie settings", which it shows only where the law asks for them. A small notice is told by its words and by the
  label of its refusal. That works in English, French, German, Dutch, Italian, Spanish, Portuguese,
  Catalan, Galician, Basque, Swedish, Danish, Norwegian, Polish, Russian and Japanese, and in Indonesian,
  Slovak, Czech, Greek, Chinese, Korean, Arabic, Hindi, Bengali, Hungarian, Romanian, Vietnamese and
  Turkish for notices that name cookies. In any other language, or under a label of the site's own
  making, a small notice counts as a box.
- **What counts for the share and not as a box:** anything as small as a button (under 2% of the screen,
  with nothing to close), an ad folded away to a tab under 2%, and an ad that covered the article alone,
  was charged for that above and is still there, smaller, after its close mark was tapped.
- **One is free, a box or an ad.** A small banner that is easy to close is what Google's guidance asks for
  in place of a pop-up. Every further one is one more thing between the reader and the text, and costs
  what a second tap costs above. A page that draws its box again, or shows several in one place, one after
  another or one over another, has one box there. So has an ad slot that fills again at another height, as
  long as the two are never seen together.

Anchor: the Better Ads Standards name 30% of the screen as the line for a large sticky ad on a phone. The
line here is the same, for everything that sticks together.

Also subtract:

| What happened | Points |
|---|---|
| Tapping plain article text opened a new tab, navigated away or raised an overlay | 40 |
| The page asked for notification permission without being asked to | 15 |
| The page raised an app install prompt | 10 |

Anchors: the Better Ads Standards (pop-up ads, prestitial ads, postitial ads with countdown,
full-screen scrollover ads) at https://www.betterads.org/standards/ and Google's guidance on
intrusive interstitials.

**Consent notices.** A cookie or age notice that the law requires is not a pop-up, provided it
offers a way to refuse on its first screen. Its tap still counts in taps to read. It is treated as
an ordinary overlay when it has no way to refuse, when it is "pay or accept", when it carries a
promotion, or when it sends the reader to another page. When the refusal a notice shows does not
refuse (it leads to an offer, to a row of ads to watch, or back to the same notice), the tool
accepts instead, and the notice's taps to clear are counted from the accept tap. A box known for one of
the page's ads, that says nothing of cookies or consent, is an ad whatever stands on it.

### 2. Ads (weight 20)

Ads are fine. Only intrusive ones cost points.

Ad density is the total height of ads inside the article, divided by the height of the article.
Ads above the headline, below the last paragraph and in the site's header or footer are not
counted. A sticky ad counts once.

| Measure | Score |
|---|---|
| Density up to 30% | 100 |
| Density from 30% to 60% | falls in a straight line from 100 to 0 |
| Density above 60% | 0 |

Then subtract:

| What happened | Points |
|---|---|
| A sticky ad covers more than 30% of the screen | 30 |
| A large ad covers the article as the page opens (replaces the row above) | 45 |
| A video plays with sound without being asked to | 30 |
| A video detaches and follows the reader while scrolling | 15 |

**A large ad on opening** is an overlay of section 1 that was there at load, covers more than 30% of the
screen and is an ad: its element or its frame is one the ad lists know, and what it shows was read as an
ad or as a prompt to install an app. A notice, a wall, a sign-up or a list of more stories in such a frame
is not one, and neither is a box no ad list knows, such as an offer of the publisher's own. An ad that
stands between the paragraphs and scrolls with them is never one, whatever its size.

It costs points under Pop-ups for lying over the article, as every box does, and here for the size of the
ad, as a sticky ad does. A site where both articles open on one, and nothing else is wrong, ends 18
points lower; where one of the two does, 9 points lower. The result names the look it was met at and the
share of the screen it covered.

Anchor: the Better Ads Standards for the mobile web.

**Ads that were not served are not "no ads".** A tool visiting a page is often shown fewer ads
than a reader. The tool reads the ad slots the page declares and how many were filled. If fewer
than half were filled, Ads is not rated for that visit, with the reason `ads_not_served`. When every
article opened on a large ad it is rated all the same, for that ad and nothing else.

### 3. Paywall on first open (weight 20)

A paywall is not a fault. Meeting one on the very first article is, because no reader subscribes
for a month to read one story.

| What a first-time reader gets | Score |
|---|---|
| The full article | 100 |
| The full article, with a notice that free articles are limited | 90 |
| The article only after a free sign-up | 50 |
| The opening lines, then a wall | 20 |
| A wall and nothing else | 0 |

When the page's markup declares the wall, the opening lines count as read from 300 visible
characters on, about 50 words. Scripts differ in how much a character says, so a Han, kana or
Hangul character counts as three: a paragraph of Japanese, Chinese or Korean of 100 characters is
as much reading as 300 letters of an alphabet. Every other script is counted one for one.

All of a site's visits share one browser session, so a meter that counts articles is seen as a
reader would see it. "Limited free articles" is recorded only when the page says so or declares it
in its markup. Markup that honestly declares paywalled content (`isAccessibleForFree`) is noted in
the report.

**A paywall shown as a box.** A wall put up as a box over the page is charged under Paywall and
under Pop-ups. A paywall is not a fault, but putting it up as a box over the page is an
interruption of its own.

Anchor: Google's flexible sampling guidance.

### 4. Page structure (weight 20)

Start at 100 and subtract:

| What was found | Points |
|---|---|
| The first paragraph starts more than 1.5 screens down | 20 |
| Less than half of what the reader scrolls through is the article | 20 |
| Less than a third of it is the article (replaces the row above) | 35 |
| The article is interrupted more than 3 times by other blocks | 10 |
| A "continue reading" button hides part of the article | 10 each, 20 at most |
| The article is split over several pages | 10 |
| Where the article ends is unclear (0 clear to 4 very unclear) | 5 per step |
| The page scrolls sideways at phone width | 15 |
| The page scrolls sideways at 320 px wide | 5 |
| Body text is smaller than 16 px | 10 (20 below 14 px) |
| Body text fails the contrast minimum | 10 |
| More than 5 tap targets in the article are too small | 5 |

Anchors: WCAG 2.2, success criteria 1.4.10 (reflow), 1.4.3 (contrast) and 2.5.8 (target size).

### 5. Translatability (weight 15)

Many readers read news in a language that is not their own. A browser or a reading app translates
a page by reading the article's text and its language from the page itself. This criterion checks
that both can be read. Start at 100 and subtract:

| What was found | Points |
|---|---|
| The page or the article is marked not to be translated | 60 |
| The page does not declare its language | 15 |
| The declared language is not the language of the text | 15 |
| More than 20% of the article's text is images of text | 30 |

- **Marked not to be translated:** the article sits inside an element with `translate="no"` or the
  class `notranslate`, which a text reader in the page skips. Google's
  `<meta name="google" content="notranslate">` stops only Google's own translators and costs nothing.
- **Language:** a translator detects the language from the text and falls back to the declared one
  when it cannot tell, so a missing or wrong declaration costs points. A language the tool cannot
  tell is never a mismatch.
- **Images of text:** a picture of a page of text holds no text to read.

No translation service is asked. Whether a given translator offers the article's language is not
the publisher's to change, and costs nothing.

Anchors: WCAG 2.2, success criteria 3.1.1 (language of page) and 1.4.5 (images of text), and the
W3C internationalisation guidance on the `translate` attribute.

No criterion goes below 0.

## The overall score

The weighted mean of the criteria that were rated, with the weights rescaled over those criteria.
There is an overall score only when Pop-ups and overlays was rated on at least one visit. Ads, a
paywall or the structure alone say nothing about what stood between the reader and the article, so
a site with only those has no overall score. Its rated criteria are still reported.

**Cap.** The overall score is 40 at most when either of these is true:

- The Pop-ups and overlays score is under 50. A free article with a tidy layout and few ads does not make
  up for boxes that keep coming between the reader and the text. The report says so next to the score.
- On 2 or more of the site's visits, a blocking overlay took more than one tap to clear or could not
  be cleared (a box passed by watching its ad is not one), or the reader met a wall with nothing readable.

## What is never scored

- **A page that opened is scored as it opened.** When an overlay locks the page, or still covers
  the article at the end, and no way to clear it was found, the visit's outcome is
  `could_not_clear`. That is what a reader meets, so it is scored under Pop-ups whoever or whatever
  judged the box (a decision model at any confidence, the built-in rules, or no model at all): the
  row for when it appeared plus the 15 points for a box that could not be cleared. It counts toward
  the overall cap like a box that took more than one tap. A box that stays while the article is
  still read to its end is charged by its trigger row alone. Paywall is not rated for a
  `could_not_clear` visit, because nothing was read and no wall was identified. Only a wall that was
  actually detected is scored as a wall. A wall the model is not sure of is not rated.
  A box that asks the reader to subscribe, pay or log in and cannot be closed is a wall, not a
  pop-up that would not close: when the model is sure the box is one, it is asked which wall, and
  the visit is scored under Paywall at that level. The box is still charged under Pop-ups by the
  row for when it appeared.
  `could_not_clear` always means a box that the tool recorded and could tell something about
  stood over the article. A visit where nothing did and the tool could not follow the article to
  its end (the page would not scroll, or the article was not on the page being scrolled), or where
  the article was covered by something the tool could not identify (no box was recorded, or only
  one with no words and no control, reason `cover_not_identified`), is an `error` visit with a
  reason and carries no score.
- **Speed.** Load time, layout shift and tap response are measured in a slowed-down test browser
  that may sit behind a proxy. They are reported as diagnostics and never scored. A page too heavy
  to be read in time that way is read once more at full speed, and its result says so.
- **Not rated.** A site with no result has a reason and no score:
  - `blocked`: the site refused the visit (a 403, a bot challenge or captcha, or robots.txt), served
    something else in place of its feed, or was down.
  - `no_articles`: no article links could be found, or every link the feed gave led to a page that is gone.
  - `not_an_article`: the page given is a home or section page, or the link leads to a file that is not
    a web page, such as a PDF or a bare XML file (reason `not_a_web_page`).
  - `excluded`: the site is on the exclusion list the tool was given.
  - `error`: the tool failed.

  A site that was reached and had article pages has its criteria rated, and an overall score when
  Pop-ups is one of them. Within it, a criterion is not
  rated for a visit only for its own reason: `ads_not_served`, a translate pass that could not be
  run, `could_not_clear` for Paywall, or `timeout` for Pop-ups when a visit that read the article
  ran out of time before the wait at the top was done.

## Confidence

Some judgements are made by a decision model: what kind of overlay this is, which button clears
it, what kind of wall stopped the reader, how clear the article's end is. Each answer comes with a
probability. An answer below the confidence floor is listed in the result as low confidence. With
no decision model at all, the tool uses its built-in rules alone and marks those judgements low
confidence. When a model is set and gives no answer, also when asked again, the visit is an `error` with the
reason `model_no_answer` and carries no score: the rules alone may judge the same page differently.

A page that reserves text and data mining rights is never sent to a model. It is judged by the
built-in rules alone, and the result says so.

## Changing the rubric

Any change to a threshold, a point value, a weight or a cap raises the rubric version. Scores are
computed from stored facts, so old results can be scored again under a new version without
visiting the site, as long as they hold the facts. Results from before rubric 7 do not say what floated
over the article beside a big box: they keep their score and their version until the next visit.

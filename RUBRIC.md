# The reading check rubric

Rubric version: 4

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
  own chrome, and whether the headline is visible.
- **Scroll cost**: screens of scrolling needed to finish, against screens of actual article.

## The five criteria

Each is scored 0 to 100 per article visit and averaged across the site's visits (up to 2: the newest article and the one that was newest a day earlier).

### 1. Pop-ups and overlays (weight 25)

An overlay is anything that sits on top of the article and covers more than 30% of the screen.
Start at 100 and subtract, per overlay that is not a compliant consent notice:

| What happened | Points |
|---|---|
| It was there at load | 35 |
| It appeared on scroll | 30 |
| It appeared while the reader was idle | 25 |
| It took more than one tap to clear, or could not be cleared at all | 15 more |
| It came back after being cleared | 15 more |
| The only way past it was to watch an ad | 45 more |

**A box that makes the reader watch an ad.** Some boxes offer one way on: a control that plays an
ad, after which the article can be read. The tool taps it, waits for the ad to end (60 seconds at
most, and once more when an ad that shows no count was closed too early) and reads on, so the
visit is judged like any other that was read. This is the worst box a reader can get past, and it
costs more than a box that appeared the same way and closes: 45 points on top of the row for when
it appeared, where a box that closes adds 30 at most. A box whose control closes it with no ad
shown is a box like any other. The taps the ad takes are not charged again as "more than one tap", and the
visit does not count toward the overall cap. The time the reader was made to wait is recorded. An
ad that is still up when the wait is over leaves a box that could not be cleared. A box of this
kind that also has a close control of its own is closed by that, and is a box like any other.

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
accepts instead, and the notice's taps to clear are counted from the accept tap.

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
| A video plays with sound without being asked to | 30 |
| A video detaches and follows the reader while scrolling | 15 |

Anchor: the Better Ads Standards for the mobile web.

**Ads that were not served are not "no ads".** A tool visiting a page is often shown fewer ads
than a reader. The tool reads the ad slots the page declares and how many were filled. If fewer
than half were filled, Ads is not rated for that visit, with the reason `ads_not_served`.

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

Many readers read news in a language that is not their own. Start at 100 and subtract:

| What was found | Points |
|---|---|
| The page or the article is marked not to be translated | 60 |
| The page does not declare its language | 15 |
| The declared language is not the language of the text | 15 |
| More than 20% of the article's text is images of text | 30 |
| Text cannot be selected | 20 |
| The Google Translate website could not translate the article | 40 |
| Chrome on Android could not translate the article | 40 |
| Safari on iPhone cannot translate the article's language | 40 |

A reader translates a page in one of three ways, and each is checked:

- **The Google Translate website.** The tool gives Google the address the article opened at, after
  the server's redirects and before any script on the page moved the reader on. A page whose script
  sends the reader out of Google's copy, back to the untranslated page, was not translated.
- **Chrome on Android.** Chrome translates the page in place with Google's translate element. The
  tool loads the same element into the article page, where the reader landed, and asks for the
  target language.
- **Safari on iPhone.** Apple translates on the device, between a fixed set of languages. The tool
  looks the article's language up in Apple's list. A language Apple does not translate costs the
  points even though the site cannot change it: the reader still cannot read the page. A language
  the tool cannot tell costs nothing.

A non-English page is tested into English. An English page is tested into Hindi. If a translate
pass could not be run at all, nothing is subtracted for it and the report says the pass was not
run.

Anchors: WCAG 2.2, success criteria 3.1.1 (language of page) and 1.4.5 (images of text), and the
W3C internationalisation guidance on the `translate` attribute.

No criterion goes below 0.

## The overall score

The weighted mean of the criteria that were rated, with the weights rescaled over those criteria.
There is an overall score whenever at least one criterion was rated.

**Cap.** The overall score is capped at 40 when, on 2 or more of the site's visits, either a
blocking overlay took more than one tap to clear or could not be cleared (a box passed by watching its ad is not one), or the reader met a wall with nothing readable.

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
  - `not_an_article`: the page given is a home or section page.
  - `excluded`: the site is on the exclusion list the tool was given.
  - `error`: the tool failed.

  A site that was reached and had article pages always has a score. Within it, a criterion is not
  rated for a visit only for its own reason: `ads_not_served`, a translate pass that could not be
  run, `could_not_clear` for Paywall, or `timeout` for Pop-ups when a visit that read the article
  ran out of time before the wait at the top was done.

## Confidence

Some judgements are made by a decision model: what kind of overlay this is, which button clears
it, what kind of wall stopped the reader, how clear the article's end is. Each answer comes with a
probability. An answer below the confidence floor is listed in the result as low confidence. With
no decision model at all, the tool uses its built-in rules alone and marks those judgements low
confidence.

A page that reserves text and data mining rights is never sent to a model. It is judged by the
built-in rules alone, and the result says so.

## Changing the rubric

Any change to a threshold, a point value, a weight or a cap raises the rubric version. Scores are
computed from stored facts, so old results can be scored again under a new version without
visiting the site.

# mera-news-reading-check

A tool that opens a news article the way a phone reader would and rates how easy the page is to read.

## Where this fits

Most people want [the app](https://github.com/Mera-News/mera-app), or to [run Mera News themselves](https://github.com/Mera-News/mera-news-pod), and neither needs this repository.\
This repository is for publishers who want to check their own article pages, and for developers who want to improve the check.

It taps through whatever is in the way and reports pop-ups, ads, paywall on first open, page structure and translatability, with a screenshot at each step. It needs no account and works with no AI model.

It judges the page as it is served, ads included. It never asks anyone to rely on reader mode, and no finding tells a publisher to drop ads. A reader-mode parser is used only as a ruler, to find which part of the page is the article.

## Try it

Node 22 or newer.

```
git clone https://github.com/Mera-News/mera-news-reading-check
cd mera-news-reading-check && npm install     # a postinstall step fetches Chromium
npm run check -- https://example.com/news/some-article
# or: npm run check -- --feed https://example.com/rss
open out/report.html
```

On Linux, run `npx playwright install-deps chromium` once, or use the Dockerfile.

Pass an article URL or a feed. A home page or a section page is refused, not scored.

## A first change

A small notice with a way to refuse is recognised by the words on its buttons. In a language that is not covered, it counts as an ordinary box. Add the refusal wording for one more language to `REFUSAL` in [`src/detect/overlays.mjs`](src/detect/overlays.mjs), taken from a published consent tool, with a test page under `test/`.

## What the report shows

- The site, when it was checked and from where.
- The overall score and three numbers a reader feels: taps to read, how the first screen is divided, and how far the reader scrolls against how much article there is.
- Five criteria, each with a bar. Open one to see what was measured and what cost points.
- The reader's path: a screenshot at each step, with every tap the tool made.
- What to fix first, with a link to a guide for each item.
- A last line with the speed readings (shown, never scored), the rubric version, and what judged the page.

A site the tool could not judge shows the reason and no score. A failure of the tool is never turned into a low score.

## How the tool identifies itself

It sends a real phone user agent with its own name and a link to this repository added. It reads robots.txt and obeys it, and it honours rights reservations (the `tdm-reservation` header, meta tag and `/.well-known/tdmrep.json`). It does not hide, solve captchas or retry through other addresses after a refusal. A site that refuses is reported as blocked.

## Documentation

- [Options, proxies, many sites and Docker](docs/running.md)
- [A decision model (optional)](docs/models.md), for the judgements the built-in rules are not sure of
- [The rubric](RUBRIC.md): the rules and every point value
- [How the code is laid out](ARCHITECTURE.md)
- [The method on mera.news](https://mera.news/en/docs/reading-check)

## Contributing

Bug reports, ideas and pull requests are welcome. See the [contributing guide](https://github.com/Mera-News/.github/blob/main/CONTRIBUTING.md). Run `npm test` before you open a pull request. Report a security problem to contact@mera.news, not in a public issue.

Follow Mera News on [LinkedIn](https://www.linkedin.com/company/mera-labs-b-v/), [Instagram](https://www.instagram.com/mera_news_nl), [X](https://x.com/meranewsnl), [YouTube](https://www.youtube.com/@MeraLabsBV) and [Reddit](https://www.reddit.com/r/MeraNews/). It is made by [Abhijeet Chakraborty](https://www.linkedin.com/in/abhijeet1403/) in Amsterdam.

## Licence and name

Copyright Mera Labs B.V.

This code is open source under the GNU Affero General Public License v3.0 (AGPL-3.0-only). See [LICENSE](LICENSE) and [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES). The vendored EasyList in `lists/` is used under its GPL option.

The licence does not cover the Mera News name and logo. "Mera News" is filed as an EU trademark and is not registered.

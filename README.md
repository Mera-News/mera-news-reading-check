# mera-news-reading-check

This tool opens a news article the way a phone reader would, taps through whatever is in the way, and rates how easy the page is to read. It reports pop-ups, ads, paywall on first open, page structure and translatability, with a screenshot at each step. It needs no account and works with no AI model.

It judges the page as it is served, ads included. It never asks anyone to rely on reader mode, and no finding tells a publisher to drop ads. A reader-mode parser is used only as a ruler, to find which part of the page is the article.

## Quick start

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

## What the report shows

- The site, when it was checked and from where.
- The overall score and three numbers a reader feels: taps to read, how the first screen is divided, and how far the reader scrolls against how much article there is.
- Five criteria, each with a bar. Open one to see what was measured and what cost points.
- The reader's path: a screenshot at each step, with every tap the tool made.
- What to fix first, with a link to a guide for each item.
- A last line with the speed readings (shown, never scored), the rubric version, and what judged the page.

A site the tool could not judge shows the reason and no score. A failure of the tool is never turned into a low score.

## Options

```
--out <dir>              output folder (default: out)
--feed <url>             take two articles from a feed: the newest, and the newest of a day earlier
--input <file>           batch mode, one JSON site per line
--agent <text>           text added to the browser's user agent
--agent-token <token>    product token used for robots.txt
--proxy <url>            HTTP proxy, may contain {country}
--proxy-fallback <url>   proxy for countries not in --proxy-countries
--proxy-countries <a,b>  countries the {country} proxy serves
--no-translate-pass      skip the Google Translate and Chrome translate passes
--max-age <n>d           batch: skip sites checked more recently than this
--limit <n>              batch: at most n sites
--exclude <file>         batch: JSON array of ids to skip
--shard <i>/<n>          batch: only sites whose id falls in shard i of n
--concurrency <n>        batch: sites checked at once (default: 2)
```

## A decision model (optional)

Some judgements need reading an overlay or a wall: what kind of box it is, which button closes it, what stopped the reader. Built-in rules make them first. A decision model is asked only when the rules are not certain, and it can only pick from the options it is given. With no model, the report still works and marks those judgements low confidence.

A hosted decisions API:

```
export DECISIONS_URL=https://openrouter.ai/api/alpha/decisions
export DECISIONS_MODEL=<model id>
export DECISIONS_API_KEY=<key>
```

A local model:

```
llama-server -hf ggml-org/Kev-4B-GGUF -c 4096 -np 1 --port 8090
export DECISIONS_URL=http://127.0.0.1:8090/v1/systemone
```

Set `DECISIONS_IMAGES=1` if the model reads images. A page that reserves text and data mining rights is never sent to any model.

## Models

The tool asks six questions, each under a key. Four are asked about a box that covers the article:

| Key | Question |
|---|---|
| `kind` | What kind of box is it: consent, newsletter, paywall, app prompt, notification, ad, ad gate, age gate or other. |
| `has_reject` | Does the box offer, on this screen, a way to refuse or to go on without accepting. |
| `button` | Which control gets the reader back to the article without accepting, paying, signing up or watching an ad. |
| `proceed` | Which control makes the box go away when it offers no refusal. |

Two are asked at the end of the article:

| Key | Question |
|---|---|
| `level` | Does the block after the text stop the reader, and how: none, metered, sign-up, lead-in or hard wall. |
| `end_unclear` | How clear it is where the article ends, from 0 to 4. |

Two endpoints can answer them. The decisions endpoint (`DECISIONS_URL`, above) returns a probability with each answer. The chat endpoint is any OpenAI-compatible chat completions API; it is asked for a confidence from 0 to 1 with each answer, and an answer that comes without one is taken at 0.6.

| Variable | What it does |
|---|---|
| `DECISIONS_URL`, `DECISIONS_MODEL`, `DECISIONS_API_KEY` | The decisions endpoint, its model and its key. |
| `DECISIONS_IMAGES` | `1` sends the screenshot of a box to the decisions endpoint. The chat endpoint always gets it. |
| `FALLBACK_LLM_URL`, `FALLBACK_LLM_MODEL`, `FALLBACK_LLM_API_KEY` | The chat endpoint, its default model and its key. |
| `DECISIONS_CHAT_KEYS` | Question keys, separated by commas, that go to the chat endpoint first. The others go to the decisions endpoint first. |
| `DECISIONS_CHAT_MODELS` | JSON such as `{"kind":"<model id>"}`: the chat model for a key. A key not named uses `FALLBACK_LLM_MODEL`. |

A request that holds keys for both endpoints is split, sent to both at once and merged. A chat key that gets no usable answer from its model is put to the decisions endpoint, whatever the chat endpoint answered for the other keys. The other keys are put to the chat endpoint when the decisions endpoint answers none of them. With `DECISIONS_CHAT_KEYS` unset, every question goes to the decisions endpoint and the chat endpoint is asked only when that fails. A decisions request is given 15 seconds and a chat request 45.

The result says who answered: `judged_with.by_key` names the model that last answered each question key that was asked, or `null` where no model answered. A model that was given no name is written as the endpoint it answered on, `decision` or `llm`.

### Keeping what the model was asked

Set `DECISIONS_RECORD=<folder>` to keep every request the tool puts to a model. Each request is one JSON file in that folder, named `<site>-<visit>-<n>-<step>.json`, holding the site id, the visit number, the step, the questions in full, the state, the answers that came back, which endpoint and model answered each key (`decision` for the decisions endpoint, `llm` for the chat endpoint) and the names of the screenshots, which are copied beside it. The same requests can then be put to another model. It is off unless set. Nothing is kept of a site that reserves its rights, and checking a site again replaces what was kept of it.

## Using a proxy

```
npm run check -- --proxy http://user:pass@proxy.example:8080 https://example.com/news/some-article
```

`--proxy` may contain `{country}`, which is replaced by the site's country when that country is in `--proxy-countries`. Other sites use `--proxy-fallback`. The environment variables `READING_CHECK_PROXY`, `READING_CHECK_PROXY_FALLBACK` and `READING_CHECK_PROXY_COUNTRIES` do the same. If the proxy itself fails, the run stops with exit code 3 and records nothing for that site.

## How the tool identifies itself

It sends a real phone user agent with its own name and a link to this repository added. It reads robots.txt and obeys it, and it honours rights reservations (the `tdm-reservation` header, meta tag and `/.well-known/tdmrep.json`). It does not hide, solve captchas or retry through other addresses after a refusal. A site that refuses is reported as blocked.

## Many sites

Give `--input` a file with one JSON object per line, for example:

```
{"id":"example.com","feed_url":"https://example.com/rss","country":"us"}
{"id":"example.org","urls":["https://example.org/news/a-story"]}
```

Each site writes `out/<id>.json` and its own folder with `report.html` and screenshots, never a file shared with another site, so several copies can run on one folder. `out/<id>.json` is the report file to compare with a published report. Sites that were never checked go first, then the oldest results. Combine `--max-age`, `--limit` and `--shard` to split a large list across runs. `--shard` defaults to `CLOUD_RUN_TASK_INDEX` and `CLOUD_RUN_TASK_COUNT` when both are set.

Then build a table of everything in the folder:

```
npm run collect -- --out out
```

This writes `out/results.jsonl`, one line per site, and `out/index.html`.

Google takes a machine that asks it for many pages for a bot, and the two Google translation checks then record `challenge` and score nothing. Run them again on the folder from fewer machines at once, then collect again:

```
npm run retranslate -- --out out --concurrency 1
```

Only checks that did not run for a reason outside the page (a challenge, a failed load, a timeout, or `--no-translate-pass`) run again, and only those sites are scored again, with `checked_at` set to the time of the rerun. It takes `--shard` like a batch run. Each check gives up after 40 seconds at most.

## Docker

```
docker build -t reading-check .
docker run --rm -v "$PWD/out:/app/out" reading-check https://example.com/news/some-article
```

## How the scores work

The rules and every point value are in [RUBRIC.md](RUBRIC.md). How the code is laid out is in [ARCHITECTURE.md](ARCHITECTURE.md).

## Licence

AGPL-3.0-only. See [LICENSE](LICENSE) and [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES). The vendored EasyList in `lists/` is used under its GPL option.

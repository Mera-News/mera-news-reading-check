# Options, proxies, many sites and Docker

[Back to the README](../README.md)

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
--max-age <n>d           batch: skip sites checked more recently than this
--limit <n>              batch: at most n sites
--exclude <file>         batch: JSON array of ids to skip
--shard <i>/<n>          batch: only sites whose id falls in shard i of n
--concurrency <n>        batch: sites checked at once (default: 2)
```

## Using a proxy

```
npm run check -- --proxy http://user:pass@proxy.example:8080 https://example.com/news/some-article
```

`--proxy` may contain `{country}`, which is replaced by the site's country when that country is in `--proxy-countries`. Other sites use `--proxy-fallback`. The environment variables `READING_CHECK_PROXY`, `READING_CHECK_PROXY_FALLBACK` and `READING_CHECK_PROXY_COUNTRIES` do the same. If the proxy itself fails, the run stops with exit code 3 and records nothing for that site.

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

After a change to the rubric, score a folder of results again without visiting the sites, then collect again:

```
npm run rescore -- --out out
```

Only scored results that today's rules score otherwise change, with `checked_at` set to the time of the rescore. A result from before rubric 7 does not say what floated over the article, so it is left as it is until the next visit.

## Docker

```
docker build -t reading-check .
docker run --rm -v "$PWD/out:/app/out" reading-check https://example.com/news/some-article
```

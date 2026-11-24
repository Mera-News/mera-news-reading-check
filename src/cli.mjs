#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileId, shardOf } from './ids.mjs';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const TOKEN = 'mera-news-reading-check';
const REPO = 'https://github.com/Mera-News/mera-news-reading-check';
const CRITERIA = ['popups', 'ads', 'paywall', 'structure', 'translation'];
const NAMES = { popups: 'Pop-ups', ads: 'Ads', paywall: 'Paywall', structure: 'Page structure', translation: 'Translatability' };

const OPTIONS = {
  out: { type: 'string', default: 'out' },
  feed: { type: 'string' },
  input: { type: 'string' },
  agent: { type: 'string', default: `compatible; ${TOKEN}/${pkg.version}; +${REPO}` },
  'agent-token': { type: 'string', default: TOKEN },
  proxy: { type: 'string' },
  'proxy-fallback': { type: 'string' },
  'proxy-countries': { type: 'string' },
  'no-translate-pass': { type: 'boolean', default: false },
  'max-age': { type: 'string' },
  limit: { type: 'string' },
  exclude: { type: 'string' },
  shard: { type: 'string' },
  concurrency: { type: 'string', default: '2' },
};

const USAGE = `Usage:
  reading-check <article-url>...        check one site from article URLs
  reading-check --feed <feed-url>       check one site from its feed
  reading-check --input sites.jsonl     check many sites, one JSON object per line
  reading-check collect --out <dir>     build results.jsonl and index.html from <dir>/*.json
  reading-check retranslate --out <dir> run again the translation checks that could not run, such as
                                        when Google took the machine for a bot, and score again
Options: --out --agent --agent-token --proxy --proxy-fallback --proxy-countries
         --no-translate-pass --max-age <n>d --limit <n> --exclude <file> --shard <i>/<n> --concurrency <n>`;

class UsageError extends Error {}

async function realDeps() {
  const [{ openBrowser }, { checkSite, retranslate }, { createDecider }, { score }, { findings }, { renderReport, renderIndex }] =
    await Promise.all(['browser', 'walk', 'decide', 'score', 'findings', 'report'].map((m) => import(`./${m}.mjs`)));
  return { openBrowser, checkSite, retranslate, createDecider, score, findings, renderReport, renderIndex };
}

// The walk throws its own class; matching by name keeps this file free of a static import of it.
const isProxyDown = (e) => e?.constructor?.name === 'ProxyUnavailable';

const readJson = async (path) => {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
};

function parseShard(text) {
  const m = /^(\d+)\/(\d+)$/.exec(text ?? '');
  if (!m || +m[2] < 1 || +m[1] >= +m[2]) throw new UsageError(`--shard must look like 0/4, got "${text}"`);
  return { i: +m[1], n: +m[2] };
}

function parseMaxAge(text) {
  const m = /^(\d+(?:\.\d+)?)d$/.exec(text);
  if (!m) throw new UsageError(`--max-age must look like 7d, got "${text}"`);
  return +m[1] * 86400e3;
}

const posInt = (text, flag) => {
  if (!/^\d+$/.test(text) || +text < 1) throw new UsageError(`${flag} must be a whole number of 1 or more`);
  return +text;
};

function siteFromArgs(positionals, feed) {
  if (feed && positionals.length) throw new UsageError('Pass article URLs or --feed, not both.');
  const first = feed ?? positionals[0];
  let id;
  try {
    id = new URL(first).hostname;
  } catch {
    throw new UsageError(`Not a URL: ${first}`);
  }
  return feed ? { id, feed_url: feed } : { id, urls: positionals };
}

async function readSites(path) {
  const lines = (await readFile(path, 'utf8')).split('\n');
  const sites = [];
  lines.forEach((line, n) => {
    if (!line.trim()) return;
    let site;
    try {
      site = JSON.parse(line);
    } catch {
      throw new UsageError(`${path} line ${n + 1} is not valid JSON`);
    }
    if (typeof site?.id !== 'string' || !site.id) throw new UsageError(`${path} line ${n + 1} has no id`);
    sites.push(site);
  });
  return sites;
}

// Excluded, then the shard, then too recent, then never-checked first and oldest first, then the limit.
async function pickSites(sites, v, env, out) {
  let list = sites;
  if (v.exclude) {
    const skip = new Set(JSON.parse(await readFile(v.exclude, 'utf8')));
    list = list.filter((s) => !skip.has(s.id));
  }
  const shardText = v.shard ?? (env.CLOUD_RUN_TASK_INDEX != null && env.CLOUD_RUN_TASK_COUNT != null ? `${env.CLOUD_RUN_TASK_INDEX}/${env.CLOUD_RUN_TASK_COUNT}` : null);
  if (shardText) {
    const { i, n } = parseShard(shardText);
    list = list.filter((s) => shardOf(s.id, n) === i);
  }
  const maxAge = v['max-age'] ? parseMaxAge(v['max-age']) : null;
  const limit = v.limit ? posInt(v.limit, '--limit') : Infinity;
  const aged = await Promise.all(
    list.map(async (site) => {
      const t = Date.parse((await readJson(join(out, `${fileId(site.id)}.json`)))?.checked_at);
      return { site, t: Number.isNaN(t) ? null : t };
    }),
  );
  const now = Date.now();
  return aged
    .filter(({ t }) => maxAge == null || t == null || now - t >= maxAge)
    .sort((a, b) => (a.t ?? -Infinity) - (b.t ?? -Infinity))
    .slice(0, limit)
    .map((x) => x.site);
}

function errorResult(site, err, decider) {
  return {
    id: site.id,
    input: site,
    tool_version: pkg.version,
    checked_at: new Date().toISOString(),
    status: 'error',
    reason: String(err?.message ?? err).slice(0, 300),
    egress: { via: 'direct', country: null, fell_back: false },
    judged_with: { backend: decider.backend, model: decider.model, fallback_llm: false, by_key: {} },
    rights_reserved: false,
    visits: [],
    translation: null,
    lead: null,
    scores: null,
    findings: [],
  };
}

async function writeResult(result, out, d) {
  const id = fileId(result.id);
  const dir = join(out, id);
  await mkdir(dir, { recursive: true });
  const loadShot = async (file) => (await readFile(join(dir, file)).catch(() => null))?.toString('base64') ?? null;
  const shots = new Map();
  for (const v of result.visits) for (const s of v.shots ?? []) shots.set(s.file, await loadShot(s.file));
  const html = d.renderReport(result, (file) => shots.get(file) ?? null);
  await writeFile(join(out, `${id}.json`), JSON.stringify(result, null, 2));
  await writeFile(join(dir, 'report.html'), html);
  return { dir, html };
}

function summary(r, log) {
  log(`${r.id}: ${r.status}${r.reason ? ` (${r.reason})` : ''}`);
  if (!r.scores) return;
  const { lead, scores } = r;
  const n = (x) => (x == null ? 'unknown' : Math.round(x));
  const pct = (x) => `${Math.round(x * 100)}%`;
  log(`Taps to read: ${lead.taps_to_read ?? 'unknown'}`);
  if (lead.first_screen) {
    const f = lead.first_screen;
    log(`First screen: article ${pct(f.article)}, ads ${pct(f.ads)}, overlay ${pct(f.overlay)}, site chrome ${pct(f.chrome)}`);
  } else log('First screen: unknown');
  if (lead.scroll_cost) log(`Scroll cost: ${lead.scroll_cost.scroll_screens.toFixed(1)} screens to finish, ${lead.scroll_cost.article_screens.toFixed(1)} of article`);
  else log('Scroll cost: unknown');
  log(`Overall: ${n(scores.overall)}${scores.capped ? ' (capped at 40)' : ''}`);
  for (const c of CRITERIA) {
    const s = scores.criteria[c];
    log(`  ${NAMES[c]}: ${s.score == null ? `not rated (${s.not_rated})` : n(s.score)}`);
  }
}

async function runSite(site, ctx) {
  const { d, out, browser, decider, agent, options } = ctx;
  let result;
  try {
    result = await d.checkSite({ browser, site, agent, decider, options });
    const { scores, lead } = d.score(result);
    result.scores = scores;
    result.lead = lead;
    result.findings = scores ? d.findings(result, scores) : [];
  } catch (e) {
    if (isProxyDown(e)) throw e;
    result = errorResult(site, e, decider);
  }
  return { result, ...(await writeResult(result, out, d)) };
}

// After Google takes the machine for a bot it keeps doing so for a while: wait before the next site.
const CHALLENGE_PAUSE_MS = 120_000;

async function retranslateAll(out, v, env, d, log) {
  const shardText = v.shard ?? (env.CLOUD_RUN_TASK_INDEX != null && env.CLOUD_RUN_TASK_COUNT != null ? `${env.CLOUD_RUN_TASK_INDEX}/${env.CLOUD_RUN_TASK_COUNT}` : null);
  const shard = shardText ? parseShard(shardText) : null;
  const queue = (await readdir(out)).filter((f) => f.endsWith('.json')).sort();
  const agent = { token: v['agent-token'], suffix: v.agent };
  const browser = queue.length ? await d.openBrowser() : null;
  const worker = async () => {
    while (queue.length) {
      const result = await readJson(join(out, queue.shift()));
      if (!result?.id || (shard && shardOf(result.id, shard.n) !== shard.i)) continue;
      const ran = await d.retranslate({ browser, result, agent, outDir: out });
      if (!ran.length) continue;
      const { scores, lead } = d.score(result);
      Object.assign(result, { scores, lead, findings: scores ? d.findings(result, scores) : [] });
      await writeResult(result, out, d);
      const t = result.translation;
      log(`${result.id}: ${ran.map((k) => `${k} ${t[k].ran ? (t[k].translated ? 'translated' : 'not translated') : t[k].reason}`).join(', ')}`);
      if (ran.some((k) => t[k].reason === 'challenge')) await new Promise((r) => setTimeout(r, CHALLENGE_PAUSE_MS));
    }
  };
  try {
    await Promise.all(Array.from({ length: posInt(v.concurrency, '--concurrency') }, worker));
  } finally {
    await browser?.close();
  }
  return 0;
}

async function collect(out, d, log) {
  const names = (await readdir(out)).filter((f) => f.endsWith('.json')).sort();
  const results = (await Promise.all(names.map((f) => readJson(join(out, f))))).filter((r) => r?.id);
  const rows = results.map((r) => {
    const c = r.scores?.criteria;
    return {
      id: r.id,
      status: r.status,
      reason: r.reason ?? null,
      checked_at: r.checked_at,
      overall: r.scores?.overall ?? null,
      criteria: Object.fromEntries(CRITERIA.map((k) => [k, c?.[k]?.score ?? null])),
      lead: r.lead ?? null,
      egress: r.egress ?? null,
    };
  });
  await writeFile(join(out, 'results.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
  await writeFile(join(out, 'index.html'), d.renderIndex(results));
  log(`${results.length} sites. Index: ${join(out, 'index.html')}`);
  return 0;
}

export async function main(argv, deps, { log = console.log, env = process.env } = {}) {
  let v, positionals;
  try {
    ({ values: v, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true }));
    const d = deps ?? (await realDeps());
    const out = v.out;
    if (positionals[0] === 'collect' && !v.feed && !v.input) return await collect(out, d, log);
    if (positionals[0] === 'retranslate' && !v.feed && !v.input) return await retranslateAll(out, v, env, d, log);

    const agent = { token: v['agent-token'], suffix: v.agent };
    const options = {
      outDir: out,
      proxy: v.proxy ?? env.READING_CHECK_PROXY ?? null,
      proxyFallback: v['proxy-fallback'] ?? env.READING_CHECK_PROXY_FALLBACK ?? null,
      proxyCountries: (v['proxy-countries'] ?? env.READING_CHECK_PROXY_COUNTRIES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      translatePass: !v['no-translate-pass'],
      recordDir: env.DECISIONS_RECORD || null,
    };
    const concurrency = posInt(v.concurrency, '--concurrency');

    let sites, single;
    if (v.input) {
      if (v.feed || positionals.length) throw new UsageError('Use --input alone.');
      sites = await pickSites(await readSites(v.input), v, env, out);
    } else if (v.feed || positionals.length) {
      sites = [siteFromArgs(positionals, v.feed)];
      single = true;
    } else throw new UsageError(USAGE);

    const browser = sites.length ? await d.openBrowser() : null;
    const ctx = { d, out, browser, decider: d.createDecider(), agent, options };
    let code = 0;
    let stop = false;
    const queue = [...sites];
    const worker = async () => {
      while (!stop && queue.length) {
        const site = queue.shift();
        try {
          const { result, dir } = await runSite(site, ctx);
          if (single) {
            await writeFile(join(out, 'report.html'), await readFile(join(dir, 'report.html')));
            summary(result, log);
            if (result.status === 'not_an_article') log('That page is not an article. Pass an article URL or --feed.');
            log(`Report: ${join(out, 'report.html')}`);
            if (result.status !== 'rated') code = 1;
          } else log(`${result.id}: ${result.status}${result.scores?.overall != null ? ` ${Math.round(result.scores.overall)}` : ''}`);
        } catch (e) {
          if (!isProxyDown(e)) throw e;
          stop = true;
          code = 3;
          log(`${site.id}: the proxy is unavailable. Stopping; nothing was recorded for this site.`);
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(concurrency, sites.length) }, worker));
    } finally {
      await browser?.close();
    }
    return code;
  } catch (e) {
    if (!(e instanceof UsageError) && e?.code !== 'ERR_PARSE_ARGS_UNKNOWN_OPTION' && e?.code !== 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') throw e;
    console.error(e.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}

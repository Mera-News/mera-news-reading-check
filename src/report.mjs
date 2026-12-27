import { DEDUCTIONS, RUBRIC_VERSION } from './score.mjs';
import { fileId } from './ids.mjs';

const REPO = 'https://github.com/Mera-News/mera-news-reading-check';
const CRITERIA = ['popups', 'ads', 'paywall', 'structure', 'translation'];
const NAMES = { popups: 'Pop-ups and overlays', ads: 'Ads', paywall: 'Paywall on first open', structure: 'Page structure', translation: 'Translatability' };
const WHY = {
  blocked: 'The site refused the visit.',
  no_articles: 'No article links could be found.',
  not_an_article: 'The page given is not an article. Pass an article URL or a feed.',
  excluded: 'The site is on the exclusion list.',
  error: 'The check failed.',
  ads_not_served: 'The page was shown fewer ads than it declares.',
  could_not_clear: 'An overlay stayed and no way to close it was found.',
  timeout: 'The visit ran out of time before this could be measured.',
};

const LAYERS = { bar: 'The site\'s own bar', ad: 'Floating ad', consent: 'Consent notice with a refusal', button: 'Floating button', box: 'Floating box' };

const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pct = (x) => (typeof x === 'number' ? `${Math.round(x * 100)}%` : 'unknown');
const num = (x, d = 1) => (typeof x === 'number' ? String(+x.toFixed(d)) : 'unknown');
const yn = (x) => (x == null ? 'unknown' : x ? 'yes' : 'no');
const dl = (rows) => `<dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;

const CSS = `:root{--bg:#fff;--fg:#1c1c1e;--mute:#6b6b70;--line:#e3e3e6;--card:#f6f6f8;--bar:#2f6fed}
@media(prefers-color-scheme:dark){:root{--bg:#111113;--fg:#f2f2f4;--mute:#a0a0a8;--line:#2c2c30;--card:#1b1b1e;--bar:#6b9cff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{max-width:760px;margin:0 auto;padding:24px 16px}h1{font-size:1.4rem;margin:0 0 4px;overflow-wrap:anywhere}h2{font-size:1.1rem;margin:32px 0 12px}
p{margin:4px 0}.mute{color:var(--mute);font-size:.9rem}.lead{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-top:16px}
.card{background:var(--card);border-radius:12px;padding:12px 14px}.big{font-size:2rem;font-weight:600;line-height:1.1}
details{border-top:1px solid var(--line)}summary{cursor:pointer;padding:12px 0;display:grid;grid-template-columns:1fr auto;gap:4px 12px;list-style:none}
summary::-webkit-details-marker{display:none}.bar{grid-column:1/-1;height:8px;border-radius:4px;background:var(--line);overflow:hidden}.bar i{display:block;height:100%;background:var(--bar)}
.body{padding:0 0 12px}dl{display:grid;grid-template-columns:minmax(120px,40%) 1fr;gap:2px 12px;margin:8px 0;font-size:.9rem}dt{color:var(--mute)}dd{margin:0;overflow-wrap:anywhere}
ul{padding-left:20px}.strip{display:flex;gap:12px;overflow-x:auto;padding-bottom:8px}figure{margin:0;flex:0 0 150px}figure img{width:150px;border-radius:8px;border:1px solid var(--line);display:block}
figcaption{font-size:.8rem;color:var(--mute);margin-top:4px}.none{width:150px;height:260px;border:1px dashed var(--line);border-radius:8px;display:grid;place-items:center;font-size:.8rem;color:var(--mute)}
a{color:var(--bar)}table{border-collapse:collapse;width:100%;font-size:.9rem}th,td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line)}.wide{overflow-x:auto}`;

const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;

const visitLabel = (r, v, i) => (r.visits.length > 1 ? `Visit ${i + 1}: ` : '') + (v.headline || v.url);

function facts(r, c) {
  const out = [];
  r.visits.forEach((v, i) => {
    const t = visitLabel(r, v, i);
    if (c === 'popups') {
      const rows = [['Outcome', v.outcome]];
      v.blockers.forEach((b, n) => {
        rows.push([`Overlay ${n + 1}`, `${b.kind}, seen ${b.trigger === 'tap' ? 'after a tap' : b.trigger === 'load' ? 'at load' : `on ${b.trigger}`}, covers ${pct(b.coverage)}, ${b.compliant_consent ? 'compliant consent notice, ' : ''}taps to clear ${b.taps_to_clear ?? 'never cleared'}${b.ad_wait_ms != null ? `, the reader waited ${Math.round(b.ad_wait_ms / 1000)} s on an ad` : ''}${b.returned ? ', came back' : ''}`]);
        if (b.text) rows.push(['Its words', b.text]);
      });
      if (!v.blockers.length) rows.push(['Overlays', 'none']);
      if (v.looks?.length) {
        const worst = v.looks.reduce((a, l) => (l.floating > a.floating ? l : a));
        rows.push(['Covered by floating layers', `${pct(worst.floating)} at most (${worst.step})${worst.covered > worst.floating ? `, ${pct(worst.covered)} with the site's own bars` : ''}`]);
      }
      for (const l of v.layers ?? []) rows.push([LAYERS[l.kind], `${pct(l.share)} of the screen, first seen at ${l.first_seen}${l.close ? ', can be closed' : ''}${l.text ? `: ${l.text.slice(0, 80)}` : ''}`]);
      if (v.body_tap) rows.push(['Tap on plain text opened something', yn(v.body_tap.new_tab || v.body_tap.navigated || v.body_tap.overlay)]);
      rows.push(['Asked for notifications', yn(v.native_asks?.notification)], ['Offered an app install', yn(v.native_asks?.install)]);
      out.push([t, rows]);
    } else if (c === 'ads' && v.ads) {
      const a = v.ads;
      out.push([t, [['Ad slots declared / filled', `${a.declared_slots} / ${a.filled_slots}`], ['Ads served', yn(a.served)], ['Ad density in the article', pct(a.density)], ['Largest sticky ad', pct(a.sticky_max_share)], ['Video with sound', yn(a.autoplay_sound)], ['Video follows the reader', yn(a.docking_video)]]]);
    } else if (c === 'paywall' && v.paywall) {
      const p = v.paywall;
      out.push([t, [['What the reader got', p.level], ['Judged by', p.level_by], ['Markup says free', yn(p.markup_free)], ['Characters visible', p.visible_chars], ['Characters expected', p.expected_chars ?? 'unknown']]]);
    } else if (c === 'structure' && v.structure) {
      const s = v.structure;
      out.push([t, [['First paragraph', `${num(s.first_paragraph_screens)} screens down`], ['Article length', `${num(s.article_screens)} screens`], ['Scrolled to the end', `${num(s.scroll_screens)} screens`], ['Interruptions', s.interruptions], ['Continue reading buttons', s.continue_buttons], ['Pages', s.pages], ['End unclear (0 to 4)', s.end_unclear ?? 'unknown'], ['Sideways scroll', yn(s.sideways_scroll)], ['Sideways scroll at 320 px', yn(s.sideways_scroll_320)], ['Body text', s.body_font_px == null ? 'unknown' : `${s.body_font_px} px`], ['Contrast failures', s.contrast_failures], ['Small tap targets', s.small_targets]]]);
    }
  });
  const tr = r.translation;
  if (c === 'translation' && tr) {
    out.push(['', [['Marked not to translate', yn(tr.notranslate)], ['Language declared', tr.lang_declared ?? 'none'], ['Language detected', tr.lang_detected ?? 'unknown'], ['They match', yn(tr.lang_matches)], ['Text as images', pct(tr.text_as_image_share)]]]);
  }
  return out.map(([t, rows]) => (t ? `<p><strong>${esc(t)}</strong></p>` : '') + dl(rows)).join('');
}

function criterion(r, c) {
  const s = r.scores.criteria[c];
  const rated = s.score != null;
  const dedu = s.deductions.length
    ? `<p>What cost points</p><ul>${s.deductions.map((k) => `<li>${esc(DEDUCTIONS[k]?.label ?? k)}</li>`).join('')}</ul>`
    : rated ? '<p>Nothing cost points.</p>' : '';
  return `<details><summary><span>${esc(NAMES[c])}</span><strong>${rated ? Math.round(s.score) : 'Not rated'}</strong>${rated ? `<span class="bar"><i style="width:${Math.max(0, Math.min(100, s.score))}%"></i></span>` : ''}</summary>
<div class="body">${rated ? '' : `<p>${esc(WHY[s.not_rated] ?? s.not_rated ?? 'Not judged.')}</p>`}${facts(r, c)}${dedu}</div></details>`;
}

function path(r, loadShot) {
  const blocks = r.visits.map((v, i) => {
    const figs = (v.shots ?? []).filter((s) => s.step !== 'full').map((s) => {
      const b64 = loadShot(s.file);
      return `<figure>${b64 ? `<img alt="${esc(s.label)}" src="data:image/jpeg;base64,${esc(b64)}">` : '<div class="none">no screenshot</div>'}<figcaption>${esc(s.label)}</figcaption></figure>`;
    }).join('');
    const taps = v.taps.length ? `<ol>${v.taps.map((t) => `<li>${esc(t.purpose)}: ${esc(t.label)}</li>`).join('')}</ol>` : '<p class="mute">No taps.</p>';
    return `<p><strong>${esc(visitLabel(r, v, i))}</strong> <span class="mute">${esc(v.outcome)}${v.reason ? `, ${esc(v.reason)}` : ''}</span></p><div class="strip">${figs}</div>${taps}`;
  });
  return `<h2>The reader's path</h2>${blocks.join('') || '<p class="mute">No page was opened.</p>'}`;
}

export function renderReport(result, loadShot = () => null) {
  const r = result;
  const where = r.egress ? (r.egress.via === 'proxy' ? `through a proxy${r.egress.country ? ` in ${r.egress.country}` : ''}` : 'directly') : 'from an unknown place';
  const head = `<h1>${esc(r.id)}</h1><p class="mute">Checked ${esc(r.checked_at)}, ${esc(where)}${r.egress?.fell_back ? ', after the proxy was refused' : ''}.</p>`;
  const run = `<p class="mute">Run it yourself: <code>npm run check -- ${esc(r.input?.feed_url ? `--feed ${r.input.feed_url}` : r.input?.urls?.[0] ?? '<article-url>')}</code> from <a href="${REPO}">${REPO}</a></p>`;
  if (!r.scores) {
    const why = [WHY[r.status], r.reason].filter(Boolean).join(' ');
    return page(`${r.id} reading check`, `${head}<div class="card"><p class="big">Not rated</p><p>${esc(why)}</p></div>${r.visits.length ? path(r, loadShot) : ''}${run}`);
  }
  const { scores, lead } = r;
  const f = lead?.first_screen;
  const sc = lead?.scroll_cost;
  const lows = r.visits.flatMap((v) => v.low_confidence ?? []);
  const speed = r.visits.map((v) => v.speed).filter(Boolean);
  const first = (k) => speed.map((s) => s[k]).find((x) => x != null);
  const judged = `${r.judged_with?.model ? `a decision model (${r.judged_with.model}, ${r.judged_with.backend})` : 'built-in rules only'}${r.judged_with?.fallback_llm ? ' and a fallback model' : ''}${lows.length ? `, ${lows.length} low-confidence judgements` : ''}${r.rights_reserved ? '. The site reserves text and data mining rights, so no model saw the page' : ''}`;
  const fix = r.findings.length
    ? `<ul>${r.findings.map((x) => `<li>${esc(x.text)} ${/^https?:\/\//.test(x.guide) ? `<a href="${esc(x.guide)}">How to fix it</a>` : ''}</li>`).join('')}</ul>`
    : '<p>Nothing to fix.</p>';
  return page(`${r.id} reading check`, `${head}
<div class="lead"><div class="card"><div class="big">${scores.overall == null ? 'Not rated' : Math.round(scores.overall)}</div><div class="mute">Overall${scores.capped ? `, capped at 40${scores.criteria.popups.score < 50 ? ' because Pop-ups is under 50' : ''}` : ''}${scores.overall == null ? ', too few criteria could be judged' : ''}</div></div>
<div class="card"><div class="big">${esc(lead?.taps_to_read ?? 'unknown')}</div><div class="mute">Taps to read</div></div>
<div class="card"><div>${f ? `Article ${pct(f.article)}, ads ${pct(f.ads)}, overlay ${pct(f.overlay)}, site chrome ${pct(f.chrome)}` : 'unknown'}</div><div class="mute">First screen</div></div>
<div class="card"><div>${sc ? `${num(sc.scroll_screens)} screens to finish, ${num(sc.article_screens)} of article` : 'unknown'}</div><div class="mute">Scroll cost</div></div></div>
<h2>The five criteria</h2>${CRITERIA.map((c) => criterion(r, c)).join('')}
${path(r, loadShot)}
<h2>What to fix first</h2>${fix}
<p class="mute">Speed, not scored: largest paint ${num(first('lcp_ms'), 0)} ms, layout shift ${num(first('cls'), 3)}, tap response ${num(first('tap_response_ms'), 0)} ms${speed.some((s) => s.throttled) ? ', measured with a slowed CPU' : ''}. Rubric version ${esc(scores.rubric_version ?? RUBRIC_VERSION)}. Judged by ${esc(judged)}.</p>${run}`);
}

export function renderIndex(results) {
  const rank = (r) => r.scores?.overall ?? -1;
  const rows = [...results].sort((a, b) => rank(b) - rank(a) || a.id.localeCompare(b.id)).map((r) => {
    const c = r.scores?.criteria;
    const cell = (x) => `<td>${x == null ? '-' : Math.round(x)}</td>`;
    return `<tr><td><a href="${esc(encodeURIComponent(fileId(r.id)))}/report.html">${esc(r.id)}</a></td><td>${r.scores?.overall == null ? esc(r.reason ?? r.status) : Math.round(r.scores.overall)}</td>${CRITERIA.map((k) => cell(c?.[k]?.score)).join('')}<td>${esc(r.lead?.taps_to_read ?? '-')}</td><td>${esc(String(r.checked_at ?? '').slice(0, 10))}</td></tr>`;
  });
  return page('Reading check results', `<h1>Reading check results</h1><p class="mute">${results.length} sites, best first. Sites that could not be rated come last.</p><div class="wide"><table><thead><tr><th>Site</th><th>Overall</th>${CRITERIA.map((k) => `<th>${esc(NAMES[k].split(' ')[0])}</th>`).join('')}<th>Taps</th><th>Checked</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
}

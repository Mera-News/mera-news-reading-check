import test from 'node:test';
import assert from 'node:assert/strict';
import { renderReport, renderIndex } from '../src/report.mjs';

const BAD = '<script>alert(1)</script>';
const crit = (score) => ({ score, deductions: [], ...(score == null ? { not_rated: 'ads_not_served' } : {}) });

function result(over = {}) {
  return {
    id: `site${BAD}.com`,
    input: { id: 'x', urls: [`https://x.com/a${BAD}`] },
    tool_version: '0.1.0',
    checked_at: '2026-11-18T10:00:00.000Z',
    status: 'rated',
    egress: { via: 'proxy', country: BAD, fell_back: false },
    judged_with: { backend: 'none', model: null, fallback_llm: false },
    rights_reserved: false,
    visits: [{
      url: 'https://x.com/a', final_url: 'https://x.com/a', http_status: 200, headline: BAD, outcome: 'read', taps_to_read: 1,
      taps: [{ step: 'blocked_1', purpose: 'dismiss', label: BAD, chosen_by: 'rule' }],
      first_screen: null, body_tap: null, native_asks: { notification: false, install: false },
      blockers: [{ step: 'blocked_1', trigger: 'load', kind: 'other', kind_by: 'rule', kind_confidence: 1, coverage: 0.5, text: BAD, frame: 'top', has_reject: null, compliant_consent: false, taps_to_clear: 1, cleared: true, returned: false }],
      ads: null, paywall: { level: BAD, level_by: 'rule', markup_free: null, visible_chars: 10, expected_chars: null },
      structure: null, speed: { lcp_ms: 1200, cls: 0.1, tap_response_ms: null, throttled: true },
      shots: [{ step: 'start', file: 'start.jpg', label: BAD }, { step: 'end', file: 'end.jpg', label: 'End' }, { step: 'full', file: 'full.jpg', label: 'Whole page' }],
      low_confidence: [BAD],
    }],
    translation: { notranslate: false, lang_declared: BAD, lang_detected: 'eng', lang_matches: true, text_as_image_share: 0, selection_blocked: false, pass: { ran: false, target: null, translated: null, reason: BAD } },
    lead: { taps_to_read: 1, first_screen: { article: 0.5, ads: 0.1, overlay: 0, chrome: 0.4 }, scroll_cost: { scroll_screens: 5, article_screens: 3 } },
    scores: { rubric_version: 3, overall: 71.4, capped: false, criteria: { popups: { score: 65, deductions: ['overlay_at_load', BAD] }, ads: crit(null), paywall: crit(100), structure: crit(90), translation: crit(95) } },
    findings: [{ criterion: 'popups', key: BAD, text: BAD, guide: 'javascript:alert(1)' }, { criterion: 'ads', key: 'k', text: 'ok', guide: 'https://mera.news/docs/guide/ads' }],
    ...over,
  };
}

test('hostile text is escaped in every field', () => {
  const html = renderReport(result(), (f) => (f === 'start.jpg' ? `AA"><script>x</script>` : null));
  assert.ok(!html.includes('<script'), 'no raw script tag');
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('a screenshot is embedded through loadShot and a missing one is marked', () => {
  const html = renderReport(result(), (f) => (f === 'start.jpg' ? '/9j/QUJD' : null));
  assert.ok(html.includes('src="data:image/jpeg;base64,/9j/QUJD"'));
  assert.ok(html.includes('no screenshot'));
  assert.ok(!/<link|<script|src="http|url\(http/.test(html), 'no external requests');
});

test('the whole-page shot is for a person checking the result and stays out of the reader path', () => {
  const html = renderReport(result(), () => '/9j/QUJD');
  assert.ok(!html.includes('Whole page'));
  assert.equal(html.split('data:image/jpeg').length - 1, 2);
});

test('the page says when the overall is capped, and when Pop-ups is why', () => {
  const page = (popups, capped = true) => renderReport(result({ scores: { ...result().scores, overall: 40, capped, criteria: { ...result().scores.criteria, popups: crit(popups) } } }));
  assert.ok(page(48).includes('Overall, capped at 40 because Pop-ups is under 50'));
  assert.ok(page(65).includes('Overall, capped at 40<'));
  assert.ok(!page(65, false).includes('capped'));
});

test('the page shows the scores, the not rated reason and the diagnostics line', () => {
  const html = renderReport(result());
  assert.ok(html.includes('71'));
  assert.ok(html.includes("The reader's path"));
  assert.ok(html.includes('What to fix first'));
  assert.ok(html.includes('Not rated'));
  assert.ok(html.includes('The page was shown fewer ads than it declares.'));
  assert.ok(html.includes('not scored'));
  assert.ok(html.includes('built-in rules only'));
});

test('a not-rated site shows its reason and no score', () => {
  const html = renderReport(result({ status: 'blocked', reason: 'robots', scores: null, lead: null, visits: [], findings: [] }));
  assert.ok(html.includes('Not rated'));
  assert.ok(html.includes('The site refused the visit.'));
  assert.ok(html.includes('robots'));
  assert.ok(!html.includes('<details'));
  assert.ok(!html.includes('Overall'));
});

test('the index sorts by overall, not-rated last, and links each report', () => {
  const a = result({ id: 'a.com' });
  const b = result({ id: 'b.com' });
  b.scores = { ...b.scores, overall: 90 };
  const c = result({ id: 'c.com', status: 'blocked', reason: 'robots', scores: null, lead: null });
  const html = renderIndex([c, a, b]);
  const at = (s) => html.indexOf(s);
  assert.ok(at('b.com') < at('a.com') && at('a.com') < at('c.com'));
  assert.ok(/href="a\.com-[0-9a-f]{8}\/report\.html"/.test(html));
  assert.ok(renderIndex([result()]).includes('&lt;script&gt;'));
});

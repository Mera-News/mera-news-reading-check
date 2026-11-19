import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright';
import { locateArticle } from '../../src/detect/structure.mjs';
import { readPaywall } from '../../src/detect/paywall.mjs';

const SENTENCE = 'The council met on Tuesday to vote on the harbour plan after months of argument between traders and residents. ';
const text = (i) => `Paragraph ${i}. ${SENTENCE}${SENTENCE}`.trim();
const paras = (n, from = 1) => Array.from({ length: n }, (_, i) => `<p>${text(from + i)}</p>`).join('');
const ld = (data) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'NewsArticle', ...data })}</script>`;
const shell = (body, head = '') => `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Harbour plan</title>${head}</head><body><h1>Harbour plan passes</h1>${body}</body></html>`;
const wall = '<div class="wall"><h2>Subscribe to keep reading</h2><form><input type="email"><button>Start a trial</button></form></div>';

let browser;
before(async () => {
  browser = await chromium.launch();
});
after(() => browser.close());

async function read(t, html) {
  const context = await browser.newContext(devices['Pixel 7']);
  t.after(() => context.close());
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: html }));
  const page = await context.newPage();
  await page.goto('https://news.test/story');
  const article = await locateArticle(page);
  return { page, article, facts: await readPaywall(page, article) };
}

test('markup that says the article is free gives none', async (t) => {
  const { facts } = await read(t, shell(`<div id="body">${paras(6)}</div>`, ld({ isAccessibleForFree: true })));
  assert.equal(facts.rule_level, 'none');
  assert.equal(facts.markup_free, true);
  assert.equal(facts.visible_chars, 6 * text(1).length);
  assert.equal(facts.expected_chars, null);
});

test('the full declared length with nothing over it gives none', async (t) => {
  const articleBody = Array.from({ length: 6 }, (_, i) => text(i + 1)).join(' ');
  const { facts } = await read(t, shell(`<div id="body">${paras(6)}</div>`, ld({ articleBody })));
  assert.equal(facts.rule_level, 'none');
  assert.equal(facts.markup_free, null);
  assert.equal(facts.expected_chars, articleBody.length);
});

test('paywalled markup with the rest hidden gives lead_in and the wall text', async (t) => {
  const head = ld({ isAccessibleForFree: 'False', hasPart: { '@type': 'WebPageElement', isAccessibleForFree: 'False', cssSelector: '.paid' } });
  const { facts } = await read(t, shell(`<div id="body">${paras(2)}<div class="paid" style="display:none">${paras(6, 3)}</div>${wall}</div>`, head));
  assert.equal(facts.rule_level, 'lead_in');
  assert.equal(facts.markup_free, false);
  assert.equal(facts.visible_chars, 2 * text(1).length);
  assert.equal(facts.wall_text, 'Subscribe to keep reading Start a trial');
});

test('paywalled markup with the text clipped to a few lines gives hard', async (t) => {
  const head = ld({ isAccessibleForFree: false, wordCount: 900 });
  const { facts } = await read(t, shell(`<div id="body" style="max-height:60px;overflow:hidden;line-height:20px;font-size:16px">${paras(6)}</div>${wall}`, head));
  assert.equal(facts.rule_level, 'hard');
  assert.equal(facts.expected_chars, 5400);
  assert.ok(facts.visible_chars > 0 && facts.visible_chars < 300);
  assert.match(facts.wall_text, /^Subscribe to keep reading/);
});

test('paywalled microdata with no article on the page gives hard', async (t) => {
  const { article, facts } = await read(t, shell(
    `<div itemscope itemtype="https://schema.org/NewsArticle"><meta itemprop="isAccessibleForFree" content="false">
     <div itemprop="hasPart" itemscope><meta itemprop="cssSelector" content=".paid"></div><p>Paragraph 1.</p>${wall}</div>`));
  assert.equal(article, null);
  assert.deepEqual(facts, { rule_level: 'hard', markup_free: false, visible_chars: 0, expected_chars: null, wall_text: '', cut: true });
});

test('silent markup leaves the level to the decision model', async (t) => {
  const { facts } = await read(t, shell(`<div id="body">${paras(3)}</div>${wall}`));
  assert.equal(facts.rule_level, null);
  assert.equal(facts.markup_free, null);
  assert.match(facts.wall_text, /^Subscribe to keep reading/);
  assert.ok(facts.wall_text.length <= 500);
});

test('paywalled markup with nothing cut is not certain', async (t) => {
  const { facts } = await read(t, shell(`<div id="body">${paras(6)}</div>`, ld({ isAccessibleForFree: false })));
  assert.equal(facts.rule_level, null);
  assert.equal(facts.markup_free, false);
});

// One paragraph shown, the rest held back, in a script that puts a word in a character or two.
const JA = '市議会は火曜日の夜、古い橋をどうするかを決めるために集まり、川の両岸から多くの人が傍聴に訪れた。';
const KO = '시의회는 화요일 저녁 오래된 다리를 어떻게 할지 결정하기 위해 모였고 강 양쪽에서 많은 주민이 방청하러 왔다. ';
const paidHead = '<meta charset="utf-8">' + ld({ isAccessibleForFree: false, hasPart: { '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: '.paid' } });
const cutAfter = (shown, rest) => shell(`<div id="body"><p>${shown}</p><div class="paid" style="display:none">${`<p>${rest}</p>`.repeat(8)}</div>${wall}</div>`, paidHead);

test('a full paragraph in Japanese or Korean before the wall is a lead-in, and a line of it is not', async (t) => {
  for (const [name, sentence] of [['ja', JA], ['ko', KO]]) {
    const paragraph = sentence.repeat(4);
    assert.ok(paragraph.length > 150 && paragraph.length < 300, `${name} ${paragraph.length}`);
    const full = await read(t, cutAfter(paragraph, paragraph));
    assert.deepEqual([name, full.facts.rule_level, full.facts.visible_chars], [name, 'lead_in', paragraph.trim().length]);
    const line = await read(t, cutAfter(sentence, paragraph));
    assert.deepEqual([name, line.facts.rule_level], [name, 'hard']);
  }
});

test('a script written with spaces is measured as before: under 300 characters is no lead-in', async (t) => {
  const shown = SENTENCE.repeat(2).trim();
  assert.ok(shown.length > 150 && shown.length < 300);
  const { facts } = await read(t, cutAfter(shown, text(1)));
  assert.deepEqual([facts.rule_level, facts.visible_chars], ['hard', shown.length]);
  const more = await read(t, cutAfter(SENTENCE.repeat(3).trim(), text(1)));
  assert.equal(more.facts.rule_level, 'lead_in');
});

test('a paragraph of 599 letters shown at half is a lead-in, as the rounded count of 300 says', async (t) => {
  const p = SENTENCE.repeat(6).slice(0, 599);
  assert.equal(p.trim().length, 599);
  const head = ld({ isAccessibleForFree: false, wordCount: 900 });
  const { facts } = await read(t, shell(`<div id="body" style="max-height:100px;overflow:hidden"><p style="height:200px;margin:0;overflow:hidden">${p}</p>${paras(6)}</div>${wall}`, head));
  assert.deepEqual([facts.visible_chars, facts.rule_level], [300, 'lead_in']);
});

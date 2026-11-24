import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSite, retranslate } from '../../src/walk.mjs';
import { score } from '../../src/score.mjs';
import { HINDI, articlePage, openFakeWeb } from './site.mjs';

const agent = { token: 'mera-news-reading-check', suffix: 'compatible; mera-news-reading-check/test' };

// The AMP plugin's phone redirect: a script that sends a phone reader to an absolute address.
const toAmp = (host) => `<script>if (!location.search.includes('amp=1') && /Android|Mobile/.test(navigator.userAgent))
  addEventListener('DOMContentLoaded', () => location.replace('https://${host}/story?amp=1'));</script>`;

// What stands in for Chrome's own page translation: Google's translate element. It puts the
// article in Hindi when its language list is changed, except on a page it is told to leave alone.
const ELEMENT = `window.google = { translate: { TranslateElement: function (options, id) {
  const select = document.createElement('select');
  select.className = 'goog-te-combo';
  select.innerHTML = '<option value=""></option>';
  // Google fills the list in a moment after the box appears.
  setTimeout(() => select.insertAdjacentHTML('beforeend', '<option value="hi">Hindi</option><option value="en">English</option>'), 300);
  select.addEventListener('change', () => {
    if (!select.value || location.hostname === 'stuck.test') return;
    document.querySelector('article').innerHTML = ${JSON.stringify(HINDI)};
  });
  document.getElementById(id).append(select);
} } };
const cb = new URL(document.currentScript.src).searchParams.get('cb');
window[cb]();`;

// Google's page view, keyed by the address it was given.
function google(url) {
  const u = new URL(url);
  if (u.pathname === '/translate_a/element.js') return { contentType: 'text/javascript', body: ELEMENT };
  const target = u.searchParams.get('u');
  // Google's copy of a page that runs the phone redirect: the redirect leaves Google for the publisher's own page.
  if (target === 'https://amp.test/story') return articlePage({ head: toAmp('amp.test') });
  return articlePage({ body: HINDI });
}

const KANNADA = 'ಬೆಂಗಳೂರು ನಗರದಲ್ಲಿ ಇಂದು ಬೆಳಿಗ್ಗೆಯಿಂದ ಭಾರೀ ಮಳೆ ಸುರಿಯುತ್ತಿದ್ದು, ಹಲವು ರಸ್ತೆಗಳಲ್ಲಿ ನೀರು ತುಂಬಿದೆ. ನಗರ ಪಾಲಿಕೆ ಹಳೆಯ ಸೇತುವೆಯ ದುರಸ್ತಿ ಮುಂದಿನ ತಿಂಗಳು ಆರಂಭವಾಗಲಿದೆ ಎಂದು ಹೇಳಿದೆ. ';

const routes = {
  translate: google,
  'https://plain.test/story': articlePage(),
  'https://amp.test/story': articlePage({ head: toAmp('amp.test') }),
  'https://amp.test/story?amp=1': articlePage(),
  'https://stuck.test/story': articlePage(),
  'https://kannada.test/story': articlePage({ body: `<p>${KANNADA.repeat(12)}</p>` }).replace('<html lang="en">', '<html lang="kn">'),
};

let web;
let outDir;
before(async () => {
  web = await openFakeWeb(routes);
  outDir = await mkdtemp(join(tmpdir(), 'reading-check-translation-'));
});
after(() => web?.browser.close());

// No box appears on these pages, so only the end-of-article question is asked.
const choice = (c) => ({ type: 'choice', choice: c, probabilities: { [c]: 0.9 }, confidence: 0.9 });
const decider = {
  backend: 'local', model: 'fake', calls: [], fallback: async () => null,
  decide: async () => ({ level: choice('none'), end_unclear: { type: 'score', score: 0, confidence: 0.9 } }),
};

async function check(host) {
  const site = { id: host, urls: [`https://${host}/story`] };
  const result = await checkSite({ browser: web.browser, site, agent, decider, options: { outDir, translatePass: true, fetchText: web.fetchText } });
  return { t: result.translation, criteria: score(result).scores?.criteria, result };
}

describe('the three ways a reader translates', { concurrency: 3 }, () => {
  it('translates a clean page in all three', async () => {
    const { t, criteria } = await check('plain.test');
    assert.deepEqual(t.pass, { ran: true, target: 'hi', translated: true });
    assert.deepEqual(t.in_page, { ran: true, target: 'hi', translated: true });
    assert.deepEqual(t.apple, { source: 'en', target: 'hi', supported: true });
    assert.deepEqual(criteria.translation, { score: 100, deductions: [] });
  });

  it('fails Google Translate on a page whose phone redirect leaves Google, and Chrome still translates it', async () => {
    const { t, criteria } = await check('amp.test');
    assert.equal(t.pass.translated, false);
    assert.equal(t.pass.left, true);
    assert.equal(t.in_page.translated, true);
    assert.deepEqual(criteria.translation, { score: 60, deductions: ['translate_failed'] });
  });

  it('fails Chrome on Android when the page stays in its own language', async () => {
    const { t, criteria } = await check('stuck.test');
    assert.deepEqual(t.in_page, { ran: true, target: 'hi', translated: false });
    assert.deepEqual(criteria.translation, { score: 60, deductions: ['android_failed'] });
  });

  it('fails Safari on iPhone for a language Apple does not translate', async () => {
    const { t, criteria } = await check('kannada.test');
    assert.deepEqual(t.apple, { source: 'kn', target: 'en', supported: false });
    assert.ok(criteria.translation.deductions.includes('iphone_unsupported'));
  });
});

describe('running the translation checks again', () => {
  it('runs only the checks that did not run, and keeps one screenshot of each', async () => {
    const { result } = await check('plain.test');
    const challenged = { ran: false, target: 'hi', translated: null, reason: 'challenge' };
    result.translation.pass = { ...challenged };
    result.translation.in_page = { ...challenged, reason: 'load_failed' };
    assert.deepEqual(await retranslate({ browser: web.browser, result, agent, outDir }), ['pass', 'in_page']);
    assert.deepEqual(result.translation.pass, { ran: true, target: 'hi', translated: true });
    assert.deepEqual(result.translation.in_page, { ran: true, target: 'hi', translated: true });
    const steps = result.visits.flatMap((v) => v.shots.map((s) => s.step)).filter((s) => s.startsWith('translated'));
    assert.deepEqual(steps.sort(), ['translated', 'translated_in_page']);
  });

  it('leaves a check that ran, or a site that reserves its rights, alone', async () => {
    const { result } = await check('stuck.test');
    assert.deepEqual(await retranslate({ browser: web.browser, result, agent, outDir }), []);
    result.translation.pass = { ran: false, target: 'hi', translated: null, reason: 'challenge' };
    result.rights_reserved = true;
    assert.deepEqual(await retranslate({ browser: web.browser, result, agent, outDir }), []);
  });
});

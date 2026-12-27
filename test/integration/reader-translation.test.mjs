import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSite } from '../../src/walk.mjs';
import { score } from '../../src/score.mjs';
import { articlePage, openFakeWeb } from './site.mjs';

const agent = { token: 'mera-news-reading-check', suffix: 'compatible; mera-news-reading-check/test' };

const KANNADA = 'ಬೆಂಗಳೂರು ನಗರದಲ್ಲಿ ಇಂದು ಬೆಳಿಗ್ಗೆಯಿಂದ ಭಾರೀ ಮಳೆ ಸುರಿಯುತ್ತಿದ್ದು, ಹಲವು ರಸ್ತೆಗಳಲ್ಲಿ ನೀರು ತುಂಬಿದೆ. ನಗರ ಪಾಲಿಕೆ ಹಳೆಯ ಸೇತುವೆಯ ದುರಸ್ತಿ ಮುಂದಿನ ತಿಂಗಳು ಆರಂಭವಾಗಲಿದೆ ಎಂದು ಹೇಳಿದೆ. ';

const routes = {
  'https://plain.test/story': articlePage(),
  'https://kannada.test/story': articlePage({ body: `<p>${KANNADA.repeat(12)}</p>` }).replace('<html lang="en">', '<html lang="kn">'),
  'https://marked.test/story': articlePage().replace('<body', '<body translate="no"'),
  // Google's meta tag stops only Google's own translators; a text reader in the page still reads the text.
  'https://meta.test/story': articlePage({ head: '<meta name="google" content="notranslate">' }),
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
  const result = await checkSite({ browser: web.browser, site, agent, decider, options: { outDir, fetchText: web.fetchText, openMs: 0 } });
  return { t: result.translation, criteria: score(result).scores?.criteria };
}

describe('whether the article text and its language can be read from the page', { concurrency: 2 }, () => {
  it('reads a clean page and asks no translation service', async () => {
    const { t, criteria } = await check('plain.test');
    assert.deepEqual(Object.keys(t).sort(), ['lang_declared', 'lang_detected', 'lang_matches', 'notranslate', 'text_as_image_share']);
    assert.deepEqual(criteria.translation, { score: 100, deductions: [] });
    assert.ok(!web.requests.some((u) => /translate\.goog|translate\.google|translate_a/.test(u)));
  });

  it('costs nothing for a language some translators do not offer', async () => {
    const { criteria } = await check('kannada.test');
    assert.deepEqual(criteria.translation, { score: 100, deductions: [] });
  });

  it('marks a page whose text is set not to be translated', async () => {
    const { t, criteria } = await check('marked.test');
    assert.equal(t.notranslate, true);
    assert.deepEqual(criteria.translation, { score: 40, deductions: ['notranslate'] });
  });

  it('leaves the Google meta tag alone', async () => {
    const { t } = await check('meta.test');
    assert.equal(t.notranslate, false);
  });
});

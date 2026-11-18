import { readFileSync } from 'node:fs';
import { devices } from 'playwright';
import { franc } from 'franc-min';
import { data } from 'franc-min/data.js';
import { expressions } from 'franc-min/expressions.js';

const INPAGE = readFileSync(new URL('../inpage/translation.js', import.meta.url), 'utf8');
const read = (page, selector) => page.evaluate(`(${INPAGE})(${JSON.stringify(selector ?? null)})`);

const SAME = { zlm: 'ms', nb: 'no', nn: 'no' };

// The two-letter base of a language tag or an ISO 639-3 code, or null.
function base(tag) {
  try {
    const language = new Intl.Locale(tag.trim().replace(/_/g, '-')).language;
    return language === 'und' ? null : SAME[language] ?? language;
  } catch {
    return null;
  }
}

// The detector knows about 80 languages. A language outside them is unknown, never a mismatch.
const KNOWN = new Set([...Object.values(data).flatMap(Object.keys), ...Object.keys(expressions)].map(base));

// The ISO 639-3 code of the text's language, or null when it is too short to tell.
function detect(text) {
  const code = text.trim().length < 200 ? 'und' : franc(text);
  return code === 'und' ? null : code;
}

export async function staticChecks(page, article) {
  const { text, ...facts } = await read(page, article?.selector);
  const detected = detect(text);
  const declared = facts.lang_declared && base(facts.lang_declared);
  return {
    ...facts,
    lang_detected: detected,
    lang_matches: detected && declared && KNOWN.has(declared) ? base(detected) === declared : null,
  };
}

// Opens Google Translate's page view of the article, directly, never through the proxy.
// `shot`, when given, is where a screenshot of the translated page is saved.
export async function translatePass(browser, url, { agent, sourceLang, shot }) {
  const target = sourceLang && base(sourceLang) === 'en' ? 'hi' : 'en';
  const fail = (reason) => ({ ran: false, target, translated: null, reason });
  const profile = devices['Pixel 7'];
  const context = await browser.newContext({ ...profile, userAgent: `${profile.userAgent} (${agent.suffix})` });
  const deadline = Date.now() + 20_000;
  try {
    const page = await context.newPage();
    const response = await page.goto(
      // A fragment never reaches a server, and Google answers some of them with HTTP 400.
      `https://translate.google.com/translate?sl=auto&tl=${target}&u=${encodeURIComponent(url.split('#')[0])}`,
      { waitUntil: 'domcontentloaded', timeout: 20_000 },
    );
    const challenge = page.url().includes('/sorry/') || (await page.locator('#captcha-form, iframe[src*="recaptcha"]').count()) > 0;
    if (challenge) return fail('challenge');
    if (!response?.ok()) return fail(`http_${response?.status()}`);

    // Google translates the first screen when the page loads and the rest when the reader scrolls. Scroll a screen
    // at a time and wait for the target language, or for 5 s of unchanged text.
    let last = null;
    let unchanged = 0;
    while (Date.now() < deadline) {
      const { text } = await read(page, null);
      const detected = detect(text);
      const translated = detected !== null && base(detected) === target;
      unchanged = text === last ? unchanged + 1 : 0;
      last = text;
      if (translated || unchanged >= 10) {
        if (text.trim().length < 200) return fail('no_text');
        if (shot) {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({ path: shot, scale: 'css' });
        }
        return { ran: true, target, translated };
      }
      await page.evaluate(() => window.scrollBy(0, window.innerHeight));
      await page.waitForTimeout(500);
    }
    return fail('timeout');
  } catch (error) {
    return fail(error.name === 'TimeoutError' ? 'timeout' : 'load_failed');
  } finally {
    await context.close();
  }
}

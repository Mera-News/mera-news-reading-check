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

// The languages Apple translates on the device, as two-letter bases: the list Safari on iPhone
// offers. Read from Apple's Translation framework (LanguageAvailability.supportedLanguages).
// shortcut: a fixed copy of Apple's list; read it again when a new iOS adds languages.
const APPLE = new Set(['ar', 'da', 'de', 'en', 'es', 'fi', 'fr', 'he', 'hi', 'id', 'it', 'ja', 'ko', 'ms', 'no', 'nl', 'pl', 'pt', 'ru', 'sv', 'th', 'tr', 'uk', 'vi', 'zh']);

const targetFor = (sourceLang) => (sourceLang && base(sourceLang) === 'en' ? 'hi' : 'en');

// Safari on iPhone translates only between languages Apple supports. Unknown language: null.
export function appleCheck(sourceLang) {
  const source = sourceLang ? base(sourceLang) : null;
  const target = targetFor(sourceLang);
  return { source, target, supported: source ? APPLE.has(source) && APPLE.has(target) : null };
}

// Google translates the first screen when the page loads and the rest when the reader scrolls. Scroll a screen
// at a time and wait for the target language, or for 5 s of unchanged text.
async function settle(page, target, deadline, shot, fail) {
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
}

async function phone(browser, agent, extra = {}) {
  const profile = devices['Pixel 7'];
  // English for Google's own bar in the screenshots, whatever machine runs the check.
  return browser.newContext({ ...profile, locale: 'en-US', ...extra, userAgent: `${profile.userAgent} (${agent.suffix})` });
}

const GOOGLE = /(^|\.)translate\.goog$|^translate\.google\.com$/;

// Some calls have no time limit of their own: a script tag whose request is never answered, or a
// page that stops answering. Closing the context at `ms` ends whatever is still waiting.
function hardLimit(context, ms) {
  const state = { hit: false };
  const timer = setTimeout(() => {
    state.hit = true;
    context.close().catch(() => {});
  }, ms);
  state.clear = () => clearTimeout(timer);
  return state;
}

// Opens Google Translate's page view of the article, directly, never through the proxy.
// `url` is the address the article opened at, before any script on it moved the reader: a reader
// gives Google the link, and Google refuses a link that redirects to another site.
// `shot`, when given, is where a screenshot of the translated page is saved.
export async function translatePass(browser, url, { agent, sourceLang, shot }) {
  const target = targetFor(sourceLang);
  const fail = (reason) => ({ ran: false, target, translated: null, reason });
  const context = await phone(browser, agent);
  const deadline = Date.now() + 20_000;
  const limit = hardLimit(context, 30_000);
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
    const result = await settle(page, target, deadline, shot, fail);
    // A script on the page sent the reader out of Google's copy, back to the untranslated page.
    if (result.ran && !result.translated && !GOOGLE.test(new URL(page.url()).hostname)) result.left = true;
    return result;
  } catch (error) {
    return fail(limit.hit || error.name === 'TimeoutError' ? 'timeout' : 'load_failed');
  } finally {
    limit.clear();
    await context.close().catch(() => {});
  }
}

// Chrome on Android translates the page in place, with Google's translate element. The same
// element is loaded into the page here and asked for the target language.
export async function inPagePass(browser, url, { agent, sourceLang, shot }) {
  const target = targetFor(sourceLang);
  const fail = (reason) => ({ ran: false, target, translated: null, reason });
  // Chrome's own translation is not held back by the page's security policy, so neither is this.
  const context = await phone(browser, agent, { bypassCSP: true });
  const deadline = Date.now() + 30_000;
  const limit = hardLimit(context, 40_000);
  try {
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'load', timeout: 20_000 });
    // A page that moves the reader on (a phone redirect) is translated where the reader lands.
    await page.waitForTimeout(1000);
    await page.waitForLoadState('load', { timeout: 10_000 });
    await page.evaluate(() => {
      const holder = document.createElement('div');
      holder.id = 'rc-translate';
      document.body.append(holder);
      window.__rcTranslate = () => new window.google.translate.TranslateElement({ pageLanguage: 'auto', autoDisplay: false }, 'rc-translate');
    });
    // Google refuses its script to a machine it takes for a bot, as it does its page view.
    const loaded = await page.addScriptTag({ url: 'https://translate.google.com/translate_a/element.js?cb=__rcTranslate' }).then(() => true, () => false);
    if (limit.hit) return fail('timeout');
    if (!loaded) return fail('challenge');
    // The language list appears empty and fills in a moment later: a choice made before that is lost.
    const ready = await page.waitForFunction(
      (t) => [...(document.querySelector('select.goog-te-combo')?.options ?? [])].some((o) => o.value === t),
      target, { timeout: 10_000 },
    ).catch(() => null);
    if (!ready) return fail('no_translator');
    await page.evaluate((t) => {
      const select = document.querySelector('select.goog-te-combo');
      select.value = t;
      select.dispatchEvent(new Event('change'));
    }, target);
    // Google marks the page once it has put it in the target language.
    await page.waitForSelector('html.translated-ltr, html.translated-rtl', { state: 'attached', timeout: 10_000 }).catch(() => {});
    return await settle(page, target, deadline, shot, fail);
  } catch (error) {
    return fail(limit.hit || error.name === 'TimeoutError' ? 'timeout' : 'load_failed');
  } finally {
    limit.clear();
    await context.close().catch(() => {});
  }
}

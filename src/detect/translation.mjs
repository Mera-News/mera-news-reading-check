import { readFileSync } from 'node:fs';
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

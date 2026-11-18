import { readFileSync } from 'node:fs';
import { inpage } from './structure.mjs';

const INPAGE = readFileSync(new URL('../inpage/paywall.js', import.meta.url), 'utf8');

// rule_level is set only when the markup or the measured text makes it certain; null leaves it
// to the decision model. `article` may be null when no article was found.
export async function readPaywall(page, article) {
  await inpage(page, 'find', null); // makes sure the shared helpers are in the page
  return page.evaluate(`(${INPAGE})(${JSON.stringify(article?.selector ?? null)})`);
}

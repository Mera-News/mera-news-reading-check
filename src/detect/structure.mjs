import { readFileSync } from 'node:fs';

const file = (name, pkg) => readFileSync(new URL(name, pkg ? import.meta.resolve(pkg) : import.meta.url), 'utf8');
const INPAGE = `(() => {${file('./Readability.js', '@mozilla/readability')}\n${file('../inpage/structure.js')}\n})()`;
const AXE = file('./axe.min.js', 'axe-core');

// Calls one of the functions src/inpage/structure.js defines, injecting the file on first use.
export async function inpage(page, name, ...args) {
  if (!(await page.evaluate(() => !!window.__readingCheckStructure))) await page.evaluate(INPAGE);
  return page.evaluate(([name, args]) => window.__readingCheckStructure[name](...args), [name, args]);
}

// Finds the article on the live page. Uses a reader-mode parse only as a ruler.
export async function locateArticle(page) {
  return inpage(page, 'locate');
}

export async function screenShare(page, article, adBoxes, blocker) {
  const { width, height } = page.viewportSize();
  return inpage(page, 'share', article?.selector ?? null, adBoxes ?? [], blocker?.coverage ?? 0, width, height);
}

export async function sidewaysScroll(page) {
  return (await inpage(page, 'pageWidth')) > page.viewportSize().width;
}

// Call at phone width. walk.sideways_scroll_320, when given, is used as is; otherwise the page
// is resized to 320 px here and put back.
export async function measureStructure(page, article, walk) {
  const size = page.viewportSize();
  const facts = article && (await inpage(page, 'measure', article.selector, size.height));
  if (!facts) return null;

  const axe = await page
    .evaluate(`void (window.axe || (() => {${AXE}\n})())`)
    .then(() =>
      page.evaluate(async (selector) => {
        const rules = ['color-contrast', 'target-size'];
        const { violations } = await window.axe.run(document.querySelector(selector), { runOnly: rules, resultTypes: ['violations'] });
        return rules.map((id) => violations.find((v) => v.id === id)?.nodes.length ?? 0);
      }, article.selector),
    )
    .catch(() => [null, null]);

  const sideways_scroll = walk.sideways_scroll ?? (await sidewaysScroll(page));
  let sideways_scroll_320 = walk.sideways_scroll_320;
  if (sideways_scroll_320 == null) {
    await page.setViewportSize({ width: 320, height: size.height });
    sideways_scroll_320 = await sidewaysScroll(page);
    await page.setViewportSize(size);
  }

  return {
    ...facts,
    scroll_screens: walk.scroll_screens,
    continue_buttons: walk.continue_buttons,
    pages: walk.pages,
    end_unclear: walk.end_unclear ?? null,
    sideways_scroll,
    sideways_scroll_320,
    contrast_failures: axe[0],
    small_targets: axe[1],
  };
}

// A "continue reading" button that hides part of the article, or a link to its next page.
export async function findContinue(page, article) {
  return article ? inpage(page, 'findContinue', article.selector) : null;
}

// Headings and labels of the blocks that follow the article's last paragraph.
export async function afterArticle(page, article) {
  return article ? inpage(page, 'after', article.selector) : [];
}

// A point on plain text in a paragraph near the middle of the article, not on a link.
// Scrolls that paragraph into view.
export async function bodyTapPoint(page, article) {
  return article ? inpage(page, 'tapPoint', article.selector) : null;
}

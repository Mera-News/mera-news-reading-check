import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { FiltersEngine, Request } from '@ghostery/adblocker';

const LIST = fileURLToPath(new URL('../../lists/easylist.txt', import.meta.url));
const INPAGE = fileURLToPath(new URL('../inpage/ads.js', import.meta.url));

// Attach before the first navigation. The filter engine is used to recognise ads, never to block them.
export async function watchAds(page, { listPath = LIST } = {}) {
  const engine = FiltersEngine.parse(await readFile(listPath, 'utf8').catch(() => ''));
  const generic = engine.cosmetics.genericRules.getFilters();
  const adFrames = new Set();
  await page.addInitScript({ path: INPAGE });

  page.on('request', (request) => {
    try {
      const frame = request.frame();
      const main = page.mainFrame();
      if (frame === main) return;
      const navigation = request.isNavigationRequest();
      // An embed such as a video player also calls ad hosts, so only a frame's own address, or a
      // request from a frame the page wrote itself, marks it as an ad.
      if (!navigation && /^https?:/.test(frame.url())) return;
      const type = navigation ? 'sub_frame' : request.resourceType();
      if (!engine.match(Request.fromRawDetails({ url: request.url(), sourceUrl: main.url(), type })).match) return;
      let top = frame;
      while (top.parentFrame() !== main) top = top.parentFrame();
      adFrames.add(top);
    } catch {
      // a request with no frame, such as a service worker's, marks nothing
    }
  });

  async function measure(article, viewport, sticky = true) {
    const { hostname, domain } = Request.fromRawDetails({ url: page.url() });
    const tokens = await page.evaluate(() => window.__readingCheckAds.tokens());
    const { filters, unhides } = engine.cosmetics.getCosmeticsFilters({
      ...tokens,
      hostname,
      domain: domain || '',
      allowGenericHides: true,
      allowSpecificHides: true,
    });
    // The lookup leaves out rules that have no class, id or link to be found by, and keeps the ones the list excepts for this site.
    const excepted = new Set(unhides.map((f) => f.getSelector()));
    const selectors = [...generic, ...filters]
      .filter((f) => !f.isScriptInject() && !f.isExtended() && !excepted.has(f.getSelector()))
      .map((f) => f.getSelector());

    const frames = [];
    for (const frame of adFrames) {
      if (frame.isDetached()) adFrames.delete(frame);
      else frames.push(await frame.frameElement().catch(() => null));
    }
    const handles = frames.filter(Boolean);
    try {
      return await page.evaluate((input) => window.__readingCheckAds.measure(input), {
        selectors,
        frames: handles,
        article: article && { selector: article.selector, box: article.box },
        viewport,
        sticky,
      });
    } finally {
      await Promise.all(handles.map((h) => h.dispose().catch(() => {})));
    }
  }

  return {
    // `sticky`: false for a look that is not to count for sticky_max_share.
    async boxes(article, sticky = true) {
      const { boxes } = await measure(article, undefined, sticky);
      return boxes.map(({ top, bottom, left, right }) => ({ top, bottom, left, right }));
    },

    async facts(article, viewport) {
      const m = await measure(article, viewport);
      const height = m.span ? m.span.bottom - m.span.top : 0;
      let adHeight = 0;
      for (const b of m.span ? m.boxes : []) {
        // A sticky ad follows the reader through the article, so its height counts once.
        adHeight += b.sticky
          ? b.bottom - b.top
          : Math.max(0, Math.min(b.bottom, m.span.bottom) - Math.max(b.top, m.span.top));
      }
      const sounds = await Promise.all(
        page.frames().map((f) => f.evaluate(() => window.__readingCheckAds?.sound() ?? false).catch(() => false)),
      );
      return {
        declared_slots: m.declared,
        filled_slots: m.filled,
        served: !(m.declared > 0 && m.filled < m.declared / 2),
        article_height_px: Math.round(height),
        ad_height_in_article_px: Math.round(adHeight),
        density: height > 0 ? adHeight / height : null,
        sticky_max_share: m.stickyMax,
        autoplay_sound: sounds.some(Boolean),
        docking_video: m.docked,
      };
    },
  };
}

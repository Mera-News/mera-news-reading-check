// Synthetic sites served from memory, shared by the integration tests.
import { chromium } from 'playwright';

// A sentence no result may ever hold: every fixture article carries it in its body.
export const SECRET = 'Zanzibar pelicans quarrel over turquoise umbrellas every third Thursday.';

const PARAGRAPH = `<p>The council met on Monday evening to decide what to do about the old bridge, and people from both sides of the river came to listen. ${SECRET} Nobody left before the vote was counted, which took most of an hour.</p>`;
export const paragraphs = (n) => PARAGRAPH.repeat(n);

export const HINDI = `<p>${'शहर में आज सुबह से तेज बारिश हो रही है और कई सड़कों पर पानी भर गया है। लोगों को घर से बाहर निकलने में परेशानी हो रही है। नगर परिषद ने कहा है कि पुराने पुल की मरम्मत अगले महीने शुरू होगी। '.repeat(3)}</p>`;

export function articlePage({ head = '', before = '', body = paragraphs(12), after = '', type = 'article' } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta property="og:type" content="${type}"><title>Bridge vote</title>${head}</head>
<body style="margin:0;padding:0 16px;font:18px/1.5 sans-serif;color:#111;background:#fff">${before}<article><h1>Council votes to keep the old bridge</h1>${body}</article>${after}</body></html>`;
}

// What stands in for Google Translate's page view.
export const TRANSLATED = { body: articlePage({ body: HINDI }) };

const html = (entry) => (typeof entry === 'string' ? { body: entry } : entry);

// One Chromium whose every context answers from `routes` (url -> html, or { status, headers, body }).
// A URL that is not listed gets a 404, and translate.google.com gets routes.translate when set
// (an entry, or a function of the URL that returns one).
export async function openFakeWeb(routes) {
  const real = await chromium.launch();
  const requests = [];
  const lookup = (url) => {
    if (url.startsWith('https://translate.google.com/')) return typeof routes.translate === 'function' ? routes.translate(url) : routes.translate ?? null;
    return routes[url.split('#')[0]] ?? null;
  };
  const browser = {
    close: () => real.close(),
    async newContext(options) {
      const context = await real.newContext(options);
      await context.route('**/*', (route) => {
        const url = route.request().url();
        requests.push(url);
        // A test's own server on this machine answers for itself: a redirect it sends is followed.
        if (url.startsWith('http://127.0.0.1:')) return route.continue();
        const entry = lookup(url);
        if (!entry) return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
        const { status = 200, headers = {}, body = '', contentType = 'text/html; charset=utf-8' } = html(entry);
        return route.fulfill({ status, headers, contentType, body });
      });
      return context;
    },
  };
  const fetchText = async (url) => {
    const entry = lookup(url);
    if (!entry) return { status: 404, headers: {}, text: '' };
    const { status = 200, headers = {}, body = '' } = html(entry);
    return { status, headers, text: body };
  };
  return { browser, fetchText, requests };
}

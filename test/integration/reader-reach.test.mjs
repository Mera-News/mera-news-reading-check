import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSite } from '../../src/walk.mjs';
import { score } from '../../src/score.mjs';
import { articlePage, openFakeWeb, paragraphs } from './site.mjs';

// Pages with nothing over the article whose end the walk still has to find.

const agent = { token: 'mera-news-reading-check', suffix: 'compatible; mera-news-reading-check/test' };
const filler = (px) => `<div style="height:${px}px"></div>`;

const routes = {
  // No phone viewport: the browser lays the page out wide and shows it small, all on one screen.
  'https://wide.test/story': `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta property="og:type" content="article"><title>Bridge vote</title></head>
    <body style="margin:0;width:980px;font:16px/1.5 sans-serif"><article style="width:600px"><h1>Council votes to keep the old bridge</h1>${paragraphs(14)}</article></body></html>`,

  // A holder that draws no box of its own (display: contents) and still names an overflow, as component frameworks write.
  'https://boxless.test/story': articlePage({ before: '<div style="display:contents;overflow:hidden">', body: paragraphs(30), after: '</div>' }),

  // The article's own element draws no box: its paragraphs are laid out as its holder's.
  'https://boxless-article.test/story': articlePage({ body: paragraphs(30) }).replace('<article>', '<article style="display:contents">'),

  // The box that cuts the text short is outside the article, and the page ends soon after it.
  'https://cut-outside.test/story': articlePage({
    before: '<div id="clip" style="max-height:700px;overflow:hidden">',
    body: paragraphs(30),
    after: `</div><button onclick="document.getElementById('clip').style.maxHeight='none';this.remove()" style="font-size:18px;padding:12px 24px">Continue reading</button>${filler(300)}`,
  }),

  // The button that opens the rest of the text is a plain element the page made tappable.
  'https://cut-plain.test/story': articlePage({
    before: '<div id="clip" style="max-height:700px;overflow:hidden">',
    body: paragraphs(30),
    after: `</div><div style="text-align:center"><span onclick="document.getElementById('clip').style.maxHeight='none';this.remove()" style="cursor:pointer;display:inline-block;font-size:18px;padding:12px 24px;border:1px solid">Continue reading</span></div>${filler(300)}`,
  }),

  // The page cuts the text short only once the reader has begun to scroll.
  'https://cut-late.test/story': articlePage({
    before: '<div id="clip">',
    body: paragraphs(30),
    after: `</div><button onclick="document.getElementById('clip').style.maxHeight='none';this.remove()" style="font-size:18px;padding:12px 24px">Continue reading</button>${filler(3000)}
      <script>addEventListener('scroll', () => { const c = document.getElementById('clip'); c.style.overflow = 'hidden'; c.style.maxHeight = '1500px'; }, { once: true });</script>`,
  }),

  // The article's box is taller than its text, and the page's next block lies in the rest of it.
  'https://tall-box.test/story': articlePage({
    head: '<style>article{height:3000px}</style>',
    body: paragraphs(4),
    after: `<div style="margin-top:-2000px;height:4000px;background:#eef"><h2>More from the newsroom</h2></div>`,
  }),

  // A notice that comes up just after the reader has reached the end.
  'https://late-box.test/story': articlePage({
    after: `${filler(2000)}<script>addEventListener('scroll', () => {
      if (window.raised || scrollY + innerHeight < document.querySelector('article').getBoundingClientRect().bottom + scrollY) return;
      window.raised = true;
      setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<div id="box" style="position:fixed;inset:0;background:#fff;z-index:9;padding:24px"><p>Get our morning newsletter</p><button>Sign me up</button><button aria-label="Close" onclick="this.parentElement.remove()">✕</button></div>'), 800);
    });</script>`,
  }),

  // The article's box runs on below the end of the page.
  'https://short-page.test/story': articlePage({
    head: '<style>html{overflow-y:auto}body{height:2600px;overflow:hidden}</style>',
    body: paragraphs(30),
  }),

  // The first touch raises a box that holds the page still. Closing it leaves the reader where they were.
  'https://held.test/story': articlePage({
    after: `<script>addEventListener('touchstart', () => {
      document.body.style.position = 'fixed';
      document.body.insertAdjacentHTML('beforeend', '<div id="box" style="position:fixed;inset:0;background:#fff;z-index:9;padding:24px"><p>Get our morning newsletter</p><button>Sign me up</button><button aria-label="Close" onclick="document.body.style.position=\\'\\';this.parentElement.remove()">✕</button></div>');
    }, { once: true });</script>`,
  }),

  // The page's own bar lies over the last strip of the article when the walk stops.
  'https://bar.test/story': articlePage({
    head: '<style>article{height:2215px}h1{margin-top:0}</style>',
    body: paragraphs(6),
    after: `<div style="position:fixed;top:0;left:0;right:0;height:220px;background:#135;color:#fff">The Daily Bridge</div>${filler(3000)}`,
  }),

  // The text is in the markup and the page shows none of it.
  'https://folded.test/story': articlePage({
    before: `${filler(400)}<div style="height:0;overflow:hidden">`,
    after: `</div>${filler(2000)}`,
  }),

  // The page stands still and the article scrolls inside a box of its own.
  'https://inner.test/story': articlePage({
    head: '<style>html,body{height:100%;overflow:hidden}#pane{height:100%;overflow-y:auto}</style>',
    before: '<div id="pane">',
    after: '</div>',
  }),

  // A script library on the page keeps a class of its own under the name Event.
  'https://own-event.test/story': articlePage({
    head: `<script>window.Event = function () { throw new TypeError('not the browser Event'); };</script>`,
  }),
};

const decider = () => ({
  backend: 'local', model: 'fake', fallback: async () => null,
  decide: async (request) => {
    const choice = (c) => ({ type: 'choice', choice: c, probabilities: { [c]: 0.9 }, confidence: 0.9 });
    if (request.questions.level) return { level: choice('none'), end_unclear: { type: 'score', score: 0, confidence: 0.9 } };
    return null;
  },
});

let web;
let outDir;
before(async () => {
  web = await openFakeWeb(routes);
  outDir = await mkdtemp(join(tmpdir(), 'rc-reach-'));
});
after(() => web?.browser.close());

async function check(host) {
  const site = { id: host, urls: [`https://${host}/story`] };
  const result = await checkSite({ browser: web.browser, site, agent, decider: decider(), options: { outDir, translatePass: false, fetchText: web.fetchText } });
  return { result, visit: result.visits[0], criteria: score(result).scores?.criteria };
}

describe('finding the end of an article nothing covers', { concurrency: 4 }, () => {
  it('reads a page with no phone viewport that shows the whole article on one screen', async () => {
    const { visit } = await check('wide.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(visit.blockers, []);
  });

  it('reads an article held in an element that draws no box of its own', async () => {
    const { result, visit } = await check('boxless.test');
    assert.deepEqual([result.status, visit.outcome, visit.reason], ['rated', 'read', undefined]);
    assert.ok(visit.structure.scroll_screens > 3);
  });

  it('reads an article whose own element draws no box', async () => {
    const { result, visit } = await check('boxless-article.test');
    assert.deepEqual([result.status, visit.outcome, visit.reason], ['rated', 'read', undefined]);
    assert.ok(visit.structure.scroll_screens > 3);
  });

  it('taps a continue button when the box that cuts the text is outside the article', async () => {
    const { visit } = await check('cut-outside.test');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.structure.continue_buttons, 1);
    assert.deepEqual(visit.taps.map((t) => t.purpose), ['continue', 'body_tap']);
  });

  it('taps a continue button that is a plain element made tappable', async () => {
    const { visit } = await check('cut-plain.test');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.structure.continue_buttons, 1);
  });

  it('taps a continue button on a page that cut the text short after the first scroll', async () => {
    const { visit } = await check('cut-late.test');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.structure.continue_buttons, 1);
  });

  it('does not take the page\'s next block inside the article\'s box for a cover', async () => {
    const { visit } = await check('tall-box.test');
    assert.equal(visit.outcome, 'read');
  });

  it('clears a box that comes up once the end is reached, and records it', async () => {
    const { visit } = await check('late-box.test');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.blockers.length, 1);
    assert.equal(visit.blockers[0].cleared, true);
  });

  it('reads to the end of a page that ends before the article box does', async () => {
    const { visit } = await check('short-page.test');
    assert.equal(visit.outcome, 'read');
    assert.ok(visit.structure.scroll_screens < 3.2, `${visit.structure.scroll_screens} screens`);
  });

  it('scrolls on after closing a box that held the page still', async () => {
    const { visit, criteria } = await check('held.test');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.blockers.length, 1);
    assert.equal(visit.blockers[0].cleared, true);
    assert.ok(criteria.popups.score < 100);
  });

  it('does not take the page\'s own bar over the last strip of the article for a cover', async () => {
    const { visit } = await check('bar.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(visit.blockers, []);
  });

  it('ends as a tool error, not as a page fault, when the article is nowhere on the page', async () => {
    const { result, visit } = await check('folded.test');
    assert.equal(visit.outcome, 'error');
    assert.equal(visit.reason, 'article_out_of_reach');
    assert.equal(result.scores ?? null, null);
  });

  it('reads a page whose scripts replaced the browser\'s Event', async () => {
    const { result, visit } = await check('own-event.test');
    assert.equal(visit.outcome, 'read');
    assert.equal(result.translation.selection_blocked, false);
  });

  it('ends as a tool error when the article scrolls inside a box and the page does not move', async () => {
    const { visit } = await check('inner.test');
    assert.equal(visit.outcome, 'error');
    assert.equal(visit.reason, 'article_out_of_reach');
  });
});

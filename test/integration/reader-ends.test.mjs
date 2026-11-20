import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSite } from '../../src/walk.mjs';
import { score } from '../../src/score.mjs';
import { articlePage, openFakeWeb, paragraphs } from './site.mjs';

// How a visit that cannot go on is reported: as a wall, as blocked, as a box that would not
// close, or as the tool's own miss.

const agent = { token: 'mera-news-reading-check', suffix: 'compatible; mera-news-reading-check/test' };
const filler = (px) => `<div style="height:${px}px"></div>`;
const overlay = (inner) => `<div id="box" style="position:fixed;inset:0;background:#fff;z-index:9;padding:24px">${inner}</div>`;
const locked = '<style>html{overflow:hidden}</style>';
const challenge = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;

const routes = {
  // A box that sells a subscription, with no way past it.
  'https://paybox.test/story': articlePage({ head: locked, after: overlay('<p>Subscribers only. Unlimited access from 5 a month.</p><a href="/subscribe">Subscribe now</a> <a href="/login">Log in</a>') }),

  // A captcha in place of the article, as two firewalls serve it.
  'https://waf.test/story': challenge('Hello', '<div id="captcha-container"><p>Enter the characters seen in the image below</p><input><button>Submit</button></div><script src="https://waf.test/awswaf/captcha.js"></script>'),
  'https://client.test/story': challenge('Client Challenge', '<p>Enter the characters seen in the image below:</p><input><button>Submit</button>'),

  // A small cookie dialog on a sheet that its holder draws over the whole screen. The holder has no size of its own.
  'https://sheet.test/story': articlePage({
    head: '<style>#root{position:absolute;top:0;left:0;width:100%}#root::before{content:"";position:fixed;inset:0;background:#fff;opacity:.5;z-index:8}</style>',
    after: `<div id="root"><div style="position:fixed;top:300px;left:40px;width:330px;height:200px;background:#fff;z-index:9">
      <p>This site uses cookies.</p><button>OK, accept all</button><button onclick="window.root.remove()">Reject all cookies</button></div></div>`,
  }),

  // The page is cut off after a screen and a half, and a box outside the body lies over the cut.
  'https://adgate.test/story': articlePage({
    head: '<style>html{overflow-y:auto}body{height:1250px;overflow:clip}</style>',
    body: paragraphs(30),
    after: `<script>document.documentElement.insertAdjacentHTML('beforeend', '<div style="position:absolute;top:870px;left:0;width:100%;height:380px;background:#fff;z-index:99"><button>View ad to continue</button></div>');</script>`,
  }),

  // Each time the reader comes to the end, the page adds another story under the article, in the article's own holder.
  'https://endless.test/story': articlePage({
    after: `<script>
      const art = document.querySelector('article'); let added = 0;
      addEventListener('scroll', () => {
        if (added < 200 && scrollY + innerHeight >= art.getBoundingClientRect().bottom + scrollY - 50) {
          added++;
          art.insertAdjacentHTML('beforeend', '<h2>Another story ' + added + '</h2>' + ${JSON.stringify(paragraphs(12))});
        }
      });
    </script>`,
  }),

  // A box with nothing in it: no words and no control.
  'https://bare.test/story': articlePage({ head: locked, after: overlay('') }),

  // The tappable label under the cut text opens the publisher's app, not the rest of the text.
  'https://app-label.test/story': articlePage({
    before: '<div id="clip" style="max-height:700px;overflow:hidden">',
    body: paragraphs(30),
    after: `</div><div style="text-align:center"><span style="cursor:pointer;display:inline-block;font-size:18px;padding:12px 24px;border:1px solid">Open in the Bridge app</span></div>${filler(300)}`,
  }),
  // A button under the cut text that shows no more of it.
  'https://dud.test/story': articlePage({
    before: '<div id="clip" style="max-height:700px;overflow:hidden">',
    body: paragraphs(30),
    after: `</div><button style="font-size:18px;padding:12px 24px">More</button>${filler(300)}`,
  }),

  // Refusing the cookies leads to a row of ads to pick from, with no way back. Opened again, the page asks again.
  'https://ad-or-ok.test/story': articlePage({
    after: overlay(`<p>We use cookies. Go on with tracking, or watch an ad to read.</p>
      <button onclick="this.parentElement.innerHTML = '<p>Choose an ad to watch. Sponsored by the Bridge Bakery.</p>'">Choose a video</button><button onclick="window.box.remove()">Accept and go on</button>`),
  }),

  // Refusing leads to a sign-in page. Back on the article, the notice takes its time to come up again.
  'https://late-again.test/story': articlePage({
    after: `<script>addEventListener('pageshow', () => {
      window.box?.remove();
      setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(overlay('<p>We use cookies. Accept them to read for free.</p><button onclick="location.href = \'/login\'">Reject and subscribe</button><button onclick="window.box.remove()">Accept and go on</button>'))}), 2500);
    });</script>`,
  }),
  'https://late-again.test/login': challenge('Sign in', '<p>Sign in to start your subscription.</p>'),

  // An article with no title and no headline, only a heading inside the text.
  'https://untitled.test/story': `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta property="og:type" content="article"></head><body style="margin:0;padding:0 16px;font:18px/1.5 sans-serif"><article><h2>Background</h2>${paragraphs(12)}</article></body></html>`,
};

const choice = (c, p = 0.9) => ({ type: 'choice', choice: c, probabilities: { [c]: p }, confidence: p });
const key = (buttons, pattern) => Object.keys(buttons).find((k) => pattern.test(buttons[k])) ?? 'none';
// Names the kind from the words in the box, the refusal and the way on by their labels, and a
// wall level only for a block that sells.
const decider = ({ sure = 0.9, level = 'hard', kind = 0.9 } = {}) => {
  const calls = [];
  return {
    backend: 'local', model: 'fake', calls, fallback: async () => null,
    decide: async (request) => {
      calls.push(request);
      const { state, questions } = request;
      if (questions.level) return { level: choice(/Subscribers only/.test(state.block_after_text) ? level : 'none', sure), end_unclear: { type: 'score', score: 0, confidence: 0.9 } };
      const { text, buttons } = state;
      return {
        kind: choice(/Subscribers/.test(text) ? 'paywall' : /cookies/.test(text) ? 'consent' : /ad/i.test(text) ? 'ad' : 'other', kind),
        has_reject: { type: 'noul', yes: 0.5, confidence: 0.1 },
        button: choice(key(buttons, /reject|choose a video/i)),
        proceed: choice(key(buttons, /accept/i)),
      };
    },
  };
};

let web;
let outDir;
before(async () => {
  web = await openFakeWeb(routes);
  outDir = await mkdtemp(join(tmpdir(), 'rc-ends-'));
});
after(() => web?.browser.close());

async function check(host, model = decider()) {
  const site = { id: host, urls: [`https://${host}/story`] };
  const result = await checkSite({ browser: web.browser, site, agent, decider: model, options: { outDir, translatePass: false, fetchText: web.fetchText } });
  return { result, visit: result.visits[0], criteria: score(result).scores?.criteria, calls: model.calls };
}
const labels = (visit) => visit.taps.map((t) => t.label);

describe('how a visit that cannot go on ends', { concurrency: 2 }, () => {
  it('ends under a subscription box the model is sure of as a wall, at the level the model gives for the box', async () => {
    const { visit, criteria, calls } = await check('paybox.test');
    assert.equal(visit.outcome, 'wall');
    assert.deepEqual({ level: visit.paywall.level, by: visit.paywall.level_by }, { level: 'hard', by: 'decision' });
    assert.equal(visit.blockers[0].cleared, false);
    assert.deepEqual(labels(visit), []);
    assert.equal(criteria.paywall.score, 0);
    // The box was there at load: none of the article was read.
    assert.equal(calls.find((c) => c.questions.level).state.article_characters_read, 0);
  });

  it('leaves a box as one that could not be closed when the model is unsure of the level, says the box is no wall, or is only half sure the box sells', async () => {
    for (const model of [decider({ sure: 0.3 }), decider({ level: 'none' }), decider({ kind: 0.55 })]) {
      const { visit, criteria } = await check('paybox.test', model);
      assert.equal(visit.outcome, 'could_not_clear');
      assert.equal(visit.paywall, null);
      assert.equal(criteria.paywall.not_rated, 'could_not_clear');
    }
  });

  it('reads an article that has no headline', async () => {
    const { visit } = await check('untitled.test');
    assert.equal(visit.outcome, 'read', visit.reason);
  });

  it('reports a captcha in place of the article as blocked', async () => {
    for (const host of ['waf.test', 'client.test']) {
      const { result, visit } = await check(host);
      assert.equal(visit.outcome, 'blocked', host);
      assert.equal(visit.reason, 'challenge', host);
      assert.equal(result.scores ?? null, null, host);
    }
  });

  it('finds a small dialog on a sheet its holder draws over the screen, and refuses it', async () => {
    const { visit } = await check('sheet.test');
    assert.equal(visit.outcome, 'read');
    assert.equal(visit.blockers.length, 1);
    assert.deepEqual({ kind: visit.blockers[0].kind, cleared: visit.blockers[0].cleared }, { kind: 'consent', cleared: true });
    assert.deepEqual(labels(visit).slice(0, 1), ['Reject all cookies']);
  });

  it('records a box outside the body that lies over a page cut short', async () => {
    const { visit, criteria } = await check('adgate.test');
    assert.equal(visit.outcome, 'could_not_clear');
    assert.equal(visit.blockers.length, 1);
    assert.match(visit.blockers[0].text, /View ad to continue/);
    assert.deepEqual(labels(visit), []);
    assert.ok(criteria.popups.deductions.includes('overlay_many_taps'));
  });

  it('reads an article to where it first ended when the page keeps adding stories under it', async () => {
    const { result, visit } = await check('endless.test');
    assert.deepEqual([result.status, visit.outcome], ['rated', 'read']);
    assert.ok(visit.low_confidence.includes('article_end'));
    // The article is twelve paragraphs: a few screens, not the eighty the page would give.
    assert.ok(visit.structure.scroll_screens < 8, String(visit.structure.scroll_screens));
  });

  it('ends as a tool error under a box with no words and no control', async () => {
    const { result, visit } = await check('bare.test');
    assert.deepEqual({ outcome: visit.outcome, reason: visit.reason }, { outcome: 'error', reason: 'cover_not_identified' });
    assert.equal(visit.blockers[0].cleared, false);
    assert.equal(result.scores ?? null, null);
  });

  it('does not take a label that opens the app for a continue button', async () => {
    const { visit } = await check('app-label.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit).filter(Boolean), []);
    assert.deepEqual(visit.shots.filter((s) => s.step.startsWith('continue')), []);
  });

  it('keeps no picture of a button whose tap showed no more of the article', async () => {
    const { visit } = await check('dud.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit).filter(Boolean), []);
    assert.deepEqual(visit.shots.filter((s) => s.step.startsWith('continue')), []);
  });

  it('waits for the notice to come up again after a refusal that led to another page, and accepts', async () => {
    const { visit } = await check('late-again.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit).filter(Boolean), ['Reject and subscribe', 'Accept and go on']);
    assert.equal(visit.blockers.length, 1);
    assert.deepEqual({ cleared: visit.blockers[0].cleared, has_reject: visit.blockers[0].has_reject }, { cleared: true, has_reject: false });
  });

  it('opens the page again and accepts when the refusal led to another box with no way out', async () => {
    const { visit } = await check('ad-or-ok.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit).slice(0, 2), ['Choose a video', 'Accept and go on']);
    assert.equal(visit.blockers.length, 1);
    assert.deepEqual({ kind: visit.blockers[0].kind, cleared: visit.blockers[0].cleared, has_reject: visit.blockers[0].has_reject, taps: visit.blockers[0].taps_to_clear }, { kind: 'consent', cleared: true, has_reject: false, taps: 1 });
  });
});

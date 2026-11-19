import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSite } from '../../src/walk.mjs';
import { score } from '../../src/score.mjs';
import { articlePage, openFakeWeb } from './site.mjs';

// Controls a reader finds and taps that are not where, or what, a scan first expects.

const agent = { token: 'mera-news-reading-check', suffix: 'compatible; mera-news-reading-check/test' };
const overlay = (inner, style = '') => `<div id="box" style="position:fixed;inset:0;background:#fff;z-index:9;padding:24px;${style}">${inner}</div>`;
const gone = 'window.box.remove()';
const words = '<p>Data may be stored on your device and shared with partners for ads, measurement and audience research.</p>'.repeat(14);

const routes = {
  // The accept button lies under a clear sheet of its own size that takes the touch for it.
  'https://veil.test/story': articlePage({
    after: overlay(`<p>We use cookies to run this site.</p><div style="cursor:pointer;display:inline-block">Settings</div>
      <div style="position:relative"><button style="width:100%;height:44px">Accept</button><div style="position:absolute;inset:-2px;cursor:pointer" onclick="${gone}"></div></div>`),
  }),

  // The notice scrolls inside itself, and its buttons are below the part that shows.
  'https://tall.test/story': articlePage({
    after: overlay(`<p>We use cookies to run this site.</p>${words}<button onclick="${gone}">I accept</button><button onclick="${gone}">Reject all</button>`, 'overflow:auto'),
  }),

  // A page that reserves rights, shown to no model. Its notice is a known platform's, built into
  // the consent engine with no written rule, and its buttons are below the part that shows.
  'https://platform.test/story': {
    headers: { 'tdm-reservation': '1' },
    body: articlePage({ after: `<div id="onetrust-consent-sdk"><div id="onetrust-banner-sdk" style="position:fixed;inset:0;background:#fff;z-index:9;padding:24px;overflow:auto">
      <p>Hinweise zum Datenschutz</p>${words}<button id="onetrust-pc-btn-handler">Zwecke anzeigen</button><button id="onetrust-accept-btn-handler" onclick="this.closest('#onetrust-consent-sdk').remove()">Akzeptieren</button></div></div>` }),
  },

  // A choice screen the model cannot place: free with ads, or pay.
  'https://choice.test/story': articlePage({
    after: overlay(`<p>Free with ads. Everything stays free as before.</p><button onclick="${gone}">Agree</button><p>No tracking, 5 a month.</p><button>Buy</button>`),
  }),
};

const choice = (c, p = 0.9) => ({ type: 'choice', choice: c, probabilities: { [c]: p }, confidence: p });
const key = (buttons, pattern) => Object.keys(buttons).find((k) => pattern.test(buttons[k])) ?? 'none';
// Names the controls by their labels. `kind` is its reading of every box.
const decider = (kind = choice('consent')) => ({
  backend: 'local', model: 'fake', fallback: async () => null,
  decide: async ({ state, questions }) => {
    if (questions.level) return { level: choice('none'), end_unclear: { type: 'score', score: 0, confidence: 0.9 } };
    const { buttons } = state;
    return { kind, has_reject: { type: 'noul', yes: 0.5, confidence: 0.1 }, button: choice(key(buttons, /reject/i)), proceed: choice(key(buttons, /accept|agree/i)) };
  },
});

let web;
let outDir;
before(async () => {
  web = await openFakeWeb(routes);
  outDir = await mkdtemp(join(tmpdir(), 'rc-controls-'));
});
after(() => web?.browser.close());

async function check(host, model = decider()) {
  const site = { id: host, urls: [`https://${host}/story`] };
  const result = await checkSite({ browser: web.browser, site, agent, decider: model, options: { outDir, translatePass: false, fetchText: web.fetchText } });
  return { visit: result.visits[0], criteria: score(result).scores?.criteria };
}
const labels = (visit) => visit.taps.filter((t) => t.purpose === 'dismiss').map((t) => t.label);

describe('controls that are there but not in plain reach', { concurrency: 2 }, () => {
  it('taps a button through a clear sheet laid over it', async () => {
    const { visit, criteria } = await check('veil.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit), ['Accept']);
    assert.deepEqual(criteria.popups, { score: 65, deductions: ['overlay_at_load'] });
  });

  it('scrolls a notice that scrolls inside itself to a button below the part that shows, and taps it', async () => {
    const { visit } = await check('tall.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit), ['Reject all']);
    assert.equal(visit.blockers[0].cleared, true);
  });

  it('accepts by rule a platform the consent engine knows without a written rule, on a page no model may read', async () => {
    const { visit } = await check('platform.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(visit.taps.filter((t) => t.purpose === 'dismiss').map((t) => [t.label, t.chosen_by]), [['Akzeptieren', 'rule']]);
    assert.deepEqual([visit.blockers[0].kind, visit.blockers[0].has_reject, visit.blockers[0].cleared], ['consent', false, true]);
  });

  it('tries the way on of a box whose kind the model is unsure of before giving up', async () => {
    const torn = { type: 'choice', choice: 'paywall', probabilities: { paywall: 0.5, consent: 0.45 }, confidence: 0.5 };
    for (const kind of [torn, choice('paywall', 0.54)]) {
      const { visit } = await check('choice.test', decider(kind));
      assert.equal(visit.outcome, 'read');
      assert.deepEqual(labels(visit), ['Agree']);
    }
  });

  it('does not try the way on of a box the model is sure sells', async () => {
    const { visit } = await check('choice.test', decider(choice('paywall', 0.9)));
    assert.notEqual(visit.outcome, 'read');
    assert.deepEqual(labels(visit), []);
  });
});

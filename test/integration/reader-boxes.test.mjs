import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSite } from '../../src/walk.mjs';
import { score } from '../../src/score.mjs';
import { createDecider, KeyRefused } from '../../src/decide.mjs';
import { articlePage, openFakeWeb } from './site.mjs';

// Boxes a reader gets past in one or two taps, by a way the box does not spell out.

const agent = { token: 'mera-news-reading-check', suffix: 'compatible; mera-news-reading-check/test' };
const overlay = (inner) => `<div id="box" style="position:fixed;inset:0;background:#fff;z-index:9;padding:24px">${inner}</div>`;
const gone = 'window.box.remove()';

const routes = {
  // The close control is a drawing with no text and no accessible name.
  'https://icon.test/story': articlePage({
    after: overlay(`<p>Get our morning newsletter</p><button>Sign me up</button><button class="box__x" onclick="${gone}"><svg class="icon-close" width="24" height="24"></svg></button>`),
  }),

  // A consent box over a subscription offer: only a model can tell which control refuses.
  'https://refused-key.test/story': articlePage({
    after: overlay(`<p>1 kr første md. Få full digital tilgang!</p><button>Alle abonnement</button><p>Vi bruker informasjonskapsler.</p><button>Tilpass eller avvis</button><button onclick="${gone}">Godta alle</button>`),
  }),

  // Refusing leads to an offer, not to the article; accepting is the only way on.
  'https://pay-or-ok.test/story': articlePage({
    after: overlay(`<p>We use cookies. Read with ads, or refuse them and pay.</p><button>Refuse and pay</button><button onclick="${gone}">Accept and continue</button>`),
  }),

  // A page that reserves rights is shown to no model: the platform's own accept control is the way on.
  'https://reserved.test/story': {
    headers: { 'tdm-reservation': '1' },
    body: articlePage({ after: `<div class="fc-consent-root"><div id="box" class="fc-dialog-container" style="position:fixed;inset:0;background:#fff;z-index:9;padding:24px">
      <p>This site asks for consent to use your data</p><button class="fc-cta-consent" onclick="${gone}">Consent</button><button class="fc-cta-manage-options">Manage options</button></div></div>` }),
  },

  // A tap empties the box for a second before its next layer is drawn.
  'https://slow-layer.test/story': articlePage({
    after: overlay(`<p>We use cookies to run this site.</p>
      <button onclick="const b = this.parentElement; b.innerHTML = '<p>We use cookies</p>'; setTimeout(() => { b.innerHTML = '<p>We use cookies to run this site.</p><button onclick=&quot;${gone}&quot;>Refuse all cookies</button>'; }, 1200)">I do not accept</button>`),
  }),

  // Refusing opens a second layer, where both controls lead on.
  'https://layers.test/story': articlePage({
    after: overlay(`<p>We use cookies to run this site.</p>
      <button onclick="this.parentElement.innerHTML = '<p>More about cookies on this site.</p><button onclick=&quot;${gone}&quot;>Take all cookies</button><button onclick=&quot;${gone}&quot;>Take needed cookies</button>'">I do not accept</button>`),
  }),
};

const choice = (c, p = 0.9) => ({ type: 'choice', choice: c, probabilities: { [c]: p }, confidence: p });
const key = (buttons, pattern) => Object.keys(buttons).find((k) => pattern.test(buttons[k])) ?? 'none';
// Reads the box as a careful model would: it names the refusal and the way on by their labels.
const decider = () => ({
  backend: 'local', model: 'fake', fallback: async () => null,
  decide: async ({ state, questions }) => {
    if (questions.level) return { level: choice('none'), end_unclear: { type: 'score', score: 0, confidence: 0.9 } };
    const { text, buttons } = state;
    const split = Object.keys(buttons).filter((k) => /^Take/.test(buttons[k]));
    return {
      kind: choice(/cookies/i.test(text) ? 'consent' : 'newsletter'),
      has_reject: { type: 'noul', yes: 0.5, confidence: 0.1 },
      button: choice(key(buttons, /refuse|not accept/i)),
      proceed: split.length === 2
        ? { type: 'choice', choice: split[1], probabilities: { [split[1]]: 0.46, [split[0]]: 0.43, none: 0.11 }, confidence: 0.19 }
        : choice(key(buttons, /^accept/i)),
    };
  },
});

let web;
let outDir;
before(async () => {
  web = await openFakeWeb(routes);
  outDir = await mkdtemp(join(tmpdir(), 'rc-boxes-'));
});
after(() => web?.browser.close());

async function check(host) {
  const site = { id: host, urls: [`https://${host}/story`] };
  const result = await checkSite({ browser: web.browser, site, agent, decider: decider(), options: { outDir, fetchText: web.fetchText, openMs: 0 } });
  return { visit: result.visits[0], criteria: score(result).scores?.criteria };
}

describe('boxes with a way out that is not spelled out', { concurrency: 5 }, () => {
  it('stops when the decisions endpoint refuses the key, rather than judging the box by rules', async () => {
    const refused = createDecider({ DECISIONS_URL: 'https://decisions.test/v1', DECISIONS_API_KEY: 'dead' }, async () => new Response('{"error":{"message":"User not found."}}', { status: 401 }));
    const site = { id: 'refused-key.test', urls: ['https://refused-key.test/story'] };
    await assert.rejects(checkSite({ browser: web.browser, site, agent, decider: refused, options: { outDir, fetchText: web.fetchText, openMs: 0 } }), KeyRefused);
  });

  it('closes a box by a close control drawn as an icon', async () => {
    const { visit, criteria } = await check('icon.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(visit.taps.filter((t) => t.purpose === 'dismiss').map((t) => [t.label, t.chosen_by]), [['✕', 'rule']]);
    assert.equal(visit.blockers[0].cleared, true);
    assert.deepEqual(criteria.popups, { score: 65, deductions: ['overlay_at_load'] });
  });

  it('takes the way on when the refusal it tapped left the box standing, and counts the way on as one tap', async () => {
    const { visit } = await check('pay-or-ok.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(visit.taps.filter((t) => t.purpose === 'dismiss').map((t) => t.label), ['Refuse and pay', 'Accept and continue']);
    const [b] = visit.blockers;
    assert.equal(b.cleared, true);
    assert.equal(b.taps_to_clear, 1);
    assert.equal(b.has_reject, false);
    assert.equal(b.compliant_consent, false);
  });

  it('accepts a known consent platform by rule when no model may be asked', async () => {
    const { visit } = await check('reserved.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(visit.taps.filter((t) => t.purpose === 'dismiss').map((t) => [t.label, t.chosen_by]), [['Consent', 'rule']]);
    const [b] = visit.blockers;
    assert.deepEqual([b.kind, b.kind_by, b.cleared, b.has_reject, b.compliant_consent], ['consent', 'rule', true, false, false]);
    assert.ok(visit.low_confidence.includes('blocker_1.has_reject'));
  });

  it('looks again at a box that shows no control right after a tap', async () => {
    const { visit } = await check('slow-layer.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(visit.taps.filter((t) => t.purpose === 'dismiss').map((t) => t.label), ['I do not accept', 'Refuse all cookies']);
  });

  it('goes on from the second layer of a consent box when either control there leads on', async () => {
    const { visit } = await check('layers.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(visit.taps.filter((t) => t.purpose === 'dismiss').map((t) => t.label), ['I do not accept', 'Take needed cookies']);
    assert.equal(visit.blockers.length, 1);
    assert.equal(visit.blockers[0].cleared, true);
  });
});

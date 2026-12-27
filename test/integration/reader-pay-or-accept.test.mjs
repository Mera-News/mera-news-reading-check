import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSite } from '../../src/walk.mjs';
import { score } from '../../src/score.mjs';
import { articlePage, openFakeWeb } from './site.mjs';

// Consent notices whose refusal costs money or leads to an offer or a settings screen. A reader
// taps accept once.

const agent = { token: 'mera-news-reading-check', suffix: 'compatible; mera-news-reading-check/test' };
const overlay = (inner) => `<div id="box" style="position:fixed;inset:0;background:#fff;z-index:9;padding:24px">${inner}</div>`;
const gone = 'window.box.remove()';

const notice = `<p>We use cookies. Read with ads, or refuse them and pay.</p><button onclick="offer()">Refuse and pay</button><button onclick="${gone}">Accept and continue</button>`;
const settings = `<p>We use cookies to run this site.</p><button onclick="${gone}">I accept</button><button onclick="more()">More options</button>`;
const lengthy = 'We and our partners use cookies and similar technologies to run this site and to measure it.';
const support = `<p>Support our reporting. Subscribers read with fewer ads.</p><button>Pay for fewer ads</button><button onclick="${gone}">Read for free</button>`;

const routes = {
  // Refusing opens a price sheet. Its only way out leads back to the notice.
  'https://offer.test/story': articlePage({
    after: `${overlay(notice)}<script>
      const first = window.box.innerHTML;
      function offer() { window.box.innerHTML = '<p>Subscribers browse without tracking. Card number</p><button onclick="window.box.innerHTML = first">Back</button><button>Subscribe</button>'; }
    </script>`,
  }),

  // The control the model takes for a refusal opens a settings screen. Its way back hides the
  // notice for a moment, then the notice is up again.
  'https://settings.test/story': articlePage({
    after: `${overlay(`<p>${lengthy}</p>${settings}`)}<script>
      const first = window.box.innerHTML;
      function more() { window.box.innerHTML = '<p>Your choices about cookies.</p><button onclick="back()">Back</button>'; }
      function back() { window.box.style.display = 'none'; window.box.innerHTML = first; setTimeout(() => { window.box.style.display = ''; }, 2500); }
    </script>`,
  }),

  // The way back from the settings screen takes the notice down. It returns as the reader scrolls,
  // and draws its text and links before its buttons.
  'https://redrawn.test/story': articlePage({
    after: `${overlay(`<p>${lengthy}</p>${settings}`)}<script>
      const first = window.box.innerHTML;
      function more() { window.box.innerHTML = '<p>Your choices about cookies.</p><button onclick="back()">Back</button>'; }
      function back() {
        window.box.style.display = 'none';
        addEventListener('scroll', () => {
          window.box.innerHTML = '<p>${lengthy}</p><a href="/about">About us</a>';
          window.box.style.display = '';
          setTimeout(() => { window.box.innerHTML = first; }, 1000);
        }, { once: true });
      }
    </script>`,
  }),

  // Refusing puts up a second box: pay, or read for free. The site remembers the refusal, so the
  // next article opens straight on the second box.
  'https://second.test/story?a': articlePage({ after: `<script>
    const second = ${JSON.stringify(overlay(support))};
    const firstBox = ${JSON.stringify(overlay(`<p>We use cookies to run this site.</p><button onclick="sessionStorage.refused = 1; this.parentElement.outerHTML = second">Reject all</button><button onclick="${gone}">Accept</button>`))};
    document.body.insertAdjacentHTML('beforeend', sessionStorage.refused ? second : firstBox);
  </script>` }),

  // The refusal opens a subscription box whose close mark does nothing. Opened again, the page shows its notice again.
  'https://dead-end.test/story': articlePage({
    after: overlay(`<p>We use cookies. Read with ads, or take the paid plan.</p>
      <button onclick="this.parentElement.innerHTML = '<p>Subscribers only. Choose a plan.</p><button aria-label=&quot;Close&quot;>✕</button><button>Subscribe</button>'">Paid plan</button><button onclick="${gone}">Agree and close</button>`),
  }),
};
routes['https://second.test/story?b'] = routes['https://second.test/story?a'];

const choice = (c, p = 0.9) => ({ type: 'choice', choice: c, probabilities: { [c]: p }, confidence: p });
const key = (buttons, pattern) => Object.keys(buttons).find((k) => pattern.test(buttons[k])) ?? 'none';
// Names the kind from the words in the box and the controls by their labels. Like a model that
// takes a paid refusal or a settings link for a refusal, and a box that names subscribers for one that sells.
const decider = () => ({
  backend: 'local', model: 'fake', fallback: async () => null,
  decide: async ({ state, questions }) => {
    if (questions.level) return { level: choice(/Subscribers/.test(state.block_after_text) ? 'hard' : 'none'), end_unclear: { type: 'score', score: 0, confidence: 0.9 } };
    const { text, buttons } = state;
    return {
      kind: choice(/Subscribers/.test(text) ? 'paywall' : 'consent'),
      has_reject: { type: 'noul', yes: 0.5, confidence: 0.1 },
      button: choice(key(buttons, /refuse|reject|more options|back|paid plan|^✕$/i)),
      proceed: choice(key(buttons, /accept|agree|for free/i)),
    };
  },
});

let web;
let outDir;
before(async () => {
  web = await openFakeWeb(routes);
  outDir = await mkdtemp(join(tmpdir(), 'rc-pay-'));
});
after(() => web?.browser.close());

async function check(host, paths = ['/story']) {
  const site = { id: host, urls: paths.map((p) => `https://${host}${p}`) };
  const result = await checkSite({ browser: web.browser, site, agent, decider: decider(), options: { outDir, fetchText: web.fetchText, openMs: 0 } });
  return { result, visit: result.visits[0], criteria: score(result).scores?.criteria };
}
const labels = (visit) => visit.taps.filter((t) => t.purpose === 'dismiss').map((t) => t.label);
const facts = (b) => ({ kind: b.kind, cleared: b.cleared, has_reject: b.has_reject, taps: b.taps_to_clear, returned: b.returned });
const accepted = { kind: 'consent', cleared: true, has_reject: false, taps: 1, returned: false };

describe('a consent notice whose refusal does not refuse', { concurrency: 2 }, () => {
  it('accepts when the refusal opened an offer that led back to the notice, and records the notice alone', async () => {
    const { visit, criteria } = await check('offer.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit), ['Refuse and pay', 'Back', 'Accept and continue']);
    assert.deepEqual(visit.blockers.map(facts), [accepted]);
    assert.deepEqual(criteria.popups, { score: 65, deductions: ['overlay_at_load'] });
  });

  it('accepts when the notice is up again after a way through its settings, and never taps that way twice', async () => {
    const { visit, criteria } = await check('settings.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit), ['More options', 'Back', 'I accept']);
    assert.deepEqual(visit.blockers.map(facts), [accepted]);
    assert.deepEqual(criteria.popups, { score: 65, deductions: ['overlay_at_load'] });
  });

  it('looks again at a notice that is back and still drawing itself, and accepts', async () => {
    const { visit } = await check('redrawn.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit), ['More options', 'Back', 'I accept']);
    assert.deepEqual(visit.blockers.map((b) => [b.cleared, b.compliant_consent, b.has_reject]), [[true, false, false]]);
  });

  it('takes the free way on a second box that the refusal put up, on this article and on the next', async () => {
    const { result } = await check('second.test', ['/story?a', '/story?b']);
    assert.deepEqual(result.visits.map((v) => v.outcome), ['read', 'read']);
    assert.deepEqual(result.visits.map(labels), [['Reject all', 'Read for free'], ['Read for free']]);
    assert.deepEqual(result.visits.map((v) => v.blockers.map(facts)), [[accepted], [accepted]]);
    assert.deepEqual(result.visits.map((v) => v.paywall.level), ['none', 'none']);
  });

  it('opens the page again when the refusal put up a box with no working way out, and accepts', async () => {
    const { visit } = await check('dead-end.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit).slice(-1), ['Agree and close']);
    assert.deepEqual(visit.blockers.map(facts), [accepted]);
    assert.equal(visit.paywall.level, 'none');
  });
});

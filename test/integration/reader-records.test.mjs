import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSite } from '../../src/walk.mjs';
import { score } from '../../src/score.mjs';
import { articlePage, openFakeWeb } from './site.mjs';

// A box's controls can stand apart from it, a refusal that worked is a refusal, and the record
// holds only what the page did.

const agent = { token: 'mera-news-reading-check', suffix: 'compatible; mera-news-reading-check/test' };
const gone = (id) => `document.getElementById('${id}')?.remove()`;
const sheet = '<div id="sheet" style="position:fixed;inset:0;background:#0008;z-index:5"></div>';
const dialog = (inner) => `<div id="dialog" style="position:fixed;top:220px;left:24px;right:24px;background:#fff;z-index:6;padding:16px">${inner}</div>`;
const shut = `${gone('dialog')};${gone('sheet')};${gone('x')};${gone('bar')}`;
const overlay = (inner) => `<div id="box" style="position:fixed;inset:0;background:#fff;z-index:9;padding:24px">${inner}</div>`;
const SHORT = '<p>The council met on Monday evening.</p>';

const routes = {
  // A newsletter dialog whose close mark is a fixed element of its own, at the dialog's corner.
  'https://detached-close.test/story': articlePage({
    after: `${sheet}${dialog('<p>Get our morning newsletter every day of the week</p><input type="email"><button>Sign me up</button>')}
      <button id="x" aria-label="Close" style="position:fixed;top:176px;right:24px;width:40px;height:40px;z-index:7" onclick="${shut}">✕</button>`,
  }),
  // A cookie dialog whose buttons are in a fixed bar of their own at the foot of the screen.
  'https://detached-bar.test/story': articlePage({
    after: `${sheet}${dialog('<p>We use cookies to run this site and to measure how it is used by readers.</p>')}
      <div id="bar" style="position:fixed;left:0;right:0;bottom:0;height:64px;background:#fff;z-index:7"><button onclick="${shut}">Accept all</button><button onclick="${shut}">Deny all</button></div>`,
  }),

  // A refusal that works. The page shows the same notice once more when the reader scrolls.
  'https://returns.test/story': articlePage({
    after: `<script>
      const box = () => document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0;background:#fff;z-index:9;padding:24px"><p>We use cookies to run this site.</p><button onclick="this.parentElement.remove()">Accept all</button><button onclick="this.parentElement.remove()">Deny all</button></div>');
      box();
      let again = false;
      addEventListener('scroll', () => { if (!again && scrollY > 300) { again = true; box(); } });
    </script>`,
  }),

  // A refusal that works, then a notice of another kind with one control.
  'https://then-notice.test/story': articlePage({
    after: overlay(`<p>We use cookies to run this site.</p><button onclick="window.box.remove()">Accept all</button>
      <button onclick="window.box.innerHTML = '<p>Our terms of use have changed this month.</p><button onclick=&quot;window.box.remove()&quot;>OK</button>'">Deny all</button>`),
  }),

  // Refusing puts up a subscription box whose way on does nothing. The site remembers the
  // refusal, so the next article opens straight on that box.
  'https://dead-way.test/story?a': articlePage({ after: `<script>
    const second = ${JSON.stringify(overlay('<p>Subscribers only. Choose a plan.</p><button>Subscribe</button><button>Accept and read</button>'))};
    const firstBox = ${JSON.stringify(overlay('<p>We use cookies to run this site.</p><button onclick="sessionStorage.refused = 1; this.parentElement.outerHTML = second">Reject all</button><button onclick="window.box.remove()">Accept all</button>'))};
    document.body.insertAdjacentHTML('beforeend', sessionStorage.refused ? second : firstBox);
  </script>` }),

  // Refusing opens an offer, the offer opens a second box, and that one leads back to the notice.
  'https://detour.test/story': articlePage({
    after: `${overlay('<p>We use cookies to run this site.</p><button onclick="one()">Refuse and pay</button><button onclick="window.box.remove()">Accept all</button>')}<script>
      const first = window.box.innerHTML;
      function one() { window.box.innerHTML = '<p>Subscribers browse without tracking.</p><button onclick="two()">More</button>'; }
      function two() { window.box.innerHTML = '<p>Get our letters every morning.</p><button onclick="window.box.innerHTML = first">Back</button>'; }
    </script>`,
  }),

  // A short article under a fixed box with nothing in it, which draws a white cover by itself.
  'https://veiled.test/story': articlePage({
    head: '<style>.veil::before{content:"";position:absolute;inset:0;background:#fff}</style>',
    body: SHORT,
    after: '<div class="veil" style="position:fixed;top:0;left:0;right:0;height:48vh;z-index:9"></div>',
  }),
};
routes['https://dead-way.test/story?b'] = routes['https://dead-way.test/story?a'];

// An address that moves to its slash form, where a short story holds the number 451.
const counted = articlePage({ body: '<p>The council counted 451 votes for the old bridge on Monday evening, and people from both sides of the river came to listen to the result being read out by the clerk.</p>' });
const moved = createServer((req, res) => {
  if (req.url === '/story') return res.writeHead(301, { location: '/story/' }).end();
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(counted);
});

const choice = (c, p = 0.9) => ({ type: 'choice', choice: c, probabilities: { [c]: p }, confidence: p });
const key = (buttons, pattern) => Object.keys(buttons).find((k) => pattern.test(buttons[k])) ?? 'none';
// Names the kind from the words in the box and the controls by their labels, and is unsure
// whether a box that sells or asks for an address can be refused.
const decider = () => ({
  backend: 'local', model: 'fake', fallback: async () => null,
  decide: async ({ state, questions }) => {
    if (questions.level) return { level: choice(/Subscribers/.test(state.block_after_text) ? 'hard' : 'none'), end_unclear: { type: 'score', score: 0, confidence: 0.9 } };
    const { text, buttons } = state;
    const refusal = key(buttons, /deny|reject|refuse|more|back|^✕$/i);
    return {
      kind: choice(/cookies/i.test(text) ? 'consent' : /Subscribers/.test(text) ? 'paywall' : /newsletter|letters/.test(text) ? 'newsletter' : 'other'),
      has_reject: /Subscribers|letters/.test(text) ? { type: 'noul', yes: 0.5, confidence: 0.1 } : { type: 'noul', yes: refusal === 'none' ? 0.05 : 0.95, confidence: 0.9 },
      button: choice(refusal),
      proceed: choice(key(buttons, /accept|^ok$/i)),
    };
  },
});

let web;
let outDir;
before(async () => {
  web = await openFakeWeb(routes);
  outDir = await mkdtemp(join(tmpdir(), 'rc-records-'));
  await new Promise((resolve) => moved.listen(0, '127.0.0.1', resolve));
});
after(async () => {
  await web?.browser.close();
  moved.close();
});

async function check(host, paths = ['/story']) {
  const base = host.startsWith('http') ? host : `https://${host}`;
  const site = { id: host, urls: paths.map((p) => `${base}${p}`) };
  const result = await checkSite({ browser: web.browser, site, agent, decider: decider(), options: { outDir, translatePass: false, fetchText: web.fetchText } });
  return { result, visit: result.visits[0], criteria: score(result).scores?.criteria };
}
const labels = (visit) => visit.taps.filter((t) => t.purpose === 'dismiss').map((t) => t.label);
const facts = (b) => ({ kind: b.kind, cleared: b.cleared, has_reject: b.has_reject, compliant: b.compliant_consent, taps: b.taps_to_clear, returned: b.returned });

describe('what a box is made of and what is recorded of it', { concurrency: 2 }, () => {
  it('closes a dialog by a close mark or a row of buttons that stands apart from it', async () => {
    const mark = await check('detached-close.test');
    assert.equal(mark.visit.outcome, 'read');
    assert.deepEqual(labels(mark.visit), ['✕']);
    assert.deepEqual(mark.criteria.popups, { score: 65, deductions: ['overlay_at_load'] });
    const row = await check('detached-bar.test');
    assert.equal(row.visit.outcome, 'read');
    assert.deepEqual(labels(row.visit), ['Deny all']);
    assert.deepEqual(row.visit.blockers.map(facts), [{ kind: 'consent', cleared: true, has_reject: true, compliant: true, taps: 1, returned: false }]);
    assert.equal(row.criteria.popups.score, 100);
  });

  it('refuses again when a notice whose refusal worked is shown once more', async () => {
    const { visit, criteria } = await check('returns.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit), ['Deny all', 'Deny all']);
    assert.deepEqual(visit.blockers.map(facts), [{ kind: 'consent', cleared: true, has_reject: true, compliant: true, taps: 1, returned: true }]);
    assert.equal(criteria.popups.score, 100);
  });

  it('records a notice of another kind that follows a refusal as a box of its own, and goes on by its one control', async () => {
    const { visit } = await check('then-notice.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit), ['Deny all', 'OK']);
    assert.deepEqual(visit.blockers.map(facts), [
      { kind: 'consent', cleared: true, has_reject: true, compliant: true, taps: 1, returned: false },
      { kind: 'other', cleared: true, has_reject: false, compliant: false, taps: 1, returned: false },
    ]);
  });

  it('never takes a box for a notice\'s next screen on a later article when its way on did not clear it', async () => {
    const { result } = await check('dead-way.test', ['/story?a', '/story?b']);
    const later = result.visits[1];
    assert.deepEqual([later.outcome, later.paywall?.level], ['wall', 'hard']);
    assert.deepEqual(labels(later), []);
    assert.deepEqual(later.blockers.map((b) => b.kind), ['paywall']);
  });

  it('keeps nothing of the boxes its own taps opened on the way back to a notice', async () => {
    const { visit } = await check('detour.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit), ['Refuse and pay', 'More', 'Back', 'Accept all']);
    assert.equal(visit.blockers.length, 1);
    assert.deepEqual(visit.low_confidence.filter((k) => /^blocker_[2-9]\./.test(k)), []);
    assert.deepEqual([...new Set(visit.taps.map((t) => t.step))], ['blocked_1', 'body_tap']);
    assert.deepEqual(visit.shots.map((s) => s.step).filter((s) => /_[2-9]$/.test(s)), []);
  });

  it('does not call an article read under a cover drawn by a box with nothing in it', async () => {
    const { visit } = await check('veiled.test');
    assert.deepEqual([visit.outcome, visit.reason], ['error', 'cover_not_identified']);
  });

  it('reads a short article that names the number 451 at an address that moved to its slash form', async () => {
    const { result, visit } = await check(`http://127.0.0.1:${moved.address().port}`);
    assert.deepEqual([result.status, visit.outcome, visit.reason], ['rated', 'read', undefined]);
  });
});

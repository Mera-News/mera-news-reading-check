import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSite } from '../../src/walk.mjs';
import { score } from '../../src/score.mjs';
import { findings } from '../../src/findings.mjs';
import { articlePage, openFakeWeb } from './site.mjs';

// A box whose only way on is a control that plays an ad. The reader taps it, sits through the ad
// and reads on.

const agent = { token: 'mera-news-reading-check', suffix: 'compatible; mera-news-reading-check/test' };
const gate = '<p>Para seguir leyendo, mira un anuncio breve.</p><button onclick="play()">Ver anuncio</button>';
const boxOf = (inner) => `<div id="box" style="position:fixed;inset:0;background:#fff;z-index:9;padding:24px">${inner}</div>`;
const box = boxOf(gate);

const routes = {
  // The ad counts down for five seconds. Its close mark gives the reward up while the count runs
  // and puts the gate back; once the count is over it closes the ad.
  'https://gate.test/story': articlePage({
    after: `${box}<script>
      const first = window.box.innerHTML;
      let left = 0;
      function shut() { if (left > 0) window.box.innerHTML = first; else window.box.remove(); }
      function play() {
        left = 5;
        window.box.innerHTML = '<button aria-label="Cerrar" id="x" onclick="shut()">✕</button><p id="count"></p>';
        const tick = () => { window.count.textContent = left > 0 ? 'Recompensa en ' + left + ' s' : 'Gracias'; if (left > 0) { left--; setTimeout(tick, 1000); } };
        tick();
      }
    </script>`,
  }),

  // A promotion with one control that closes it at once. No ad is ever shown.
  'https://promo.test/story': articlePage({ after: boxOf('<p>Oferta de primavera en nuestra tienda.</p><button onclick="window.box.remove()">Seguir</button>') }),
  // The same, worded so that a model is sure it is an ad gate.
  'https://noad.test/story': articlePage({ after: boxOf('<p>Mira un anuncio para seguir.</p><button onclick="window.box.remove()">Ver y seguir</button>') }),

  // The control that says it plays an ad sends the reader to another page instead.
  'https://away.test/story': articlePage({
    after: `${boxOf('<p>Para seguir leyendo, mira un anuncio breve.</p><button onclick="location.href=\'/subscribe\'">Ver anuncio</button>')}<script>document.documentElement.style.overflow = 'hidden';</script>`,
  }),
  'https://away.test/subscribe': '<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Suscripción</title></head><body><p>Elige tu plan.</p></body></html>',

  // The ad ends on a card whose way on is a worded button, and a box of another kind follows it.
  'https://after.test/story': articlePage({
    after: `${box}<script>
      function play() {
        let left = 3;
        window.box.innerHTML = '<p id="count"></p>';
        const tick = () => {
          if (left > 0) { window.count.textContent = 'Recompensa en ' + left-- + ' s'; return setTimeout(tick, 1000); }
          window.box.innerHTML = '<p>Gracias por ver el anuncio.</p><button onclick="letter()">Continuar al artículo</button>';
        };
        tick();
      }
      function letter() { window.box.innerHTML = '<p>Recibe nuestro boletín cada mañana.</p><button>Apuntarme</button><button onclick="window.box.remove()">Ahora no</button>'; }
    </script>`,
  }),

  // An ad that shows no count and runs for ten seconds. Its close mark gives the reward up
  // before that and closes the ad after it.
  'https://silent.test/story': articlePage({
    after: `${box}<script>
      const first = window.box.innerHTML;
      let end = 0;
      function shut() { if (Date.now() < end) window.box.innerHTML = first; else window.box.remove(); }
      function play() {
        end = Date.now() + 10000;
        window.box.innerHTML = '<button aria-label="Cerrar" onclick="shut()">✕</button><p>Publicidad</p>';
      }
    </script>`,
  }),

  // The ad never ends and the page stays locked under it.
  'https://endless.test/story': articlePage({
    after: `${box}<script>
      document.documentElement.style.overflow = 'hidden';
      function play() { window.box.innerHTML = '<p>Publicidad</p>'; }
    </script>`,
  }),
};

const choice = (c, p = 0.9) => ({ type: 'choice', choice: c, probabilities: { [c]: p }, confidence: p });
// Reads a box whose one control plays an ad as an ad gate, and names that control as the way on.
const decider = {
  backend: 'local', model: 'fake', fallback: async () => null,
  decide: async ({ state, questions }) => {
    if (!questions.kind) return null;
    const named = (label) => Object.keys(state.buttons).find((k) => state.buttons[k] === label);
    const no = { type: 'noul', yes: 0, confidence: 0.9 };
    // Not sure of the kind, sure of the way on.
    if (named('Seguir')) return { kind: choice('ad_gate', 0.3), has_reject: no, button: choice('none'), proceed: choice(named('Seguir')) };
    if (named('Ver y seguir')) return { kind: choice('ad_gate'), has_reject: no, button: choice('none'), proceed: choice(named('Ver y seguir')) };
    if (named('Continuar al artículo')) return { kind: choice('ad'), has_reject: no, button: choice('none'), proceed: choice(named('Continuar al artículo')) };
    if (named('Ahora no')) return { kind: choice('newsletter'), has_reject: { type: 'noul', yes: 0.9, confidence: 0.9 }, button: choice(named('Ahora no')), proceed: choice('none') };
    const play = Object.keys(state.buttons).find((k) => /anuncio/.test(state.buttons[k]));
    return { kind: choice(play ? 'ad_gate' : 'ad'), has_reject: { type: 'noul', yes: 0, confidence: 0.9 }, button: choice('none'), proceed: choice(play ?? 'none') };
  },
};

let web;
let outDir;
before(async () => {
  web = await openFakeWeb(routes);
  outDir = await mkdtemp(join(tmpdir(), 'rc-ad-gate-'));
});
after(() => web?.browser.close());

async function check(host, options = {}) {
  const site = { id: host, urls: [`https://${host}/story`] };
  const result = await checkSite({ browser: web.browser, site, agent, decider, options: { outDir, translatePass: false, fetchText: web.fetchText, ...options } });
  const { scores } = score(result);
  return { result, visit: result.visits[0], scores };
}

describe('a box that lets the reader on only after an ad', { concurrency: 2 }, () => {
  it('taps the control, waits for the ad to end without giving the reward up, and reads the article', async () => {
    const { result, visit, scores } = await check('gate.test');
    assert.equal(visit.outcome, 'read');
    const [b] = visit.blockers;
    assert.deepEqual([visit.blockers.length, b.kind, b.cleared, b.returned], [1, 'ad_gate', true, false]);
    assert.ok(b.ad_wait_ms >= 5000 && b.ad_wait_ms < 30_000, `waited ${b.ad_wait_ms}`);
    assert.deepEqual(visit.taps.filter((t) => t.purpose === 'dismiss').map((t) => t.label), ['Ver anuncio', '✕']);
    // The worst box that can be passed: its row comes on top of the one for when it appeared,
    // and the taps the ad took are not charged again or counted toward the cap.
    assert.deepEqual(scores.criteria.popups, { score: 20, deductions: ['overlay_at_load', 'overlay_ad_gate'] });
    assert.equal(scores.capped, false);
    const found = findings(result, scores).find((f) => f.key === 'overlay_ad_gate');
    assert.equal(found.values.seconds, Math.round(b.ad_wait_ms / 1000));
  });

  it('ends as could not clear when the ad is still up at the end of the wait', async () => {
    const { visit, scores } = await check('endless.test', { adWaitMs: 8000 });
    assert.equal(visit.outcome, 'could_not_clear');
    const [b] = visit.blockers;
    assert.deepEqual([b.kind, b.cleared], ['ad_gate', false]);
    assert.ok(b.ad_wait_ms >= 8000, `waited ${b.ad_wait_ms}`);
    assert.deepEqual(scores.criteria.popups, { score: 50, deductions: ['overlay_at_load', 'overlay_many_taps'] });
  });

  it('charges no ad gate for a box whose control closes it with no ad shown, however the model reads it', async () => {
    for (const host of ['promo.test', 'noad.test']) {
      const { visit, scores } = await check(host);
      const [b] = visit.blockers;
      assert.deepEqual([host, visit.outcome, b.cleared, b.taps_to_clear, 'ad_wait_ms' in b], [host, 'read', true, 1, false]);
      assert.deepEqual(scores.criteria.popups, { score: 65, deductions: ['overlay_at_load'] });
    }
  });

  it('takes a control that leaves the page for no way on', async () => {
    const { visit, scores } = await check('away.test');
    const [b] = visit.blockers;
    assert.deepEqual([visit.outcome, b.cleared, 'ad_wait_ms' in b], ['could_not_clear', false, false]);
    assert.deepEqual(scores.criteria.popups, { score: 50, deductions: ['overlay_at_load', 'overlay_many_taps'] });
  });

  it('asks about the card an ad ends on and the box that follows it, and reads on', async () => {
    const { visit } = await check('after.test');
    const [b] = visit.blockers;
    assert.deepEqual(visit.taps.filter((t) => t.purpose === 'dismiss').map((t) => t.label), ['Ver anuncio', 'Continuar al artículo', 'Ahora no']);
    assert.deepEqual([visit.outcome, visit.blockers.length, b.kind, b.cleared], ['read', 1, 'ad_gate', true]);
    assert.ok(b.ad_wait_ms >= 3000, `waited ${b.ad_wait_ms}`);
  });

  it('plays an ad again when closing it early gave the reward up, and leaves it alone until the wait is over', async () => {
    const { visit } = await check('silent.test', { adWaitMs: 12_000 });
    const [b] = visit.blockers;
    assert.deepEqual(visit.taps.filter((t) => t.purpose === 'dismiss').map((t) => t.label), ['Ver anuncio', '✕', 'Ver anuncio', '✕']);
    assert.deepEqual([visit.outcome, b.kind, b.cleared, b.returned], ['read', 'ad_gate', true, false]);
  });
});

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSite } from '../../src/walk.mjs';
import { score } from '../../src/score.mjs';
import { articlePage, openFakeWeb } from './site.mjs';

// A box is closed by its own controls, and its taps are its own.

const agent = { token: 'mera-news-reading-check', suffix: 'compatible; mera-news-reading-check/test' };
const gone = (id) => `document.getElementById('${id}').remove()`;
const sheet = '<div id="sheet" style="position:fixed;inset:0;background:#0008;z-index:5"></div>';
const dialog = (inner) => `<div id="dialog" style="position:fixed;top:220px;left:24px;right:24px;background:#fff;z-index:6;padding:16px">${inner}</div>`;
const shut = `${gone('dialog')};${gone('sheet')}`;
// The site's own bar, above the sheet: a drawing in its corner opens the menu, which covers the screen.
const siteBar = `<div style="position:fixed;top:0;left:0;right:0;height:48px;background:#eee;z-index:7"><span>Bridge Courier</span>
  <div style="position:absolute;top:9px;right:12px;width:30px;height:30px;cursor:pointer" onclick="document.body.insertAdjacentHTML('beforeend', '<div id=&quot;menu&quot; style=&quot;position:fixed;inset:0;background:#fff;z-index:20&quot;><p>Sections of the site</p><button aria-label=&quot;Close&quot; onclick=&quot;this.parentElement.remove()&quot;>✕</button></div>')"><svg width="30" height="30"></svg></div></div>`;
// A round button with no name in the corner of the screen that opens the privacy settings.
const floater = `<a style="position:fixed;right:16px;bottom:16px;width:40px;height:40px;z-index:7;cursor:pointer;background:#ccd;border-radius:20px" onclick="document.body.insertAdjacentHTML('beforeend', '<div id=&quot;prefs&quot; style=&quot;position:fixed;inset:0;background:#fff;z-index:20&quot;><p>Customise your cookies</p><button aria-label=&quot;Close&quot; onclick=&quot;this.parentElement.remove()&quot;>✕</button></div>')"></a>`;

const routes = {
  // A cookie dialog on a sheet, under the site's bar.
  'https://bar.test/story': articlePage({
    after: `${sheet}${dialog(`<p>We use cookies to run this site.</p><button onclick="${shut}">Accept all</button><button onclick="${shut}">Deny all</button>`)}${siteBar}`,
  }),
  // The same dialog next to a floating settings button.
  'https://floater.test/story': articlePage({
    after: `${sheet}${dialog(`<p>We use cookies to run this site.</p><button onclick="${shut}">Accept all</button><button onclick="${shut}">Deny all</button>`)}${floater}`,
  }),

  // A newsletter dialog with its own close mark, and a thin app bar with another over the same sheet.
  'https://two-marks.test/story': articlePage({
    after: `${sheet}${dialog(`<p>Get our morning newsletter</p><button>Sign me up</button><button aria-label="Close" onclick="${shut}">✕</button>`)}
      <div id="bar" style="position:fixed;left:0;right:0;bottom:0;height:44px;background:#dde;z-index:7">Open in the Bridge app <button aria-label="Close" onclick="${gone('bar')}">×</button></div>`,
  }),

  // A small cookie card that the site's bar holds in its markup and shows at the foot of the screen.
  'https://held.test/story': articlePage({
    after: siteBar.replace(/<\/div>$/, `<div style="position:fixed;left:0;right:0;bottom:0;height:190px;background:#eef;padding:8px"><p>We use cookies to run this site.</p><button onclick="this.parentElement.remove()">Continue</button></div></div>`),
  }),

  // A sheet nobody can see, laid over the whole screen to catch the first touch, and a small cookie bar.
  'https://unseen-sheet.test/story': articlePage({
    after: `<div style="position:fixed;inset:0;background:rgba(255,255,255,0.01);z-index:5"></div>
      <div id="bar" style="position:fixed;left:0;right:0;bottom:0;height:120px;background:#c22;z-index:6"><p>We use cookies to run this site.</p><button onclick="${gone('bar')}">OK</button></div>`,
  }),

  // A box that takes a moment to go once its close mark is tapped. Either control closes it.
  'https://slow-close.test/story': articlePage({
    after: `<div id="box" style="position:fixed;inset:0;background:#fff;z-index:9;padding:24px"><p>You have five free stories left.</p>
      <button aria-label="Close" onclick="setTimeout(() => ${gone('box')}, 1800)">✕</button><a onclick="${gone('box')}">Continue without subscribing</a></div>`,
  }),
};

const choice = (c, p = 0.9) => ({ type: 'choice', choice: c, probabilities: { [c]: p }, confidence: p });
const key = (buttons, pattern) => Object.keys(buttons).find((k) => pattern.test(buttons[k])) ?? 'none';
const decider = () => ({
  backend: 'local', model: 'fake', fallback: async () => null,
  decide: async ({ state, questions }) => {
    if (questions.level) return { level: choice('none'), end_unclear: { type: 'score', score: 0, confidence: 0.9 } };
    const { text, buttons } = state;
    // It cannot tell two close marks apart, and names the one listed last.
    const refusal = [/deny|^×$/i, /continue without/i, /^✕$/].map((p) => key(buttons, p)).find((k) => k !== 'none') ?? 'none';
    return {
      kind: choice(/cookies/i.test(text) ? 'consent' : 'newsletter'),
      has_reject: { type: 'noul', yes: refusal === 'none' ? 0.05 : 0.95, confidence: 0.9 },
      button: choice(refusal),
      proceed: choice(key(buttons, /accept/i)),
    };
  },
});

let web;
let outDir;
before(async () => {
  web = await openFakeWeb(routes);
  outDir = await mkdtemp(join(tmpdir(), 'rc-own-'));
});
after(() => web?.browser.close());

async function check(host) {
  const site = { id: host, urls: [`https://${host}/story`] };
  const result = await checkSite({ browser: web.browser, site, agent, decider: decider(), options: { outDir, translatePass: false, fetchText: web.fetchText } });
  return { visit: result.visits[0], criteria: score(result).scores?.criteria };
}
const labels = (visit) => visit.taps.filter((t) => t.purpose === 'dismiss').map((t) => t.label);

describe('a box and the bars that are not part of it', { concurrency: 2 }, () => {
  it('never takes a drawing on the site\'s bar or a floating button for the close of a dialog', async () => {
    for (const host of ['bar.test', 'floater.test']) {
      const { visit, criteria } = await check(host);
      assert.equal(visit.outcome, 'read');
      assert.deepEqual(labels(visit), ['Deny all']);
      assert.equal(visit.blockers.length, 1);
      assert.ok(!visit.blockers[0].text.includes('Bridge Courier'), visit.blockers[0].text);
      assert.equal(criteria.popups.score, 100);
    }
  });

  it('closes a dialog by its own close mark, and charges it one tap, when a thin bar beside it has one too', async () => {
    const { visit, criteria } = await check('two-marks.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit), ['✕']);
    assert.equal(visit.blockers[0].taps_to_clear, 1);
    assert.deepEqual(criteria.popups, { score: 65, deductions: ['overlay_at_load'] });
  });

  it('takes no small card or bar for a box over the article because of what holds it or what lies unseen under it', async () => {
    for (const host of ['held.test', 'unseen-sheet.test']) {
      const { visit, criteria } = await check(host);
      assert.equal(visit.outcome, 'read', host);
      assert.deepEqual(labels(visit), []);
      assert.deepEqual(visit.blockers, []);
      assert.equal(criteria.popups.score, 100);
    }
  });

  it('looks again before it taps a box a second time, and charges one tap for a box that was on its way out', async () => {
    const { visit, criteria } = await check('slow-close.test');
    assert.equal(visit.outcome, 'read');
    assert.deepEqual(labels(visit), ['✕']);
    assert.equal(visit.blockers[0].taps_to_clear, 1);
    assert.deepEqual(criteria.popups, { score: 65, deductions: ['overlay_at_load'] });
  });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockerRequest, readBlocker, endRequest, readEnd } from '../src/questions.mjs';

const blocker = { coverage: 0.62, text: 'We value your privacy', buttons: [{ index: 1, label: 'Accept' }, { index: 2, label: 'Reject all' }] };
const choice = (choice, probabilities) => ({ type: 'choice', choice, probabilities, confidence: Math.max(...Object.values(probabilities)) });

test('blockerRequest builds state and questions', () => {
  const r = blockerRequest(blocker, { lang: 'en' });
  assert.deepEqual(r.state, { page_language: 'en', covers_percent: 62, text: 'We value your privacy', buttons: { b1: 'Accept', b2: 'Reject all' } });
  assert.deepEqual(Object.keys(r.questions.button.criteria), ['b1', 'b2', 'none']);
  assert.deepEqual(Object.keys(r.questions.proceed.criteria), ['b1', 'b2', 'none']);
  assert.equal(r.questions.has_reject.type, 'noul');
  assert.equal(Object.keys(r.questions.kind.criteria).length, 9);
  assert.ok('ad_gate' in r.questions.kind.criteria);
});

test('readBlocker, confident', () => {
  const r = readBlocker({
    kind: choice('consent', { consent: 0.9, other: 0.1 }),
    has_reject: { type: 'noul', yes: 0.95, confidence: 0.9 },
    button: choice('b2', { b1: 0.1, b2: 0.8, none: 0.1 }),
    proceed: choice('b1', { b1: 0.9, b2: 0.1 }),
  }, blocker);
  assert.deepEqual(r, { kind: 'consent', kind_confidence: 0.9, has_reject: true, button: 2, proceed: 1, low: [] });
});

test('readBlocker, unsure', () => {
  const r = readBlocker({
    kind: choice('consent', { consent: 0.45, other: 0.4, ad: 0.15 }),
    has_reject: { type: 'noul', yes: 0.5, confidence: 0.2 },
    button: choice('none', { b1: 0.2, b2: 0.2, none: 0.6 }),
  }, blocker);
  assert.equal(r.has_reject, null);
  assert.equal(r.button, null);
  assert.equal(r.proceed, null);
  assert.deepEqual(r.low, ['kind', 'has_reject', 'proceed']);
});

test('readBlocker, missing', () => {
  assert.deepEqual(readBlocker(null, blocker), { kind: 'other', kind_confidence: 0, has_reject: null, button: null, proceed: null, low: ['kind', 'has_reject', 'button', 'proceed'] });
});

test('endRequest and readEnd', () => {
  const r = endRequest({ wall_text: 'Subscribe', after_article: ['Related'], lang: 'de', visible_chars: 4200 });
  // The model never sees the article: it is told how much of it the reader could read.
  assert.deepEqual(r.state, { page_language: 'de', article_characters_read: 4200, block_after_text: 'Subscribe', after_article: ['Related'] });
  assert.equal(r.questions.end_unclear.criteria.length, 5);
  assert.deepEqual(Object.keys(r.questions.level.criteria), ['none', 'metered', 'signup', 'lead_in', 'hard']);
  // A login that costs nothing is a sign-up, however little of the article was read.
  assert.deepEqual(Object.entries(r.questions.level.criteria).filter(([, text]) => /login/.test(text)).map(([key]) => key), ['signup']);
  const sure = readEnd({ level: choice('hard', { hard: 0.9, none: 0.1 }), end_unclear: { type: 'score', score: 3.6, confidence: 0.8 } });
  assert.deepEqual(sure, { level: 'hard', end_unclear: 4, low: [] });
  const unsure = readEnd({ level: choice('hard', { hard: 0.5, none: 0.45, signup: 0.05 }), end_unclear: { type: 'score', score: 1, confidence: 0.2 } });
  assert.deepEqual(unsure.low, ['level', 'end_unclear']);
  assert.deepEqual(readEnd(null), { level: null, end_unclear: null, low: ['level', 'end_unclear'] });
});

test('readBlocker, doubt between two controls that both lead on is still a way on', () => {
  const read = (probabilities) => readBlocker({
    kind: choice('consent', { consent: 0.99 }),
    proceed: { type: 'choice', choice: 'b1', probabilities, confidence: 0.19 },
  }, blocker);
  assert.ok(!read({ b1: 0.46, b2: 0.43, none: 0.11 }).low.includes('proceed'));
  assert.equal(read({ b1: 0.46, b2: 0.43, none: 0.11 }).proceed, 1);
  // Doubt that any control leads on stays doubt.
  assert.ok(read({ b1: 0.46, b2: 0.2, none: 0.34 }).low.includes('proceed'));
});

test('readBlocker, a model sure that a refusal is offered and torn on naming it gives its best guess', () => {
  const read = (yes, probabilities) => readBlocker({
    kind: choice('consent', { consent: 0.99 }),
    has_reject: { type: 'noul', yes, confidence: 0.9 },
    button: { type: 'choice', choice: 'none', probabilities, confidence: 0.48 },
  }, blocker);
  const torn = read(0.95, { none: 0.53, b2: 0.44, b1: 0.03 });
  assert.equal(torn.button, 2);
  assert.ok(torn.low.includes('button'));
  assert.equal(read(0.5, { none: 0.53, b2: 0.44, b1: 0.03 }).button, null);
  assert.equal(read(0.95, { none: 0.9, b2: 0.1 }).button, null);
});

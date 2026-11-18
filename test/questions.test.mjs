import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockerRequest, readBlocker, endRequest, readEnd } from '../src/questions.mjs';

const blocker = { coverage: 0.62, text: 'We value your privacy', buttons: [{ index: 1, label: 'Accept' }, { index: 2, label: 'Reject all' }] };
const choice = (choice, probabilities) => ({ type: 'choice', choice, probabilities, confidence: Math.max(...Object.values(probabilities)) });

test('blockerRequest builds state and questions', () => {
  const r = blockerRequest(blocker, { lang: 'en' });
  assert.deepEqual(r.state, { page_language: 'en', covers_percent: 62, text: 'We value your privacy', buttons: { b1: 'Accept', b2: 'Reject all' } });
  assert.deepEqual(Object.keys(r.questions.button.criteria), ['b1', 'b2', 'none']);
  assert.equal(r.questions.has_reject.type, 'noul');
  assert.equal(Object.keys(r.questions.kind.criteria).length, 8);
});

test('readBlocker, confident', () => {
  const r = readBlocker({
    kind: choice('consent', { consent: 0.9, other: 0.1 }),
    has_reject: { type: 'noul', yes: 0.95, confidence: 0.9 },
    button: choice('b2', { b1: 0.1, b2: 0.8, none: 0.1 }),
  }, blocker);
  assert.deepEqual(r, { kind: 'consent', kind_confidence: 0.9, has_reject: true, button: 2, low: [] });
});

test('readBlocker, unsure', () => {
  const r = readBlocker({
    kind: choice('consent', { consent: 0.45, other: 0.4, ad: 0.15 }),
    has_reject: { type: 'noul', yes: 0.5, confidence: 0.2 },
    button: choice('none', { b1: 0.2, b2: 0.2, none: 0.6 }),
  }, blocker);
  assert.equal(r.has_reject, null);
  assert.equal(r.button, null);
  assert.deepEqual(r.low, ['kind', 'has_reject']);
});

test('readBlocker, missing', () => {
  assert.deepEqual(readBlocker(null, blocker), { kind: 'other', kind_confidence: 0, has_reject: null, button: null, low: ['kind', 'has_reject', 'button'] });
});

test('endRequest and readEnd', () => {
  const r = endRequest({ wall_text: 'Subscribe', after_article: ['Related'], lang: 'de' });
  assert.equal(r.questions.end_unclear.criteria.length, 5);
  assert.deepEqual(Object.keys(r.questions.level.criteria), ['none', 'metered', 'signup', 'lead_in', 'hard']);
  const sure = readEnd({ level: choice('hard', { hard: 0.9, none: 0.1 }), end_unclear: { type: 'score', score: 3.6, confidence: 0.8 } });
  assert.deepEqual(sure, { level: 'hard', end_unclear: 4, low: [] });
  const unsure = readEnd({ level: choice('hard', { hard: 0.5, none: 0.45, signup: 0.05 }), end_unclear: { type: 'score', score: 1, confidence: 0.2 } });
  assert.deepEqual(unsure.low, ['level', 'end_unclear']);
  assert.deepEqual(readEnd(null), { level: null, end_unclear: null, low: ['level', 'end_unclear'] });
});

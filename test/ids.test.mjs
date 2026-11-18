import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileId, shardOf } from '../src/ids.mjs';

test('fileId is file-safe, stable and unique', () => {
  assert.match(fileId('https://example.com/a b'), /^https___example.com_a_b-[0-9a-f]{8}$/);
  assert.equal(fileId('site-1'), fileId('site-1'));
  assert.notEqual(fileId('a/b'), fileId('a_b'));
});

test('shardOf is stable and in range', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const s = shardOf(`site-${i}`, 4);
    assert.ok(Number.isInteger(s) && s >= 0 && s < 4);
    assert.equal(s, shardOf(`site-${i}`, 4));
    seen.add(s);
  }
  assert.equal(seen.size, 4);
  // SHA-256("abc") starts ba7816bf.
  assert.equal(shardOf('abc', 1000), 0xba7816bf % 1000);
});

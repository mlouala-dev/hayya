import test from 'node:test';
import assert from 'node:assert/strict';
import { HistoryBuffer } from '../web/history.js';

test('history wraps in chronological order and reuses its allocated records', () => {
  let allocations = 0;
  const history = new HistoryBuffer(3, { onAllocate: () => allocations++ });
  for (let i = 0; i < 1000; i++) history.push({ x: i, y: -i });
  assert.equal(allocations, 3);
  assert.equal(history.length, 3);
  assert.deepEqual(history.map(record => record.x), [997, 998, 999]);
  assert.equal(history.at(-1).x, 999);
  assert.equal(history.at(3), undefined);
  assert.equal(history.at(-4), undefined);
});

test('newest-first tails retain their newest samples across capacity changes', () => {
  const tail = new HistoryBuffer(4, { newestFirst: true });
  for (let i = 0; i < 7; i++) tail.push({ x: i, y: i });
  assert.deepEqual(tail.map(point => point.x), [6, 5, 4, 3]);
  tail.resize(2);
  assert.deepEqual(tail.map(point => point.x), [6, 5]);
  tail.resize(5);
  tail.push({ x: 7, y: 7 });
  assert.deepEqual(tail.map(point => point.x), [7, 6, 5]);
  tail.length = 1;
  assert.equal(tail.at(0).x, 7);
  assert.equal(tail.every(point => Number.isFinite(point.x)), true);
});

test('reserve exposes reusable storage and disabled histories remain empty', () => {
  const history = new HistoryBuffer(1);
  const first = history.reserve(); first.x = 2;
  const second = history.reserve(); second.x = 3;
  assert.equal(first, second);
  assert.equal(history.at(0).x, 3);
  history.clear();
  assert.equal(history.length, 0);
  assert.equal(history.reserve(), first);
  history.resize(0);
  assert.equal(history.reserve(), null);
  assert.equal(history.push({ x: 9 }), 0);
  assert.deepEqual([...history], []);
});

test('expiry pruning preserves append order after old records are removed', () => {
  let cutoff = -1;
  const history = new HistoryBuffer(3, { prune(buffer) {
    while (buffer.size && buffer.slots[buffer.start].time < cutoff) buffer.removeOldest();
  } });
  history.push({ time: 1 }); history.push({ time: 2 }); history.push({ time: 3 });
  cutoff = 3;
  assert.equal(history.length, 1);
  history.push({ time: 4 });
  assert.deepEqual(history.map(record => record.time), [3, 4]);
  assert.ok(history.some(record => record.time === 4));
});

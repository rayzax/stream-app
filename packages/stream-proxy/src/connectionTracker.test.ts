import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConnectionTracker } from './connectionTracker.js';

test('enforces the per-provider limit across sessions', () => {
  const t = new ConnectionTracker();
  const a = t.acquire('p1', 's1', 'live:1', 2);
  const b = t.acquire('p1', 's2', 'live:2', 2);
  assert.ok(a && b);
  assert.equal(t.acquire('p1', 's3', 'live:3', 2), null);
  assert.equal(t.canAdmit('p1', 's3', 2), false);
  assert.equal(t.activeCount('p1'), 2);
  // Other providers are independent.
  assert.ok(t.acquire('p2', 's3', 'live:3', 1));
  a.release();
  assert.ok(t.acquire('p1', 's3', 'live:3', 2));
});

test('same session switching streams replaces its connection and is not double counted', () => {
  const t = new ConnectionTracker();
  const first = t.acquire('p1', 's1', 'live:1', 1)!;
  assert.ok(first);
  assert.equal(t.canAdmit('p1', 's1', 1), true);
  const second = t.acquire('p1', 's1', 'live:2', 1)!;
  assert.ok(second);
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, false);
  assert.equal(t.activeCount('p1'), 1);
  // Stale release of the replaced lease must not free the new one.
  first.release();
  assert.equal(t.activeCount('p1'), 1);
});

test('same stream re-requested aborts the old connection (no untracked upstream)', () => {
  // Regression: previously the old lease was overwritten but left open, so
  // after the new one released, activeCount hit 0 while the first upstream
  // connection was still live — letting other users exceed the cap.
  const t = new ConnectionTracker();
  const first = t.acquire('p1', 's1', 'series:9', 1)!;
  const again = t.acquire('p1', 's1', 'series:9', 1)!;
  assert.equal(first.signal.aborted, true);
  assert.equal(again.signal.aborted, false);
  assert.equal(t.activeCount('p1'), 1);
  again.release();
  assert.equal(t.activeCount('p1'), 0);
  first.release(); // stale lease release must not affect counts
  assert.equal(t.activeCount('p1'), 0);
});

test('release aborts the upstream signal (client gone before fetch resolved)', () => {
  const t = new ConnectionTracker();
  const l = t.acquire('p1', 's1', 'live:1', 1)!;
  l.release();
  assert.equal(l.signal.aborted, true);
});

test('session moving to another provider frees the old provider', () => {
  const t = new ConnectionTracker();
  t.acquire('p1', 's1', 'live:1', 1);
  t.acquire('p2', 's1', 'live:1', 1);
  assert.equal(t.activeCount('p1'), 0);
  assert.equal(t.activeCount('p2'), 1);
});

test('release is idempotent and never goes negative', () => {
  const t = new ConnectionTracker();
  const l = t.acquire('p1', 's1', 'live:1', 1)!;
  l.release();
  l.release();
  assert.equal(t.activeCount('p1'), 0);
  assert.equal(t.activeCount('nope'), 0);
  assert.ok(t.acquire('p1', 's2', 'live:1', 1));
  assert.equal(t.activeCount('p1'), 1);
});

test('leaked leases expire after max age', () => {
  let now = 1000;
  const t = new ConnectionTracker(500, () => now);
  const l = t.acquire('p1', 's1', 'live:1', 1)!;
  now += 501;
  assert.equal(t.activeCount('p1'), 0);
  assert.equal(l.signal.aborted, true);
});

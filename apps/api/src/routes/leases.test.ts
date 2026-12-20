// End to end: homelab RemoteLeaseTrackers talking to the real lease routes
// over HTTP, sharing one ConnectionTracker with the Cloud Run proxy.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { ConnectionTracker, RemoteLeaseTracker, CoordinatorUnavailableError } from '@stream/proxy';
import { leaseRoutes } from './leases.js';
import { pickHomelabNode } from './stream.js';
import { parseHomelabProxyUrls, type AppConfig } from '../config.js';

const KEY = 'test-hmac-key';
const closers: Array<() => Promise<void>> = [];
after(async () => {
  for (const c of closers) await c();
});

async function coordinator(maxConnections = 2) {
  const tracker = new ConnectionTracker();
  const config = {
    streamTokenHmacKey: KEY,
    providers: [{ id: 'elite', maxConnections }],
  } as unknown as AppConfig;
  const app = Fastify();
  await leaseRoutes(app, config, tracker);
  await app.listen({ port: 0, host: '127.0.0.1' });
  closers.push(() => app.close());
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  return { tracker, url, app };
}

function node(url: string, nodeId: string, hmacKey = KEY) {
  return new RemoteLeaseTracker({ coordinatorUrl: url, hmacKey, nodeId, timeoutMs: 1_000 });
}

test('nodes and Cloud Run share the provider limit', async () => {
  const { tracker, url } = await coordinator(2);
  const lab2 = node(url, 'lab2');
  const lab = node(url, 'lab');
  assert.ok(await lab2.acquire('elite', 's1', 'live:1'));
  assert.ok(tracker.acquire('elite', 's2', 'live:2', 2), 'Cloud Run takes the second slot');
  assert.equal(await lab.acquire('elite', 's3', 'live:3'), null, 'standby node is refused at capacity');
  assert.equal(tracker.activeCount('elite'), 2);
});

test('release frees the slot on the API', async () => {
  const { tracker, url } = await coordinator(1);
  const lab2 = node(url, 'lab2');
  const lease = (await lab2.acquire('elite', 's1', 'live:1'))!;
  assert.equal(tracker.activeCount('elite'), 1);
  lease.release();
  assert.equal(lease.signal.aborted, true);
  for (let i = 0; i < 50 && tracker.activeCount('elite') > 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(tracker.activeCount('elite'), 0);
});

test('a session that moved to another path is torn down on the next heartbeat', async () => {
  const { tracker, url } = await coordinator(2);
  const lab2 = node(url, 'lab2');
  const lease = (await lab2.acquire('elite', 's1', 'live:1'))!;
  tracker.acquire('elite', 's1', 'live:9', 2); // same viewer now streams via Cloud Run
  await lab2.heartbeat();
  assert.equal(lease.signal.aborted, true);
  assert.equal(lab2.activeLeaseCount, 0);
  assert.equal(tracker.activeCount('elite'), 1);
});

test('a new stream by the same session on the node replaces its old one', async () => {
  const { tracker, url } = await coordinator(1);
  const lab2 = node(url, 'lab2');
  const first = (await lab2.acquire('elite', 's1', 'live:1'))!;
  const second = (await lab2.acquire('elite', 's1', 'live:2'))!;
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, false);
  assert.equal(tracker.activeCount('elite'), 1);
});

test('an API restart loses nothing: the next heartbeat re-adopts running streams', async () => {
  const first = await coordinator(2);
  const lab2 = node(first.url, 'lab2');
  const lease = (await lab2.acquire('elite', 's1', 'live:1'))!;
  // Simulate the restart: a fresh tracker behind the same node.
  const second = await coordinator(2);
  (lab2 as unknown as { base: string }).base = second.url;
  await lab2.heartbeat();
  assert.equal(lease.signal.aborted, false);
  assert.equal(second.tracker.activeCount('elite'), 1);
});

test('a wrong key is rejected and the node refuses streams', async () => {
  const { url } = await coordinator();
  const rogue = node(url, 'lab2', 'not-the-key');
  await assert.rejects(rogue.acquire('elite', 's1', 'live:1'), CoordinatorUnavailableError);
  assert.equal(rogue.coordinatorReachable, false);
});

test('coordinator down: acquire refuses, health recovers once it is back', async () => {
  const { url, app } = await coordinator();
  const lab2 = node('http://127.0.0.1:1', 'lab2');
  await assert.rejects(lab2.acquire('elite', 's1', 'live:1'), CoordinatorUnavailableError);
  assert.equal(lab2.coordinatorReachable, false);
  (lab2 as unknown as { base: string }).base = url;
  await lab2.heartbeat(); // empty heartbeat doubles as a probe
  assert.equal(lab2.coordinatorReachable, true);
  void app;
});

test('malformed lease requests are rejected', async () => {
  const { url } = await coordinator();
  const { deriveLeaseAuthToken } = await import('@stream/proxy');
  const post = (path: string, body: unknown) =>
    fetch(`${url}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${deriveLeaseAuthToken(KEY)}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  assert.equal((await post('/api/lease/acquire', { node: 'lab2', leaseId: 'x', providerId: 'elite', sessionId: 's', key: 'live:1' })).status, 400);
  assert.equal(
    (await post('/api/lease/acquire', { node: 'LAB 2', leaseId: crypto.randomUUID(), providerId: 'elite', sessionId: 's', key: 'live:1' })).status,
    400,
  );
  assert.equal(
    (await post('/api/lease/acquire', { node: 'lab2', leaseId: crypto.randomUUID(), providerId: 'nope', sessionId: 's', key: 'live:1' })).status,
    400,
  );
});

test('pickHomelabNode: first healthy node in priority order, checked in parallel', async () => {
  const health: Record<string, boolean> = { a: false, b: true, c: true };
  assert.equal(await pickHomelabNode(['a', 'b', 'c'], async (u) => health[u]), 'b');
  assert.equal(await pickHomelabNode(['a'], async (u) => health[u]), null);
  assert.equal(await pickHomelabNode([], async () => true), null);
  let started = 0;
  const slow = (ok: boolean) => async () => {
    started++;
    await new Promise((r) => setTimeout(r, 50));
    return ok;
  };
  const t0 = Date.now();
  const picks = ['x', 'y'];
  const fns: Record<string, () => Promise<boolean>> = { x: slow(false), y: slow(true) };
  assert.equal(await pickHomelabNode(picks, (u) => fns[u]()), 'y');
  assert.equal(started, 2);
  assert.ok(Date.now() - t0 < 95, 'checks overlap');
});

test('parseHomelabProxyUrls', () => {
  assert.deepEqual(parseHomelabProxyUrls({}), []);
  assert.deepEqual(parseHomelabProxyUrls({ HOMELAB_PROXY_URL: 'https://one.example/' }), ['https://one.example']);
  assert.deepEqual(
    parseHomelabProxyUrls({ HOMELAB_PROXY_URLS: ' https://lab2.example , https://lab.example,https://lab2.example' }),
    ['https://lab2.example', 'https://lab.example'],
  );
  assert.throws(() => parseHomelabProxyUrls({ HOMELAB_PROXY_URLS: 'http://lab.example' }), /https/);
  assert.throws(() => parseHomelabProxyUrls({ HOMELAB_PROXY_URLS: 'not a url' }), /invalid/);
});

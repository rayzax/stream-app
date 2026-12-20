import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { streamProxyPlugin } from './proxy.js';
import { ConnectionTracker, type Lease, type LeaseTracker } from './connectionTracker.js';
import { issueStreamToken } from './tokens.js';

const KEY = 'k';
const closers: Array<() => Promise<void>> = [];
after(async () => {
  for (const c of closers) await c();
});

const seenUa: Array<string | undefined> = [];

async function setup(mode: 'endless' | 'error' = 'endless', trackerOverride?: LeaseTracker) {
  const upstream = http.createServer((req, res) => {
    seenUa.push(req.headers['user-agent']);
    if (mode === 'error') {
      res.statusCode = 503;
      res.end('nope');
      return;
    }
    res.writeHead(200, { 'content-type': 'video/mp2t' });
    const iv = setInterval(() => res.write('x'.repeat(100)), 10);
    res.on('close', () => clearInterval(iv));
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  const up = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  const tracker = new ConnectionTracker();
  const app = Fastify();
  await app.register(streamProxyPlugin, {
    providers: [
      { id: 'primary', maxConnections: 1, server: up, username: 'u', password: 'p' },
      { id: 'elite', maxConnections: 2, server: up, username: 'u', password: 'p' },
    ],
    hmacKey: KEY,
    tracker: trackerOverride ?? tracker,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  closers.push(async () => {
    upstream.closeAllConnections();
    upstream.close();
    await app.close();
  });
  return { base, tracker };
}

function open(url: string): Promise<{ status: number; destroy: () => void }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      res.on('data', () => {});
      res.on('error', () => {});
      resolve({ status: res.statusCode!, destroy: () => req.destroy() });
    });
    req.on('error', reject);
  });
}

async function waitFor(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) assert.fail('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const tok = (o: { sid?: string; sess: string; p?: string }) =>
  issueStreamToken({ sid: o.sid ?? '1', t: 'live', sess: o.sess, p: o.p }, KEY);

test('releases the connection when the client aborts', async () => {
  const { base, tracker } = await setup();
  const c = await open(`${base}/stream/live?token=${tok({ sess: 's1', p: 'elite' })}`);
  assert.equal(c.status, 200);
  assert.equal(tracker.activeCount('elite'), 1);
  c.destroy();
  await waitFor(() => tracker.activeCount('elite') === 0);
});

test('429 when provider is full; frees after close', async () => {
  const { base, tracker } = await setup();
  const a = await open(`${base}/stream/live?token=${tok({ sess: 's1', p: 'primary' })}`);
  assert.equal(a.status, 200);
  const b = await open(`${base}/stream/live?token=${tok({ sess: 's2', p: 'primary' })}`);
  assert.equal(b.status, 429);
  assert.equal(tracker.activeCount('primary'), 1);
  a.destroy();
  await waitFor(() => tracker.activeCount('primary') === 0);
  const c = await open(`${base}/stream/live?token=${tok({ sess: 's2', p: 'primary' })}`);
  assert.equal(c.status, 200);
  c.destroy();
  await waitFor(() => tracker.activeCount('primary') === 0);
});

test('releases on upstream error status', async () => {
  const { base, tracker } = await setup('error');
  const r = await open(`${base}/stream/live?token=${tok({ sess: 's1', p: 'elite' })}`);
  assert.equal(r.status, 502);
  await waitFor(() => tracker.activeCount('elite') === 0);
});

test('unknown provider is 401; missing p maps to primary', async () => {
  const { base, tracker } = await setup();
  const bad = await open(`${base}/stream/live?token=${tok({ sess: 's1', p: 'ghost' })}`);
  assert.equal(bad.status, 401);
  const none = await open(`${base}/stream/live`);
  assert.equal(none.status, 401);
  const legacy = await open(`${base}/stream/live?token=${tok({ sess: 's1' })}`);
  assert.equal(legacy.status, 200);
  assert.equal(tracker.activeCount('primary'), 1);
  legacy.destroy();
  await waitFor(() => tracker.activeCount('primary') === 0);
});

test('sends an explicit User-Agent upstream', async () => {
  const { base, tracker } = await setup();
  const c = await open(`${base}/stream/live?token=${tok({ sess: 's9', p: 'elite' })}`);
  assert.equal(c.status, 200);
  assert.equal(seenUa[seenUa.length - 1], 'VLC/3.0.20 LibVLC/3.0.20');
  c.destroy();
  await waitFor(() => tracker.activeCount('elite') === 0);
});

test('503 coordinator_unavailable when the remote tracker cannot reach the API', async () => {
  const { base } = await setup('endless', {
    acquire: async () => {
      throw new Error('down');
    },
  });
  const r = await open(`${base}/stream/live?token=${tok({ sess: 's1', p: 'elite' })}`);
  assert.equal(r.status, 503);
  r.destroy();
});

test('a client that leaves while a remote acquire is pending does not leak the lease', async () => {
  let resolveAcquire!: (l: Lease) => void;
  let released = false;
  const controller = new AbortController();
  const { base } = await setup('endless', {
    acquire: () =>
      new Promise<Lease>((r) => {
        resolveAcquire = r;
      }),
  });
  const req = http.get(`${base}/stream/live?token=${tok({ sess: 's1', p: 'elite' })}`);
  req.on('error', () => {});
  await waitFor(() => resolveAcquire !== undefined);
  req.destroy();
  await new Promise((r) => setTimeout(r, 50));
  resolveAcquire({
    signal: controller.signal,
    release: () => {
      released = true;
    },
  });
  await waitFor(() => released);
});

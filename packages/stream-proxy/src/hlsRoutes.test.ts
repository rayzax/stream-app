import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn as nodeSpawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { streamProxyPlugin } from './proxy.js';
import { ConnectionTracker } from './connectionTracker.js';
import { HlsSessionManager, detectFfmpeg, type HlsProcess, type SpawnFn } from './hlsSessions.js';
import { issueStreamToken } from './tokens.js';

const KEY = 'k';
const closers: Array<() => Promise<void>> = [];
after(async () => {
  for (const c of closers.reverse()) await c();
});

class FakeFfmpeg extends EventEmitter implements HlsProcess {
  stdin = new PassThrough();
  stderr = new PassThrough();
  constructor(args: string[], write = true) {
    super();
    this.stdin.resume();
    if (!write) return;
    const dir = dirname(args[args.length - 1]);
    void (async () => {
      try {
      await writeFile(join(dir, 'seg0.ts'), 'SEG0');
      await writeFile(join(dir, 'seg1.ts'), 'SEG1');
      await writeFile(
        join(dir, 'live.m3u8'),
        '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg0.ts\n#EXTINF:4.0,\nseg1.ts\n',
      );
      } catch { /* dir already torn down */ }
    })();
  }
  kill() {
    queueMicrotask(() => this.emit('exit', null));
    return true;
  }
}

async function setup(spawn: SpawnFn | undefined, available = true) {
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'video/mp2t' });
    const iv = setInterval(() => res.write(Buffer.alloc(188)), 10);
    res.on('close', () => clearInterval(iv));
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  const up = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  const base = await mkdtemp(join(tmpdir(), 'hlsroute-'));
  const hls = new HlsSessionManager({ maxSessions: 2, baseDir: base, noTimer: true, spawn, available });
  const tracker = new ConnectionTracker();
  const app = Fastify();
  await app.register(streamProxyPlugin, {
    providers: [{ id: 'primary', maxConnections: 1, server: up, username: 'u', password: 'p' }],
    hmacKey: KEY,
    tracker,
    hls,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  closers.push(async () => {
    upstream.closeAllConnections();
    upstream.close();
    await app.close();
    await rm(base, { recursive: true, force: true });
  });
  return { url, hls, tracker };
}

const tok = (sess: string, sid = '5', t: 'live' | 'series' = 'live') =>
  issueStreamToken({ sid, t, sess, p: 'primary' }, KEY);

test('playlist: 401 for bad / series tokens; 503 when ffmpeg unavailable', async () => {
  const { url } = await setup(undefined, false);
  assert.equal((await fetch(`${url}/stream/hls/live.m3u8?token=nope`)).status, 401);
  assert.equal((await fetch(`${url}/stream/hls/live.m3u8?token=${tok('s', '5', 'series')}`)).status, 401);
  assert.equal((await fetch(`${url}/stream/hls/live.m3u8`)).status, 401);
  const res = await fetch(`${url}/stream/hls/live.m3u8?token=${tok('s')}`);
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'hls_unavailable' });
});

test('playlist + segment served with rewritten URIs, correct types, traversal rejected', async () => {
  const { url, tracker, hls } = await setup((args) => new FakeFfmpeg(args));
  const token = tok('s1');
  const res = await fetch(`${url}/stream/hls/live.m3u8?token=${token}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/vnd.apple.mpegurl');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.text();
  assert.ok(body.includes(`seg?token=${encodeURIComponent(token)}&n=seg0.ts`));
  assert.equal(tracker.activeCount('primary'), 1);

  const seg = await fetch(`${url}/stream/hls/seg?token=${token}&n=seg1.ts`);
  assert.equal(seg.status, 200);
  assert.equal(seg.headers.get('content-type'), 'video/mp2t');
  assert.equal(await seg.text(), 'SEG1');

  for (const n of ['../seg0.ts', 'live.m3u8', 'seg0.ts/..', '..%2f..%2fetc%2fpasswd']) {
    const r = await fetch(`${url}/stream/hls/seg?token=${token}&n=${n}`);
    assert.equal(r.status, 400, n);
  }
  assert.equal((await fetch(`${url}/stream/hls/seg?token=${token}&n=seg99.ts`)).status, 404);
  assert.equal((await fetch(`${url}/stream/hls/seg?token=bad&n=seg0.ts`)).status, 401);
  // A different session's token cannot read this session's segments, and segment requests never start sessions.
  assert.equal((await fetch(`${url}/stream/hls/seg?token=${tok('other')}&n=seg0.ts`)).status, 404);
  assert.equal(hls.activeCount, 1);
  assert.equal(tracker.activeCount('primary'), 1, 'playlist/segment requests do not acquire more leases');

  // Refreshing the playlist reuses the session.
  assert.equal((await fetch(`${url}/stream/hls/live.m3u8?token=${token}`)).status, 200);
  assert.equal(tracker.activeCount('primary'), 1);
});

test('429 provider_busy when another session holds the only slot', async () => {
  const { url } = await setup((args) => new FakeFfmpeg(args));
  assert.equal((await fetch(`${url}/stream/hls/live.m3u8?token=${tok('a')}`)).status, 200);
  const res = await fetch(`${url}/stream/hls/live.m3u8?token=${tok('b')}`);
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error, 'provider_busy');
});

test('/stream/live by the same session tears down its HLS session', async () => {
  const { url, hls } = await setup((args) => new FakeFfmpeg(args));
  assert.equal((await fetch(`${url}/stream/hls/live.m3u8?token=${tok('a')}`)).status, 200);
  assert.equal(hls.activeCount, 1);
  const ac = new AbortController();
  const live = await fetch(`${url}/stream/live?token=${tok('a', '6')}`, { signal: ac.signal });
  assert.equal(live.status, 200);
  assert.equal(hls.activeCount, 0);
  ac.abort();
});

test('ffmpeg that dies before producing a playlist yields 503', async () => {
  class Dying extends FakeFfmpeg {
    constructor(args: string[]) {
      super(args, false);
      setTimeout(() => this.emit('exit', 1), 20);
    }
  }
  const { url, tracker } = await setup((args) => new Dying(args));
  const res = await fetch(`${url}/stream/hls/live.m3u8?token=${tok('a')}`);
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'hls_unavailable' });
  assert.equal(tracker.activeCount('primary'), 0);
});

// --- Real ffmpeg integration (skipped when ffmpeg isn't installed) ----------
const haveFfmpeg = await detectFfmpeg();

test('integration: real ffmpeg remuxes a fake upstream TS into a playlist + segment', { skip: !haveFfmpeg && 'ffmpeg not installed', timeout: 60_000 }, async () => {
  // Generate ~12s of TS (H.264 + AAC) at realtime pace and serve it as the "provider".
  const gen = nodeSpawn(
    'ffmpeg',
    ['-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=duration=12:size=320x240:rate=25',
      '-f', 'lavfi', '-i', 'sine=duration=12', '-c:v', 'libx264', '-g', '25', '-c:a', 'aac', '-f', 'mpegts', 'pipe:1'],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'video/mp2t' });
    gen.stdout.pipe(res);
    res.on('close', () => gen.kill('SIGKILL'));
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  const up = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  const base = await mkdtemp(join(tmpdir(), 'hlsint-'));
  const hls = new HlsSessionManager({ maxSessions: 1, baseDir: base, noTimer: true });
  const tracker = new ConnectionTracker();
  const app = Fastify();
  await app.register(streamProxyPlugin, {
    providers: [{ id: 'primary', maxConnections: 1, server: up, username: 'u', password: 'p' }],
    hmacKey: KEY,
    tracker,
    hls,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  try {
    const token = tok('int');
    const res = await fetch(`${url}/stream/hls/live.m3u8?token=${token}`);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /#EXTM3U/);
    const first = body.split('\n').find((l) => l.startsWith('seg?'));
    assert.ok(first);
    const seg = await fetch(`${url}/stream/hls/${first}`);
    assert.equal(seg.status, 200);
    const bytes = new Uint8Array(await seg.arrayBuffer());
    assert.ok(bytes.length > 188);
    assert.equal(bytes[0], 0x47, 'MPEG-TS sync byte');
  } finally {
    hls.shutdown();
    gen.kill('SIGKILL');
    upstream.closeAllConnections();
    upstream.close();
    await app.close();
    await rm(base, { recursive: true, force: true });
  }
});

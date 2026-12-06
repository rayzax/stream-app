import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConnectionTracker } from './connectionTracker.js';
import {
  HlsSessionManager,
  countSegments,
  ffmpegArgs,
  isValidSegmentName,
  rewritePlaylist,
  type HlsProcess,
} from './hlsSessions.js';

const bases: string[] = [];
after(async () => {
  for (const b of bases) await rm(b, { recursive: true, force: true });
});

test('segment name validation rejects traversal and foreign names', () => {
  for (const ok of ['seg0.ts', 'seg12.ts', 'seg123456789.ts']) assert.equal(isValidSegmentName(ok), true, ok);
  const bad = [
    '../seg0.ts', 'seg0.ts/../../etc/passwd', '..%2fseg0.ts', 'seg0.ts\n', 'seg.ts', 'seg1234567890.ts', 'live.m3u8',
    'a/seg0.ts', '/seg0.ts', 'seg0.TS', 'seg0.ts ', 'seg-1.ts', '', undefined, ['seg0.ts'], 5, null,
  ];
  for (const b of bad) assert.equal(isValidSegmentName(b), false, String(b));
});

test('ffmpeg args never carry a URL, only stdin input and the temp dir', () => {
  const args = ffmpegArgs('/tmp/x');
  assert.ok(args.includes('pipe:0'));
  assert.ok(args.includes('copy'));
  assert.ok(!args.some((a) => /^https?:/.test(a)));
});

const PLAYLIST = [
  '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:7',
  '#EXTINF:4.000000,', 'seg7.ts', '#EXTINF:4.000000,', 'seg8.ts',
  '#EXTINF:4.000000,', 'http://evil.example/x.ts', '#EXTINF:4.000000,', '../etc/passwd', '',
].join('\n');

test('rewritePlaylist rewrites only valid segment lines and url-encodes the token', () => {
  const out = rewritePlaylist(PLAYLIST, 'a.b-c_d');
  const lines = out.split('\n');
  assert.ok(lines.includes('seg?token=a.b-c_d&n=seg7.ts'));
  assert.ok(lines.includes('seg?token=a.b-c_d&n=seg8.ts'));
  assert.ok(lines.includes('#EXT-X-MEDIA-SEQUENCE:7'));
  assert.ok(!out.includes('evil'));
  assert.ok(!out.includes('passwd'));
  assert.equal(countSegments(PLAYLIST), 4);
  assert.match(rewritePlaylist('seg1.ts', 'a+b/c'), /token=a%2Bb%2Fc/);
});

class FakeProc extends EventEmitter implements HlsProcess {
  stdin = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  kill() {
    this.killed = true;
    queueMicrotask(() => this.emit('exit', null));
    return true;
  }
}

function upstreamBody(): { res: Response; ctl: { cancelled: boolean } } {
  const ctl = { cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      c.enqueue(new Uint8Array(10));
      return new Promise((r) => setTimeout(r, 5));
    },
    cancel() {
      ctl.cancelled = true;
    },
  });
  return { res: new Response(body, { status: 200 }), ctl };
}

async function rig(maxSessions = 4) {
  const base = await mkdtemp(join(tmpdir(), 'hlstest-'));
  bases.push(base);
  const procs: FakeProc[] = [];
  let clock = 1_000_000;
  const mgr = new HlsSessionManager({
    maxSessions,
    baseDir: base,
    noTimer: true,
    now: () => clock,
    spawn: () => {
      const p = new FakeProc();
      procs.push(p);
      return p;
    },
  });
  const tracker = new ConnectionTracker();
  const upstreams: Array<{ cancelled: boolean }> = [];
  const start = (sess: string, sid: string, providerId = 'primary', max = 3) =>
    mgr.getOrStart({
      providerId,
      sess,
      sid,
      maxConnections: max,
      tracker,
      openUpstream: async () => {
        const u = upstreamBody();
        upstreams.push(u.ctl);
        return u.res;
      },
    });
  return { mgr, tracker, procs, upstreams, start, advance: (ms: number) => (clock += ms), base };
}

test('same (sess, provider, sid) reuses one session / one lease / one ffmpeg', async () => {
  const r = await rig();
  const a = await r.start('s1', '10');
  const b = await r.start('s1', '10');
  assert.ok(a.ok && b.ok);
  assert.equal(a.session, b.session);
  assert.equal(r.procs.length, 1);
  assert.equal(r.tracker.activeCount('primary'), 1);
  assert.equal(r.mgr.find('primary', 's1', '10'), a.session);
  assert.equal(r.mgr.find('primary', 's1', '11'), undefined);
  assert.equal(r.mgr.find('primary', 'other', '10'), undefined);
  r.mgr.shutdown();
});

test('idle timeout kills ffmpeg, aborts upstream, releases lease, removes dir', async () => {
  const r = await rig();
  const a = await r.start('s1', '10');
  assert.ok(a.ok);
  assert.ok(existsSync(a.session.dir));
  r.advance(30_000);
  r.mgr.touch(a.session);
  r.advance(30_000);
  r.mgr.sweep();
  assert.equal(a.session.stopped, false, 'touched 30s ago, not idle yet');
  r.advance(20_000);
  r.mgr.sweep();
  assert.equal(a.session.stopped, true);
  assert.equal(r.procs[0].killed, true);
  assert.equal(r.tracker.activeCount('primary'), 0);
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(r.upstreams[0].cancelled, true);
  assert.equal(existsSync(a.session.dir), false);
  assert.equal(r.mgr.activeCount, 0);
});

test('a new stream by the same session (HLS or tracker-level /stream/live) tears down the old session', async () => {
  const r = await rig();
  const a = await r.start('s1', '10');
  const b = await r.start('s1', '11');
  assert.ok(a.ok && b.ok);
  assert.equal(a.session.stopped, true);
  assert.equal(r.procs[0].killed, true);
  assert.equal(b.session.stopped, false);
  assert.equal(r.tracker.activeCount('primary'), 1);

  // Plain /stream/live (or series) acquires through the tracker directly.
  const other = r.tracker.acquire('primary', 's1', 'live:99', 3);
  assert.ok(other);
  assert.equal(b.session.stopped, true);
  assert.equal(r.procs[1].killed, true);
  assert.equal(r.mgr.activeCount, 0);
  other.release();
});

test('provider capacity gives busy; global ffmpeg cap gives capacity', async () => {
  const r = await rig(2);
  assert.ok((await r.start('a', '1', 'primary', 1)).ok);
  const busy = await r.start('b', '1', 'primary', 1);
  assert.deepEqual(busy, { ok: false, reason: 'busy' });
  assert.ok((await r.start('c', '1', 'elite', 5)).ok);
  const cap = await r.start('d', '1', 'elite', 5);
  assert.deepEqual(cap, { ok: false, reason: 'capacity' });
  assert.equal(r.procs.length, 2);
  assert.equal(r.tracker.activeCount('elite'), 1, 'rejected request holds no lease');
  r.mgr.shutdown();
});

test('cap is clamped to the hard max of 8', () => {
  assert.equal(new HlsSessionManager({ maxSessions: 100, noTimer: true }).maxSessions, 8);
  assert.equal(new HlsSessionManager({ maxSessions: 0, noTimer: true }).maxSessions, 1);
});

test('ffmpeg exit and spawn failure release the lease', async () => {
  const r = await rig();
  const a = await r.start('s1', '10');
  assert.ok(a.ok);
  r.procs[0].emit('exit', 1);
  assert.equal(a.session.stopped, true);
  assert.equal(a.session.failed, true);
  assert.equal(r.tracker.activeCount('primary'), 0);

  const b = await r.start('s2', '10');
  assert.ok(b.ok);
  r.procs[1].emit('error', new Error('ENOENT'));
  assert.equal(b.session.failed, true);
  assert.equal(r.tracker.activeCount('primary'), 0);
  assert.equal(await r.mgr.waitForPlaylist(b.session), 'gone');
});

test('upstream failure releases the lease and spawns nothing', async () => {
  const r = await rig();
  const res = await r.mgr.getOrStart({
    providerId: 'primary', sess: 's1', sid: '1', maxConnections: 2, tracker: r.tracker,
    openUpstream: async () => new Response('no', { status: 503 }),
  });
  assert.deepEqual(res, { ok: false, reason: 'upstream_error' });
  const res2 = await r.mgr.getOrStart({
    providerId: 'primary', sess: 's1', sid: '1', maxConnections: 2, tracker: r.tracker,
    openUpstream: async () => { throw new Error('boom'); },
  });
  assert.deepEqual(res2, { ok: false, reason: 'upstream_unreachable' });
  assert.equal(r.procs.length, 0);
  assert.equal(r.tracker.activeCount('primary'), 0);
});

test('waitForPlaylist returns once >= 2 segments exist; readFile stays inside the session dir', async () => {
  const r = await rig();
  const a = await r.start('s1', '10');
  assert.ok(a.ok);
  const wait = r.mgr.waitForPlaylist(a.session, 2, 2000, 10);
  await writeFile(join(a.session.dir, 'live.m3u8'), PLAYLIST);
  assert.match(String(await wait), /#EXTM3U/);
  assert.equal(await r.mgr.waitForPlaylist(a.session, 99, 50, 10), 'timeout');
  assert.equal(await r.mgr.readFile(a.session, 'seg1.ts'), null);
  r.mgr.shutdown();
  assert.equal(r.procs[0].killed, true);
});

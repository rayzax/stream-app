// Server-side live HLS for AirPlay. The provider's live channels are
// continuous raw MPEG-TS (see xtreamUpstream.ts); Apple TVs need HLS or MP4
// they can fetch themselves, so we remux (never transcode) the TS into a
// small rolling HLS window with ffmpeg.
//
// SECURITY: the Node process fetches the upstream (credentials stay here) and
// pipes the bytes to ffmpeg's STDIN (`-i pipe:0`). ffmpeg therefore never sees
// a provider URL or credential — not in argv, not in its environment, not in
// its stderr — and its stderr is safe to log.
import { spawn as nodeSpawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, type Writable } from 'node:stream';
import type { Lease, LeaseTracker } from './connectionTracker.js';

export const HLS_PLAYLIST_NAME = 'live.m3u8';
/** ffmpeg's own naming (`-hls_segment_filename seg%d.ts`). Anything else is rejected. */
const SEGMENT_RE = /^seg\d{1,9}\.ts$/;
export const HLS_IDLE_MS = 45_000;
export const HLS_HARD_MAX_SESSIONS = 8;

export function isValidSegmentName(n: unknown): n is string {
  return typeof n === 'string' && SEGMENT_RE.test(n);
}

/** Number of segments listed in a playlist. */
export function countSegments(playlist: string): number {
  return playlist.split('\n').filter((l) => l.startsWith('#EXTINF')).length;
}

/**
 * Rewrites every segment line to a relative `seg?token=…&n=…` URL (works
 * behind any host/path prefix). Only valid segment-name lines are kept;
 * tags/comments pass through unchanged; any other URI line is dropped so the
 * playlist can never point somewhere unexpected.
 */
export function rewritePlaylist(playlist: string, token: string): string {
  const t = encodeURIComponent(token);
  return playlist
    .split('\n')
    .flatMap((raw) => {
      const line = raw.replace(/\r$/, '');
      if (line === '' || line.startsWith('#')) return [line];
      return SEGMENT_RE.test(line) ? [`seg?token=${t}&n=${line}`] : [];
    })
    .join('\n');
}

export function ffmpegArgs(dir: string): string[] {
  return [
    '-hide_banner',
    '-loglevel', 'error',
    '-probesize', '2000000',
    '-analyzeduration', '2000000',
    '-fflags', '+genpts+discardcorrupt',
    '-i', 'pipe:0',
    '-map', '0:v:0',
    '-map', '0:a:0?',
    '-sn', '-dn',
    '-c', 'copy',
    '-f', 'hls',
    '-hls_time', '4',
    '-hls_list_size', '6',
    '-hls_segment_type', 'mpegts',
    '-hls_flags', 'delete_segments+omit_endlist+independent_segments',
    '-hls_segment_filename', join(dir, 'seg%d.ts'),
    join(dir, HLS_PLAYLIST_NAME),
  ];
}

export interface HlsProcess {
  stdin: Writable | null;
  stderr?: Readable | null;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: 'exit', cb: (code: number | null) => void): unknown;
  on(event: 'error', cb: (err: Error) => void): unknown;
}
export type SpawnFn = (args: string[]) => HlsProcess;

const realSpawn: SpawnFn = (args) =>
  // Minimal environment: ffmpeg must not inherit HMAC keys or provider creds.
  nodeSpawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'], env: { PATH: process.env.PATH ?? '' } }) as unknown as HlsProcess;

/** One-time ffmpeg detection (`ffmpeg -version`). */
export function detectFfmpeg(): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const p = nodeSpawn('ffmpeg', ['-version'], { stdio: 'ignore', env: { PATH: process.env.PATH ?? '' } });
      p.once('error', () => resolve(false));
      p.once('exit', (code) => resolve(code === 0));
    } catch {
      resolve(false);
    }
  });
}

export type HlsStartFailure = 'busy' | 'capacity' | 'coordinator_unavailable' | 'upstream_unreachable' | 'upstream_error';
export type HlsStartResult = { ok: true; session: HlsSession } | { ok: false; reason: HlsStartFailure };

export interface HlsStartParams {
  providerId: string;
  sess: string;
  sid: string;
  maxConnections: number;
  tracker: LeaseTracker;
  /** Opens the upstream TS exactly like /stream/live does. Receives the lease's abort signal. */
  openUpstream: (signal: AbortSignal) => Promise<Response>;
}

export interface HlsManagerOptions {
  /** Global ffmpeg cap; clamped to 1..HLS_HARD_MAX_SESSIONS. */
  maxSessions: number;
  idleMs?: number;
  now?: () => number;
  spawn?: SpawnFn;
  baseDir?: string;
  /** Skips the idle sweep timer (tests drive sweep() directly). */
  noTimer?: boolean;
  log?: (msg: string) => void;
  available?: boolean;
}

export class HlsSession {
  lastUsed: number;
  stopped = false;
  failed = false;
  constructor(
    readonly key: string,
    readonly sess: string,
    readonly dir: string,
    now: number,
  ) {
    this.lastUsed = now;
  }
}

export class HlsSessionManager {
  available: boolean;
  readonly maxSessions: number;
  private idleMs: number;
  private now: () => number;
  private spawnFn: SpawnFn;
  private baseDir: string;
  private log: (msg: string) => void;
  private bySess = new Map<string, HlsSession>();
  private pending = new Map<string, Promise<HlsStartResult>>();
  private teardowns = new Map<HlsSession, () => void>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: HlsManagerOptions) {
    this.available = opts.available ?? true;
    this.maxSessions = Math.max(1, Math.min(HLS_HARD_MAX_SESSIONS, opts.maxSessions));
    this.idleMs = opts.idleMs ?? HLS_IDLE_MS;
    this.now = opts.now ?? Date.now;
    this.spawnFn = opts.spawn ?? realSpawn;
    this.baseDir = opts.baseDir ?? tmpdir();
    this.log = opts.log ?? (() => {});
    if (!opts.noTimer) {
      this.timer = setInterval(() => this.sweep(), 5_000);
      this.timer.unref();
    }
  }

  get activeCount(): number {
    return this.bySess.size;
  }

  private keyOf(p: { providerId: string; sess: string; sid: string }): string {
    return `${p.sess}\u0000${p.providerId}\u0000${p.sid}`;
  }

  /** Existing live session for this token's identity (never starts one). */
  find(providerId: string, sess: string, sid: string): HlsSession | undefined {
    const s = this.bySess.get(sess);
    return s && !s.stopped && s.key === this.keyOf({ providerId, sess, sid }) ? s : undefined;
  }

  touch(s: HlsSession): void {
    s.lastUsed = this.now();
  }

  /** Reuses the session for (sess, provider, sid) or starts one holding ONE tracker lease. */
  async getOrStart(p: HlsStartParams): Promise<HlsStartResult> {
    const key = this.keyOf(p);
    const existing = this.find(p.providerId, p.sess, p.sid);
    if (existing) {
      this.touch(existing);
      return { ok: true, session: existing };
    }
    const inflight = this.pending.get(key);
    if (inflight) return inflight;
    const promise = this.start(p, key).finally(() => this.pending.delete(key));
    this.pending.set(key, promise);
    return promise;
  }

  private async start(p: HlsStartParams, key: string): Promise<HlsStartResult> {
    // A different stream by the same session replaces the old HLS session.
    const prev = this.bySess.get(p.sess);
    if (prev && prev.key !== key) this.stopSession(prev);
    // Runs synchronously before this request is registered in `pending`, so pending counts only OTHER starts.
    if (this.bySess.size + this.pending.size >= this.maxSessions) return { ok: false, reason: 'capacity' };

    let lease: Lease | null;
    try {
      lease = await p.tracker.acquire(p.providerId, p.sess, `hls:${p.sid}`, p.maxConnections);
    } catch {
      return { ok: false, reason: 'coordinator_unavailable' };
    }
    if (!lease) return { ok: false, reason: 'busy' };

    let res: Response;
    try {
      res = await p.openUpstream(lease.signal);
    } catch {
      lease.release();
      return { ok: false, reason: 'upstream_unreachable' };
    }
    if (!res.ok || !res.body) {
      lease.release();
      void res.body?.cancel().catch(() => {});
      return { ok: false, reason: 'upstream_error' };
    }
    if (lease.signal.aborted) {
      // Superseded by another stream while connecting.
      void res.body.cancel().catch(() => {});
      return { ok: false, reason: 'busy' };
    }

    let dir: string;
    try {
      await mkdir(this.baseDir, { recursive: true });
      dir = await mkdtemp(join(this.baseDir, 'syvstrm-hls-'));
    } catch {
      lease.release();
      void res.body.cancel().catch(() => {});
      return { ok: false, reason: 'upstream_error' };
    }

    const session = new HlsSession(key, p.sess, dir, this.now());
    this.bySess.set(p.sess, session);
    this.attach(session, lease, res, dir);
    return { ok: true, session };
  }

  private attach(session: HlsSession, lease: Lease, res: Response, dir: string): void {
    let child: HlsProcess | null = null;
    let upstream: Readable | null = null;
    let stderrTail = '';

    const teardown = () => {
      try { upstream?.destroy(); } catch { /* ignore */ }
      try { child?.stdin?.destroy(); } catch { /* ignore */ }
      try { child?.kill('SIGKILL'); } catch { /* ignore */ }
      lease.release(); // also aborts the upstream fetch
      void rm(dir, { recursive: true, force: true }).catch(() => {});
    };
    this.teardowns.set(session, teardown);
    // Another stream by this app session aborts our lease (ConnectionTracker rule).
    lease.signal.addEventListener('abort', () => this.stopSession(session), { once: true });

    try {
      child = this.spawnFn(ffmpegArgs(dir));
    } catch {
      session.failed = true;
      this.stopSession(session);
      return;
    }
    child.on('error', () => {
      session.failed = true;
      this.stopSession(session);
    });
    child.on('exit', (code) => {
      if (!session.stopped) {
        session.failed = true;
        // stderr comes from ffmpeg reading stdin only: it never contains upstream URLs/creds.
        if (code) this.log(`hls: ffmpeg exited with code ${code}: ${stderrTail.trim().slice(-300)}`);
        this.stopSession(session);
      }
    });
    child.stderr?.on('data', (b: Buffer) => {
      stderrTail = (stderrTail + b.toString()).slice(-500);
    });
    const stdin = child.stdin;
    if (!stdin) {
      session.failed = true;
      this.stopSession(session);
      return;
    }
    stdin.on('error', () => {});
    upstream = Readable.fromWeb(res.body as never);
    upstream.on('error', () => this.stopSession(session));
    // Upstream ended (provider dropped us): the live session is over.
    upstream.on('end', () => this.stopSession(session));
    upstream.pipe(stdin);
  }

  private stopSession(s: HlsSession): void {
    if (s.stopped) return;
    s.stopped = true;
    if (this.bySess.get(s.sess) === s) this.bySess.delete(s.sess);
    const td = this.teardowns.get(s);
    this.teardowns.delete(s);
    td?.();
  }

  /** Stops sessions idle for longer than idleMs. */
  sweep(): void {
    const cutoff = this.now() - this.idleMs;
    for (const s of [...this.bySess.values()]) if (s.lastUsed < cutoff) this.stopSession(s);
  }

  async readFile(s: HlsSession, name: string): Promise<Buffer | null> {
    try {
      return await readFile(join(s.dir, name));
    } catch {
      return null;
    }
  }

  /** Waits for a playlist with >= minSegments. Resolves 'gone' if the session dies first. */
  async waitForPlaylist(s: HlsSession, minSegments = 2, timeoutMs = 15_000, pollMs = 250): Promise<string | 'timeout' | 'gone'> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (s.stopped) return 'gone';
      const buf = await this.readFile(s, HLS_PLAYLIST_NAME);
      const text = buf?.toString('utf8');
      if (text && countSegments(text) >= minSegments) return text;
      if (Date.now() >= deadline) return 'timeout';
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  /** Kills every ffmpeg and removes every temp dir. Safe to call repeatedly. */
  shutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const s of [...this.bySess.values()]) this.stopSession(s);
  }

  /** Synchronous last-resort cleanup for process 'exit' handlers. */
  killAllSync(): void {
    for (const s of [...this.bySess.values()]) {
      const dir = s.dir;
      this.stopSession(s);
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

/** Builds a manager sized from the providers, with ffmpeg availability detected once. */
export async function createHlsManager(
  providers: Array<{ maxConnections: number }>,
  log?: (msg: string) => void,
): Promise<HlsSessionManager> {
  const available = await detectFfmpeg();
  const total = providers.reduce((n, p) => n + p.maxConnections, 0);
  const mgr = new HlsSessionManager({ maxSessions: total, available, log });
  // No zombies: kill children on any exit path.
  process.once('exit', () => mgr.killAllSync());
  process.once('SIGTERM', () => process.exit(0));
  process.once('SIGINT', () => process.exit(0));
  return mgr;
}

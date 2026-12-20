// Homelab-node side of the shared connection limit. Instead of counting on its
// own, the node asks the API (the single ConnectionTracker authority, see
// connectionTracker.ts) for every slot, heartbeats the leases it holds, and
// tears down any lease the API revokes (e.g. the same app session started a
// stream on Cloud Run or on another node).
//
// Failure policy:
//   - acquire while the API is unreachable → throws, the stream is refused.
//     The API also issues every stream token, so if it is down nobody can
//     start a stream anyway; refusing keeps the provider limit honest.
//   - heartbeat failures → streams keep playing. They were admitted, and the
//     API re-adopts them from the next successful heartbeat.

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Lease, LeaseTracker, RemoteLeaseReport } from './connectionTracker.js';

/** Thrown by RemoteLeaseTracker.acquire when the API can't be reached or answers unexpectedly. */
export class CoordinatorUnavailableError extends Error {
  constructor() {
    super('lease coordinator unavailable');
    this.name = 'CoordinatorUnavailableError';
  }
}

/**
 * The bearer token homelab nodes present on /api/lease/*. Derived from the
 * stream-token HMAC key both sides already share, under its own label, so no
 * extra secret has to be distributed and a stream token can never double as it.
 */
export function deriveLeaseAuthToken(hmacKey: string): string {
  return createHmac('sha256', hmacKey).update('syvstrm/lease-coordinator/v1').digest('base64url');
}

/** Constant-time check of an `Authorization: Bearer …` header against the derived token. */
export function checkLeaseAuth(header: string | undefined, hmacKey: string): boolean {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const got = Buffer.from(header.slice('Bearer '.length));
  const want = Buffer.from(deriveLeaseAuthToken(hmacKey));
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Node ids appear in API logs and lease state: keep them short and boring. */
export const NODE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

export interface RemoteLeaseTrackerOptions {
  /** The API's base URL, e.g. https://stream.slottedgolf.us */
  coordinatorUrl: string;
  hmacKey: string;
  /** This node's id, e.g. "lab2". */
  nodeId: string;
  /** Must stay well under the API's remote lease TTL (20s). */
  heartbeatMs?: number;
  timeoutMs?: number;
  fetch?: typeof fetch;
  log?: (msg: string) => void;
}

interface Held extends RemoteLeaseReport {
  controller: AbortController;
}

export class RemoteLeaseTracker implements LeaseTracker {
  private held = new Map<string, Held>();
  private timer: NodeJS.Timeout | null = null;
  private heartbeatInFlight = false;
  private readonly base: string;
  private readonly auth: string;
  private readonly heartbeatMs: number;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly log: (msg: string) => void;
  /** False after a failed call to the API until the next successful one; drives /healthz. */
  coordinatorReachable = true;

  constructor(private readonly opts: RemoteLeaseTrackerOptions) {
    if (!NODE_ID_PATTERN.test(opts.nodeId)) throw new Error('NODE_ID must match ' + NODE_ID_PATTERN.source);
    this.base = opts.coordinatorUrl.replace(/\/+$/, '');
    this.auth = `Bearer ${deriveLeaseAuthToken(opts.hmacKey)}`;
    this.heartbeatMs = opts.heartbeatMs ?? 5_000;
    this.timeoutMs = opts.timeoutMs ?? 3_000;
    this.fetchFn = opts.fetch ?? fetch;
    this.log = opts.log ?? (() => {});
  }

  get activeLeaseCount(): number {
    return this.held.size;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.heartbeat(), this.heartbeatMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async post(path: string, body: unknown): Promise<Response> {
    return this.fetchFn(`${this.base}${path}`, {
      method: 'POST',
      headers: { authorization: this.auth, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }

  async acquire(providerId: string, sessionId: string, key: string): Promise<Lease | null> {
    const report: RemoteLeaseReport = { leaseId: randomUUID(), providerId, sessionId, key };
    let res: Response;
    try {
      res = await this.post('/api/lease/acquire', { node: this.opts.nodeId, ...report });
    } catch {
      this.coordinatorReachable = false;
      throw new CoordinatorUnavailableError();
    }
    void res.body?.cancel().catch(() => {});
    if (res.status === 429) {
      this.coordinatorReachable = true;
      return null;
    }
    if (!res.ok) {
      this.coordinatorReachable = false;
      this.log(`lease acquire: coordinator answered ${res.status}`);
      throw new CoordinatorUnavailableError();
    }
    this.coordinatorReachable = true;

    // Same rule as the local tracker: a session's new stream replaces its old one.
    for (const h of this.held.values()) {
      if (h.sessionId === sessionId) this.drop(h.leaseId, false);
    }
    const controller = new AbortController();
    this.held.set(report.leaseId, { ...report, controller });
    let released = false;
    return {
      signal: controller.signal,
      release: () => {
        if (released) return;
        released = true;
        this.drop(report.leaseId, true);
        controller.abort();
      },
    };
  }

  /** Forgets a lease and aborts its upstream; optionally tells the API (best effort). */
  private drop(leaseId: string, notify: boolean): void {
    const h = this.held.get(leaseId);
    if (h) {
      this.held.delete(leaseId);
      h.controller.abort();
    }
    if (notify) {
      this.post('/api/lease/release', { node: this.opts.nodeId, leaseId })
        .then((res) => void res.body?.cancel().catch(() => {}))
        // A lost release only overcounts until the API's remote TTL expires it.
        .catch(() => {});
    }
  }

  /** Reports held leases, aborts the ones the API revoked. Exposed for tests; normally driven by start(). */
  async heartbeat(): Promise<void> {
    // With nothing held there's nothing to confirm, but while the API is
    // marked unreachable an empty heartbeat doubles as a probe so /healthz
    // recovers (otherwise the API would route around this node forever).
    if (this.heartbeatInFlight || (this.held.size === 0 && this.coordinatorReachable)) return;
    this.heartbeatInFlight = true;
    try {
      const leases = [...this.held.values()].map(({ leaseId, providerId, sessionId, key }) => ({ leaseId, providerId, sessionId, key }));
      const res = await this.post('/api/lease/heartbeat', { node: this.opts.nodeId, leases });
      if (!res.ok) {
        void res.body?.cancel().catch(() => {});
        this.coordinatorReachable = false;
        this.log(`lease heartbeat: coordinator answered ${res.status}`);
        return;
      }
      this.coordinatorReachable = true;
      const body = (await res.json()) as { revoked?: unknown };
      if (Array.isArray(body.revoked)) {
        for (const id of body.revoked) if (typeof id === 'string') this.drop(id, false);
      }
    } catch {
      this.coordinatorReachable = false;
    } finally {
      this.heartbeatInFlight = false;
    }
  }
}

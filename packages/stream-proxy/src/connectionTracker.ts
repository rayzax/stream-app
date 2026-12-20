// Account-wide (per provider) active-connection accounting. Each app session
// holds at most ONE connection; any new request replaces (and aborts) its
// previous one.
//
// The ConnectionTracker is the single authority for the whole deployment. It
// lives in the API process (Cloud Run, max instances = 1) and counts two kinds
// of lease:
//   - local leases: streams served by the in-process proxy on Cloud Run;
//   - remote leases: streams served by homelab proxy nodes, which ask the API
//     over /api/lease/* (see remoteLeaseTracker.ts and the API's lease routes)
//     and keep them alive with heartbeats.
// So the provider's real limit holds no matter which node serves a stream.

import { randomUUID } from 'node:crypto';

export interface Lease {
  readonly signal: AbortSignal;
  /** Idempotent. Safe to call from any close/error path. */
  release(): void;
}

/** What the proxy routes need: the local tracker answers synchronously, a remote one asynchronously. */
export interface LeaseTracker {
  /**
   * Claims a slot, or returns null when the provider is at capacity.
   * May throw (remote trackers: coordinator unreachable); callers then refuse the stream.
   */
  acquire(providerId: string, sessionId: string, key: string, max: number): Lease | null | Promise<Lease | null>;
}

/** A lease as a homelab node reports it in a heartbeat. */
export interface RemoteLeaseReport {
  leaseId: string;
  providerId: string;
  sessionId: string;
  key: string;
}

interface Entry {
  leaseId: string;
  providerId: string;
  key: string;
  startedAt: number;
  /** null for a local lease; the homelab node id for a remote one. */
  node: string | null;
  /** Local leases only: aborting it tears down the upstream connection. */
  controller: AbortController | null;
  /** Remote leases only: last acquire or heartbeat that confirmed it. */
  lastSeen: number;
}

export interface ConnectionTrackerOptions {
  /** A remote lease with no heartbeat for this long is presumed dead (node crashed or lost its network). */
  remoteTtlMs?: number;
  /** How long a superseded or released remote lease id is remembered, so a late heartbeat can't bring it back. */
  tombstoneTtlMs?: number;
}

// Backstop against leaked leases: longer than any stream token lifetime.
const DEFAULT_MAX_AGE_MS = 7 * 60 * 60 * 1000;
const DEFAULT_REMOTE_TTL_MS = 20_000;
const DEFAULT_TOMBSTONE_TTL_MS = 10 * 60 * 1000;

export class ConnectionTracker implements LeaseTracker {
  private bySession = new Map<string, Entry>();
  /** Remote lease ids that must be torn down if a node still reports them → expiry time. */
  private tombstones = new Map<string, number>();
  private remoteTtlMs: number;
  private tombstoneTtlMs: number;

  constructor(
    private maxAgeMs = DEFAULT_MAX_AGE_MS,
    private now: () => number = Date.now,
    opts: ConnectionTrackerOptions = {},
  ) {
    this.remoteTtlMs = opts.remoteTtlMs ?? DEFAULT_REMOTE_TTL_MS;
    this.tombstoneTtlMs = opts.tombstoneTtlMs ?? DEFAULT_TOMBSTONE_TTL_MS;
  }

  private sweep(): void {
    const now = this.now();
    const cutoff = now - this.maxAgeMs;
    const remoteCutoff = now - this.remoteTtlMs;
    for (const [sess, e] of this.bySession) {
      if (e.startedAt < cutoff || (e.node !== null && e.lastSeen < remoteCutoff)) {
        this.bySession.delete(sess);
        this.supersede(e);
      }
    }
    for (const [id, exp] of this.tombstones) if (exp <= now) this.tombstones.delete(id);
  }

  /** Tears down an entry that lost its slot: abort locally, or tell its node on the next heartbeat. */
  private supersede(e: Entry): void {
    if (e.controller) e.controller.abort();
    else this.tombstones.set(e.leaseId, this.now() + this.tombstoneTtlMs);
  }

  activeCount(providerId: string): number {
    this.sweep();
    let n = 0;
    for (const e of this.bySession.values()) if (e.providerId === providerId) n++;
    return n;
  }

  /** Connections on the provider NOT belonging to this session (its own would be replaced). */
  private othersCount(providerId: string, sessionId: string): number {
    let n = 0;
    for (const [sess, e] of this.bySession) if (sess !== sessionId && e.providerId === providerId) n++;
    return n;
  }

  /** True if a new connection for this session on this provider fits within max. */
  canAdmit(providerId: string, sessionId: string, max: number): boolean {
    this.sweep();
    return this.othersCount(providerId, sessionId) < max;
  }

  /** Claims a slot for a stream served by this process, or returns null if the provider is at capacity. */
  acquire(providerId: string, sessionId: string, key: string, max: number): Lease | null {
    if (!this.canAdmit(providerId, sessionId, max)) return null;
    // Any new request from this session supersedes its previous upstream
    // connection — including a re-request of the SAME stream (seek/range
    // request, second tab), and including one held on a homelab node. The
    // provider counts every open connection, so leaving the old one open
    // while untracked would exceed the cap.
    const existing = this.bySession.get(sessionId);
    if (existing) this.supersede(existing);
    const controller = new AbortController();
    const now = this.now();
    const entry: Entry = { leaseId: randomUUID(), providerId, key, controller, startedAt: now, node: null, lastSeen: now };
    this.bySession.set(sessionId, entry);
    let released = false;
    return {
      signal: controller.signal,
      release: () => {
        if (released) return;
        released = true;
        if (this.bySession.get(sessionId) === entry) this.bySession.delete(sessionId);
        // Also tear down the upstream: if the client disconnected while the
        // upstream fetch was still pending, the slot must not be freed while
        // that connection stays open.
        controller.abort();
      },
    };
  }

  // --- Remote (homelab node) leases -----------------------------------------

  /**
   * A homelab node asks for a slot. Idempotent per leaseId (a retried request
   * succeeds again). Returns false when the provider is at capacity or the
   * lease was already torn down.
   */
  acquireRemote(node: string, lease: RemoteLeaseReport, max: number): boolean {
    this.sweep();
    if (this.tombstones.has(lease.leaseId)) return false;
    const existing = this.bySession.get(lease.sessionId);
    if (existing && existing.leaseId === lease.leaseId) {
      if (existing.node !== node) return false;
      existing.lastSeen = this.now();
      return true;
    }
    if (this.othersCount(lease.providerId, lease.sessionId) >= max) return false;
    if (existing) this.supersede(existing);
    this.bySession.set(lease.sessionId, this.remoteEntry(node, lease));
    return true;
  }

  /** A homelab node closed a stream. */
  releaseRemote(node: string, leaseId: string): void {
    for (const [sess, e] of this.bySession) {
      if (e.leaseId === leaseId && e.node === node) {
        this.bySession.delete(sess);
        break;
      }
    }
    // A heartbeat sent just before the release can still arrive after it.
    this.tombstones.set(leaseId, this.now() + this.tombstoneTtlMs);
  }

  /**
   * A homelab node reports every lease it still holds. Confirms them and
   * returns the ids it must tear down (superseded by a newer stream of the
   * same session, or released). A lease this process has never seen — the
   * API restarted while the node kept streaming — is re-adopted even over
   * capacity: the connection exists, so it must be counted.
   */
  heartbeat(node: string, leases: RemoteLeaseReport[]): string[] {
    this.sweep();
    const revoked: string[] = [];
    for (const l of leases) {
      if (this.tombstones.has(l.leaseId)) {
        revoked.push(l.leaseId);
        continue;
      }
      const existing = this.bySession.get(l.sessionId);
      if (existing && existing.leaseId === l.leaseId && existing.node === node) {
        existing.lastSeen = this.now();
      } else if (existing) {
        // The session has moved on to another stream, which keeps the slot.
        revoked.push(l.leaseId);
        this.tombstones.set(l.leaseId, this.now() + this.tombstoneTtlMs);
      } else {
        this.bySession.set(l.sessionId, this.remoteEntry(node, l));
      }
    }
    return revoked;
  }

  private remoteEntry(node: string, l: RemoteLeaseReport): Entry {
    const now = this.now();
    return { leaseId: l.leaseId, providerId: l.providerId, key: l.key, startedAt: now, node, controller: null, lastSeen: now };
  }
}

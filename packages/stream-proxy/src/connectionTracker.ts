// Account-wide (per provider) active-connection accounting. In-memory and
// per-process: reliable only while a single process serves all traffic
// (Cloud Run max instances = 1). Each app session holds at most ONE
// connection; starting another stream replaces (and aborts) its previous one.

export interface Lease {
  readonly signal: AbortSignal;
  /** Idempotent. Safe to call from any close/error path. */
  release(): void;
}

interface Entry {
  providerId: string;
  key: string;
  controller: AbortController;
  startedAt: number;
}

// Backstop against leaked leases: longer than any stream token lifetime.
const DEFAULT_MAX_AGE_MS = 7 * 60 * 60 * 1000;

export class ConnectionTracker {
  private bySession = new Map<string, Entry>();

  constructor(
    private maxAgeMs = DEFAULT_MAX_AGE_MS,
    private now: () => number = Date.now,
  ) {}

  private sweep(): void {
    const cutoff = this.now() - this.maxAgeMs;
    for (const [sess, e] of this.bySession) {
      if (e.startedAt < cutoff) {
        this.bySession.delete(sess);
        e.controller.abort();
      }
    }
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

  /** Claims a slot, or returns null if the provider is at capacity. */
  acquire(providerId: string, sessionId: string, key: string, max: number): Lease | null {
    if (!this.canAdmit(providerId, sessionId, max)) return null;
    const existing = this.bySession.get(sessionId);
    // Same stream re-requested (e.g. range requests) is not aborted; a
    // different stream replaces the old one.
    if (existing && (existing.key !== key || existing.providerId !== providerId)) existing.controller.abort();
    const controller = new AbortController();
    const entry: Entry = { providerId, key, controller, startedAt: this.now() };
    this.bySession.set(sessionId, entry);
    let released = false;
    return {
      signal: controller.signal,
      release: () => {
        if (released) return;
        released = true;
        if (this.bySession.get(sessionId) === entry) this.bySession.delete(sessionId);
      },
    };
  }
}

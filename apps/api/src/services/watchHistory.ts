import { Firestore } from '@google-cloud/firestore';
import { LEGACY_PROVIDER_ID } from '@stream/proxy';

export interface WatchHistoryEntry {
  /** Identity/dedup key: the series_id for a show. */
  streamId: number;
  type: 'series';
  name: string;
  logo: string;
  /** The specific episode's id to actually request a stream-token for, so "Continue Watching" resumes straight into playback. */
  playStreamId: number;
  ext: string;
  watchedAt: string;
  providerId: string;
}

interface WatchHistoryDoc {
  streamId: number;
  type: 'series';
  name: string;
  logo: string;
  playStreamId: number;
  ext: string;
  watchedAt: string;
  providerId?: string;
}

const COLLECTION = 'watch-history';

export class WatchHistoryStore {
  private db = new Firestore();

  /**
   * One doc per (user, provider, type, title) — repeat views just bump
   * watchedAt. Doc ids for 'primary' keep the legacy `type:id` format so
   * existing records are updated in place; other providers are prefixed.
   */
  async record(userId: string, entry: Omit<WatchHistoryEntry, 'watchedAt'>): Promise<void> {
    const { providerId, ...rest } = entry;
    const doc: WatchHistoryDoc = { ...rest, providerId, watchedAt: new Date().toISOString() };
    const key = `${entry.type}:${entry.streamId}`;
    await this.db
      .collection(COLLECTION)
      .doc(userId)
      .collection('items')
      .doc(providerId === LEGACY_PROVIDER_ID ? key : `${providerId}:${key}`)
      .set(doc);
  }

  async list(userId: string, providerId: string, limit = 20): Promise<WatchHistoryEntry[]> {
    // Filtered in memory (legacy docs lack providerId, so an equality query
    // can't match them, and avoids needing a composite index). The per-user
    // collection is small.
    const snap = await this.db
      .collection(COLLECTION)
      .doc(userId)
      .collection('items')
      .orderBy('watchedAt', 'desc')
      .limit(200)
      .get();
    return snap.docs
      .map((d) => {
        const data = d.data() as WatchHistoryDoc;
        return { ...data, providerId: data.providerId ?? LEGACY_PROVIDER_ID } as WatchHistoryEntry;
      })
      .filter((e) => e.providerId === providerId)
      .slice(0, limit);
  }
}

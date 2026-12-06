import { resolveProviderId } from '@stream/proxy';
import type { AppConfig, ProviderSettings } from '../config.js';
import { XtreamClient } from './xtreamClient.js';
import { applyOverrides, getProviderProfile } from './providerProfiles.js';
import { CatalogCache } from './catalogCache.js';
import { fetchLiveGamesByLeague } from './espnScoreboard.js';
import type { GameMappingStore } from './gameMappings.js';

export interface ProviderEntry {
  /** Holds credentials — never serialize or log. */
  settings: ProviderSettings;
  cache: CatalogCache;
}

/** One XtreamClient + CatalogCache per configured provider. */
export class ProviderRegistry {
  private entries = new Map<string, ProviderEntry>();
  private refreshing = false;

  constructor(
    private config: AppConfig,
    private mappings: GameMappingStore,
  ) {
    for (const settings of config.providers) {
      const client = new XtreamClient({
        server: settings.server,
        username: settings.username,
        password: settings.password,
        userAgent: config.userAgent,
      });
      const cache = new CatalogCache(
        {
          providerId: settings.id,
          cacheBucket: config.cacheBucket,
          profile: applyOverrides(
            getProviderProfile(settings.id, {
              liveIncludePatterns: config.usFilterPatterns,
              seriesExcludePatterns: config.seriesExcludePatterns,
            }),
            settings,
          ),
        },
        client,
      );
      this.entries.set(settings.id, { settings, cache });
    }
  }

  get defaultProviderId(): string {
    return this.config.defaultProviderId;
  }

  ids(): string[] {
    return [...this.entries.keys()];
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  get(id: string): ProviderEntry | undefined {
    return this.entries.get(id);
  }

  /** Effective provider for a user's stored choice (falls back to the default). */
  resolveId(requested: string | undefined | null): string {
    return resolveProviderId(requested, this.entries.keys(), this.config.defaultProviderId);
  }

  /** Cache for an already-resolved effective provider id. */
  cacheFor(effectiveId: string): CatalogCache {
    return (this.entries.get(effectiveId) ?? this.entries.get(this.config.defaultProviderId)!).cache;
  }

  /**
   * Full catalog refresh, strictly sequential: each provider's catalog is
   * large, and refreshing them concurrently would double peak memory.
   * Overlapping runs are skipped.
   */
  async refreshAllFull(onError: (err: unknown) => void): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      for (const [, entry] of this.entries) {
        try {
          await entry.cache.refreshFull();
        } catch (err) {
          onError(err);
        }
      }
    } finally {
      this.refreshing = false;
    }
  }

  /** First-boot: live refresh, falling back to the GCS snapshot, one provider at a time. */
  async bootstrap(onError: (err: unknown) => void): Promise<void> {
    this.refreshing = true;
    try {
      for (const [, entry] of this.entries) {
        try {
          await entry.cache.refreshFull();
          if (!entry.cache.lastRefreshedAt) await entry.cache.loadFromGcs();
        } catch (err) {
          onError(err);
        }
      }
    } finally {
      this.refreshing = false;
    }
    await this.refreshSportsOnly();
  }

  /** ESPN is fetched once and shared; game mappings are loaded once and split per provider. */
  async refreshSportsOnly(): Promise<void> {
    const [liveGames, allMappings] = await Promise.all([
      fetchLiveGamesByLeague(),
      this.mappings.listAll().catch(() => null), // null = keep last-known mappings on a transient Firestore error
    ]);
    for (const [id, entry] of this.entries) {
      entry.cache.setSportsData(liveGames, allMappings ? allMappings.filter((m) => m.providerId === id) : undefined);
    }
  }
}

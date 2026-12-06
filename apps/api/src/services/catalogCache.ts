import { Storage } from '@google-cloud/storage';
import { XtreamClient, type XtreamCategory, type XtreamLiveStream, type XtreamSeries } from './xtreamClient.js';
import { parseXmltv, buildEpgIndex, nowNextFromIndex, type EpgProgramme } from './epg.js';
import { SPORTS_LEAGUES, type LiveGame } from './espnScoreboard.js';
import type { GameMapping } from './gameMappings.js';
import { GUIDE_CHANNELS } from './guideChannels.js';
import { stripChannelPrefix, type ProviderProfile } from './providerProfiles.js';

function groupBy<T>(items: T[], keyFn: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = keyFn(item);
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  return map;
}

export interface ChannelView {
  streamId: number;
  num: number;
  name: string;
  logo: string;
  categoryName: string;
  now?: { title: string; start: string; stop: string };
  next?: { title: string; start: string; stop: string };
}

export interface SeriesView {
  seriesId: number;
  name: string;
  logo: string;
  categoryName: string;
  rating: string;
  plot?: string;
  genre?: string;
  added: number;
}

export interface SportsEntry {
  streamId: number;
  name: string;
  league: string;
  homeTeam?: string;
  awayTeam?: string;
  homeScore?: string;
  awayScore?: string;
  clock?: string;
  /** Set when this entry was pinned/overridden by an admin game mapping. */
  mappingId?: string;
}

interface CachedSnapshot {
  savedAt: string;
  liveCategories: XtreamCategory[];
  liveStreams: XtreamLiveStream[];
  seriesCategories: XtreamCategory[];
  seriesList: XtreamSeries[];
  /** null = XMLTV fetch failed this round: keep the existing EPG index untouched. */
  xmltv: string | null;
}

const LEGACY_CACHE_OBJECT = 'catalog-cache.json';
const cacheObjectFor = (providerId: string) => `catalog-cache-${providerId}.json`;

export interface CatalogCacheOptions {
  providerId: string;
  cacheBucket: string;
  profile: ProviderProfile;
}

/** A live stream considered for sports detection, with league resolved ahead of time. */
interface SportsCandidate {
  stream: XtreamLiveStream;
  league: string;
  rank: number;
  /** Provider prefix stripped. */
  name: string;
}

/** Removes the generic "US:" / "US -" decoration and trailing symbols (e.g. "◉") so guide slots match across providers. */
export function normalizeGuideName(name: string, profile: ProviderProfile): string {
  return stripChannelPrefix(name, profile)
    .replace(/^US\s*[:\-|]\s*/i, '')
    .replace(/[^A-Za-z0-9)]+$/, '')
    .trim();
}

/**
 * Name shown to users: the provider's region prefix (e.g. "US - ") and
 * trailing status glyphs (e.g. "◉") removed. Unlike normalizeGuideName it
 * keeps meaningful trailing characters like "+" (ESPN+, AMC+). Providers
 * with no channelNamePrefix in their profile are unchanged.
 */
export function displayChannelName(name: string, profile: ProviderProfile): string {
  const cleaned = stripChannelPrefix(name, profile).replace(/[\s\u25C9\u25CF\u25CB\u2022\u2605\u2606]+$/u, '').trim();
  return cleaned || name;
}

export function leagueFromToken(name: string): string | undefined {
  return leadingLeagueToken(name);
}

const LEAGUE_TOKEN_TO_LABEL: Record<string, string> = {
  NFL: 'Live NFL',
  CFB: 'Live CFB',
  NCAAF: 'Live CFB',
  NBA: 'Live NBA',
  CBB: 'Live CBB',
  NCAAB: 'Live CBB',
  MLB: 'Live MLB',
  NHL: 'Live NHL',
  SOCCER: 'Live Soccer',
  EPL: 'Live Soccer',
  UFC: 'Live UFC/Boxing',
  BOXING: 'Live UFC/Boxing',
  MMA: 'Live UFC/Boxing',
};

function matchesUsFilter(name: string, patterns: RegExp[]): boolean {
  return patterns.some((re) => re.test(name));
}

function normalizeForMatch(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Real provider channel names vary a lot in how they decorate the matchup
 * ("NFL  | 13 - SNF 8:20pm Steelers at Bengals", "Boxing 3 | Canelo vs
 * Mbilli  UK 2:00pm") — trying to parse out clean team names from that
 * with a single regex is brittle (and originally missed "at" as a
 * separator entirely, which is why NFL games never matched while NHL's
 * "@" happened to work). Instead: just detect the league from the leading
 * word, then confirm + attach clean data by checking whether BOTH of an
 * ESPN live game's team nicknames appear in the channel name — this also
 * naturally filters out the pre-game/post-game channels for the same PPV
 * lineup, since there's no "in-progress" ESPN game for those to match.
 */
function leadingLeagueToken(name: string): string | undefined {
  const m = /^([A-Za-z]{2,10})\b/.exec(name.trim());
  return m ? LEAGUE_TOKEN_TO_LABEL[m[1].toUpperCase()] : undefined;
}

function teamNicknameCandidates(fullTeamName: string): string[] {
  const words = fullTeamName.trim().split(/\s+/);
  const candidates: string[] = [words[words.length - 1]];
  if (words.length >= 2) candidates.push(words.slice(-2).join(' '));
  return candidates;
}

function channelMatchesLiveGame(channelName: string, game: LiveGame): boolean {
  const normChannel = normalizeForMatch(channelName);
  const matchesEither = (fullName: string) =>
    teamNicknameCandidates(fullName).some((c) => normChannel.includes(normalizeForMatch(c)));
  return matchesEither(game.homeTeam) && matchesEither(game.awayTeam);
}

export class CatalogCache {
  private liveCategories: XtreamCategory[] = [];
  private liveStreams: XtreamLiveStream[] = [];
  private seriesCategories: XtreamCategory[] = [];
  private seriesList: XtreamSeries[] = [];
  // Pre-grouped/indexed derived structures — built ONCE per refresh instead
  // of being recomputed by scanning the full arrays on every request. With
  // a catalog this size (12k+ channels), the per-request versions of these
  // were blocking Node's single event loop for seconds at a time, stalling
  // unrelated requests (login included) while they ran.
  private liveCategoriesById = new Map<string, XtreamCategory>();
  private seriesCategoriesById = new Map<string, XtreamCategory>();
  private liveStreamsByCategory = new Map<string, XtreamLiveStream[]>();
  private seriesByCategory = new Map<string, XtreamSeries[]>();
  private epgIndex = new Map<string, EpgProgramme[]>();
  // Only the already-filtered catalog is retained (it doubles as the
  // last-known-good per-piece fallback) — raw provider responses are
  // transient, to keep two full catalogs inside the container's memory.
  private guideNames: string[] = [];
  private sportsCandidates: SportsCandidate[] = [];
  private liveGamesByLeague: Record<string, LiveGame[]> = {};
  private gameMappings: GameMapping[] = [];
  private lastFullRefresh: Date | null = null;
  private storage?: Storage;

  constructor(
    private opts: CatalogCacheOptions,
    private xtream: XtreamClient,
  ) {
    if (opts.cacheBucket) {
      this.storage = new Storage();
    }
  }

  get lastRefreshedAt(): Date | null {
    return this.lastFullRefresh;
  }

  /**
   * Fetches the full Xtream catalog + XMLTV, filters to US content, persists
   * a last-good copy to GCS. Uses allSettled, not all — a single slow/failed
   * endpoint (XMLTV and the stream lists can be multi-MB for a large
   * catalog) no longer discards everything else that *did* succeed. Each
   * piece falls back to its last-known-good value on failure.
   */
  async refreshFull(): Promise<void> {
    const [liveCategoriesR, liveStreamsR, seriesCategoriesR, seriesListR, xmltvR] = await Promise.allSettled([
      this.xtream.getLiveCategories(),
      this.xtream.getLiveStreams(),
      this.xtream.getSeriesCategories(),
      this.xtream.getSeries(),
      this.xtream.getXmltv(),
    ]);

    const failures: string[] = [];
    const pick = <T,>(label: string, result: PromiseSettledResult<T>, fallback: T): T => {
      if (result.status === 'fulfilled') return result.value;
      failures.push(label);
      // Log only a sanitized message: never the raw error object (could carry request URLs with credentials).
      const reason = result.reason as { message?: string; cause?: { code?: string } };
      console.error(`Catalog refresh [${this.opts.providerId}]: ${label} failed, keeping last-known value (${reason?.cause?.code ?? reason?.message ?? 'unknown'})`);
      return fallback;
    };

    const snapshot = this.filterSnapshot({
      savedAt: new Date().toISOString(),
      liveCategories: pick('get_live_categories', liveCategoriesR, this.liveCategories),
      liveStreams: pick('get_live_streams', liveStreamsR, this.liveStreams),
      seriesCategories: pick('get_series_categories', seriesCategoriesR, this.seriesCategories),
      seriesList: pick('get_series', seriesListR, this.seriesList),
      xmltv: pick<string | null>('xmltv.php', xmltvR as PromiseSettledResult<string | null>, null),
    });

    const anySucceeded = failures.length < 5;
    if (anySucceeded) {
      this.applySnapshot(snapshot);
      this.lastFullRefresh = new Date();
      if (failures.length === 0) {
        await this.persistSnapshot(snapshot);
      }
    } else {
      console.error('Catalog refresh: every endpoint failed, trying last-good GCS snapshot');
      if (!this.lastFullRefresh) await this.loadFromGcs();
    }
  }

  /**
   * Sports tab inputs. ESPN scores are fetched ONCE by the ProviderRegistry and
   * shared across providers; mappings are already filtered to this provider.
   */
  setSportsData(liveGamesByLeague: Record<string, LiveGame[]>, gameMappings?: GameMapping[]): void {
    this.liveGamesByLeague = liveGamesByLeague;
    if (gameMappings) this.gameMappings = gameMappings;
  }

  /** Idempotent: applying it to already-filtered data (retained fallbacks) is a no-op. */
  private filterSnapshot(raw: CachedSnapshot): CachedSnapshot {
    const profile = this.opts.profile;
    const liveCategories = raw.liveCategories.filter((c) => matchesUsFilter(c.category_name, profile.liveIncludePatterns));
    const liveCategoryIds = new Set(liveCategories.map((c) => c.category_id));
    const seriesFilter = profile.seriesIncludePatterns
      ? (c: XtreamCategory) => matchesUsFilter(c.category_name, profile.seriesIncludePatterns!)
      : (c: XtreamCategory) => !matchesUsFilter(c.category_name, profile.seriesExcludePatterns);
    const seriesCategories = raw.seriesCategories.filter(seriesFilter);
    const seriesCategoryIds = new Set(seriesCategories.map((c) => c.category_id));
    const skip = profile.skipChannelPattern;
    return {
      savedAt: raw.savedAt,
      liveCategories,
      liveStreams: raw.liveStreams.filter((s) => liveCategoryIds.has(s.category_id) && !(skip && skip.test(s.name.trim()))),
      seriesCategories,
      seriesList: raw.seriesList.filter((s) => seriesCategoryIds.has(s.category_id)),
      xmltv: raw.xmltv,
    };
  }

  /** `snapshot` must already be filtered (see filterSnapshot). */
  private applySnapshot(snapshot: CachedSnapshot): void {
    const profile = this.opts.profile;
    this.liveCategories = snapshot.liveCategories;
    this.liveStreams = snapshot.liveStreams;
    this.seriesCategories = snapshot.seriesCategories;
    this.seriesList = snapshot.seriesList;

    this.liveCategoriesById = new Map(this.liveCategories.map((c) => [c.category_id, c]));
    this.seriesCategoriesById = new Map(this.seriesCategories.map((c) => [c.category_id, c]));
    this.liveStreamsByCategory = groupBy(this.liveStreams, (s) => s.category_id);
    this.seriesByCategory = groupBy(this.seriesList, (s) => s.category_id);
    if (snapshot.xmltv !== null) {
      // Keep only programmes for channels we actually serve.
      const keep = new Set<string>();
      for (const s of this.liveStreams) if (s.epg_channel_id) keep.add(s.epg_channel_id);
      this.epgIndex = buildEpgIndex(parseXmltv(snapshot.xmltv), keep);
    }

    this.guideNames = this.liveStreams.map((s) => normalizeGuideName(s.name, profile));
    this.sportsCandidates = this.buildSportsCandidates();
  }

  private buildSportsCandidates(): SportsCandidate[] {
    const profile = this.opts.profile;
    const out: SportsCandidate[] = [];
    for (const stream of this.liveStreams) {
      const categoryName = this.liveCategoriesById.get(stream.category_id)?.category_name ?? '';
      const name = stripChannelPrefix(stream.name, profile);
      const rule = profile.leagueFromCategory?.find((r) => r.pattern.test(categoryName));
      if (rule) {
        out.push({ stream, league: rule.league, rank: rule.rank ?? 0, name });
        continue;
      }
      if (profile.noSportsCategoryPatterns?.some((re) => re.test(categoryName))) continue;
      const league = leadingLeagueToken(name);
      if (league) out.push({ stream, league, rank: 0, name });
    }
    // Stable: main feeds (rank 0) are seen before secondary feeds when deduping per game.
    return out.sort((a, b) => a.rank - b.rank);
  }

  private async persistSnapshot(snapshot: CachedSnapshot): Promise<void> {
    if (!this.storage) return;
    try {
      const file = this.storage.bucket(this.opts.cacheBucket).file(cacheObjectFor(this.opts.providerId));
      await file.save(JSON.stringify(snapshot), { contentType: 'application/json' });
    } catch (err) {
      console.error('Failed to persist catalog snapshot to GCS', err);
    }
  }

  async loadFromGcs(): Promise<boolean> {
    if (!this.storage) return false;
    const bucket = this.storage.bucket(this.opts.cacheBucket);
    const candidates = [cacheObjectFor(this.opts.providerId)];
    // Pre-multi-provider deployments wrote a single shared object; it belongs to 'primary'.
    if (this.opts.providerId === 'primary') candidates.push(LEGACY_CACHE_OBJECT);
    for (const name of candidates) {
      try {
        const [contents] = await bucket.file(name).download();
        const snapshot = JSON.parse(contents.toString('utf8')) as CachedSnapshot;
        this.applySnapshot(this.filterSnapshot(snapshot));
        this.lastFullRefresh = new Date(snapshot.savedAt);
        console.log(`Loaded last-good catalog snapshot ${name} from GCS (saved ${snapshot.savedAt})`);
        return true;
      } catch (err) {
        console.error(`No usable GCS snapshot ${name} to cold-start from`, (err as Error).message);
      }
    }
    return false;
  }

  categoriesTv(): XtreamCategory[] {
    return this.liveCategories;
  }

  channelsForCategory(categoryId: string): ChannelView[] {
    const now = new Date();
    const categoryName = this.liveCategoriesById.get(categoryId)?.category_name ?? '';
    return (this.liveStreamsByCategory.get(categoryId) ?? [])
      .slice()
      .sort((a, b) => a.num - b.num)
      .map((s) => {
        const channelId = s.epg_channel_id ?? '';
        const { now: n, next } = nowNextFromIndex(this.epgIndex, channelId, now);
        return {
          streamId: s.stream_id,
          num: s.num,
          name: displayChannelName(s.name, this.opts.profile),
          logo: s.stream_icon,
          categoryName,
          now: n ? { title: n.title, start: n.start.toISOString(), stop: n.stop.toISOString() } : undefined,
          next: next ? { title: next.title, start: next.start.toISOString(), stop: next.stop.toISOString() } : undefined,
        };
      });
  }

  /**
   * The "Guide" view: a fixed, curated line-up of major networks (Denver
   * local broadcast + national cable) in a traditional cable-guide channel
   * number order, instead of the full "All TV" catalog — see
   * guideChannels.ts for the line-up and how each slot is matched. A slot
   * is skipped (not rendered) if its channel isn't found in the current
   * catalog, rather than erroring.
   */
  channelsForGuide(): ChannelView[] {
    const now = new Date();
    const result: ChannelView[] = [];
    for (const slot of GUIDE_CHANNELS) {
      const idx = this.guideNames.findIndex((n) => slot.pattern.test(n));
      if (idx < 0) continue;
      const stream = this.liveStreams[idx];
      const channelId = stream.epg_channel_id ?? '';
      const { now: n, next } = nowNextFromIndex(this.epgIndex, channelId, now);
      result.push({
        streamId: stream.stream_id,
        num: slot.num,
        name: slot.network,
        logo: stream.stream_icon,
        categoryName: 'Guide',
        now: n ? { title: n.title, start: n.start.toISOString(), stop: n.stop.toISOString() } : undefined,
        next: next ? { title: next.title, start: next.start.toISOString(), stop: next.stop.toISOString() } : undefined,
      });
    }
    return result;
  }

  categoriesSeries(): XtreamCategory[] {
    return this.seriesCategories;
  }

  seriesForCategory(categoryId: string): SeriesView[] {
    const categoryName = this.seriesCategoriesById.get(categoryId)?.category_name ?? '';
    return (this.seriesByCategory.get(categoryId) ?? []).map((s) => ({
      seriesId: s.series_id,
      name: s.name,
      logo: s.cover,
      categoryName,
      rating: s.rating,
      plot: s.plot,
      genre: s.genre,
      // Xtream's "last_modified" is a Unix timestamp string, same convention
      // as VOD's "added" field (see moviesForCategory) — not an ISO date.
      added: Number(s.last_modified) || 0,
    }));
  }

  async seriesDetails(seriesId: number) {
    return this.xtream.getSeriesInfo(seriesId);
  }

  /** The Sports tab: live-right-now, grouped by league, with an empty-state per league with nothing live. */
  sportsNow(): Record<string, SportsEntry[]> {
    const result: Record<string, SportsEntry[]> = {};
    for (const league of SPORTS_LEAGUES) result[league] = [];
    // Providers often carry several feeds for the same game (e.g. a "4k"
    // variant alongside the standard one) — only the first channel found
    // per distinct game is kept, so the Sports tab shows one entry per
    // game rather than one per feed.
    const seenGames = new Set<string>();

    for (const { stream, league, name: channelName } of this.sportsCandidates) {
      const liveGames = this.liveGamesByLeague[league] ?? [];
      if (liveGames.length === 0) continue; // nothing in-progress in this league right now

      const matchedGame = liveGames.find((g) => channelMatchesLiveGame(channelName, g));
      if (!matchedGame) continue; // likely a pre-game/post-game/network channel, not this live game

      const gameKey = `${league}|${matchedGame.homeTeam}|${matchedGame.awayTeam}`;
      if (seenGames.has(gameKey)) continue;
      seenGames.add(gameKey);

      result[league].push({
        streamId: stream.stream_id,
        name: channelName,
        league,
        homeTeam: matchedGame.homeTeam,
        awayTeam: matchedGame.awayTeam,
        homeScore: matchedGame.homeScore,
        awayScore: matchedGame.awayScore,
        clock: matchedGame.clock,
      });
    }

    // Admin-curated mappings take precedence over the heuristic guess for
    // that exact channel, and are added even when heuristics missed the
    // game entirely (e.g. a channel name the auto-detection can't parse).
    for (const mapping of this.gameMappings) {
      const bucket = result[mapping.league] ?? (result[mapping.league] = []);
      const atMatch = /^(.+?)\s+at\s+(.+)$/i.exec(mapping.label);
      const existingIndex = bucket.findIndex((e) => e.streamId === mapping.streamId);
      const overlay: SportsEntry = {
        streamId: mapping.streamId,
        name: mapping.label,
        league: mapping.league,
        awayTeam: atMatch?.[1]?.trim(),
        homeTeam: atMatch?.[2]?.trim(),
        mappingId: mapping.id,
      };
      if (existingIndex >= 0) {
        bucket[existingIndex] = { ...bucket[existingIndex], ...overlay };
      } else {
        bucket.unshift(overlay);
      }
    }

    return result;
  }

  /**
   * For the Admin Portal: ESPN games currently in progress that don't yet
   * have a matching channel — either auto-detected (sportsNow()) or
   * already admin-mapped. This is what the admin picks a channel for.
   */
  unmappedLiveGames(): Record<string, LiveGame[]> {
    const covered = this.sportsNow();
    const result: Record<string, LiveGame[]> = {};
    for (const league of SPORTS_LEAGUES) {
      const games = this.liveGamesByLeague[league] ?? [];
      const coveredEntries = covered[league] ?? [];
      result[league] = games.filter(
        (g) =>
          !coveredEntries.some(
            (e) =>
              (e.homeTeam === g.homeTeam && e.awayTeam === g.awayTeam) ||
              (e.awayTeam && e.homeTeam && teamNicknameCandidates(g.homeTeam).some((c) => normalizeForMatch(e.homeTeam!).includes(normalizeForMatch(c))) &&
                teamNicknameCandidates(g.awayTeam).some((c) => normalizeForMatch(e.awayTeam!).includes(normalizeForMatch(c)))),
          ),
      );
    }
    return result;
  }

  /** Channels in a category, without the now/next guide lookup — for the Admin Portal's category browser. */
  channelsForCategoryBasic(categoryId: string): Array<{ streamId: number; num: number; name: string }> {
    return (this.liveStreamsByCategory.get(categoryId) ?? [])
      .slice()
      .sort((a, b) => a.num - b.num)
      .map((s) => ({ streamId: s.stream_id, num: s.num, name: s.name }));
  }

  search(
    query: string,
  ): Array<{ type: 'live' | 'series'; streamId: number; name: string; categoryName: string }> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const liveMatches = this.liveStreams
      .filter((s) => s.name.toLowerCase().includes(q))
      .map((s) => ({
        type: 'live' as const,
        streamId: s.stream_id,
        name: displayChannelName(s.name, this.opts.profile),
        categoryName: this.liveCategoriesById.get(s.category_id)?.category_name ?? '',
      }));
    const seriesMatches = this.seriesList
      .filter((s) => s.name.toLowerCase().includes(q))
      .map((s) => ({
        type: 'series' as const,
        streamId: s.series_id,
        name: s.name,
        categoryName: this.seriesCategoriesById.get(s.category_id)?.category_name ?? '',
      }));
    return [...liveMatches, ...seriesMatches];
  }
}

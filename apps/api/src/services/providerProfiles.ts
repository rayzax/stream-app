// Non-secret, per-provider catalog heuristics, keyed by provider id. Credentials
// and capacity live in the XTREAM_PROVIDERS secret; how to interpret each
// provider's category/channel naming lives here, in reviewed code.
//
// Unknown ids get the default profile, which reproduces the original
// single-provider behavior (US_FILTER_PATTERNS / SERIES_EXCLUDE_PATTERNS).

export interface LeagueRule {
  /** Matched against the live CATEGORY name. */
  pattern: RegExp;
  /** A SPORTS_LEAGUES label, e.g. "Live NFL". */
  league: string;
  /** Lower ranks win when the same game appears in several categories (e.g. main feed vs in-arena feed). */
  rank?: number;
}

export interface ProviderProfile {
  /** Live categories kept only if their name matches. */
  liveIncludePatterns: RegExp[];
  /** Series include-list mode: when set, only matching categories are kept (seriesExcludePatterns is ignored). */
  seriesIncludePatterns?: RegExp[];
  /** Series categories dropped when they match (used when seriesIncludePatterns is unset). */
  seriesExcludePatterns: RegExp[];
  /** Stripped from channel names before sports/guide matching. */
  channelNamePrefix?: RegExp;
  /** Channel names matching this are dropped from the catalog entirely (separators, empty placeholders). */
  skipChannelPattern?: RegExp;
  /** League detection from the category name; unmatched categories fall back to the channel's leading token. */
  leagueFromCategory?: LeagueRule[];
  /** Categories whose channels are never fed into sports detection. */
  noSportsCategoryPatterns?: RegExp[];
}

export interface ProfileDefaults {
  liveIncludePatterns: RegExp[];
  seriesExcludePatterns: RegExp[];
}

export function defaultProfile(d: ProfileDefaults): ProviderProfile {
  return { liveIncludePatterns: d.liveIncludePatterns, seriesExcludePatterns: d.seriesExcludePatterns };
}

// Note: JS `\s` matches U+00A0 (non-breaking space), which appears in some of
// this provider's category names.
export const ELITE_PROFILE: ProviderProfile = {
  liveIncludePatterns: [/^AM\s*\|\s*USA\s*\|/i],
  seriesIncludePatterns: [/^SRS\s*\|\s*EN\s*-/i],
  seriesExcludePatterns: [],
  channelNamePrefix: /^US\s*-\s*/i,
  // "##### ENTERTAINMENT #####" separators, and empty game slots such as
  // "US - NFL GAME 01 : " / "US - UFC 01 : NO EVENT".
  skipChannelPattern: /^#{2,}.*#{2,}\s*$|^US\s*-\s*[A-Z0-9 ]+?\s+\d+\s*:\s*(NO EVENT\s*)?$/i,
  leagueFromCategory: [
    { pattern: /\|\s*NFL\s*$/i, league: 'Live NFL' },
    { pattern: /\|\s*NCAAF\s*$/i, league: 'Live CFB' },
    { pattern: /\|\s*NBA\s*$/i, league: 'Live NBA' },
    { pattern: /\|\s*NBA\s+IN\s+ARENA\s*$/i, league: 'Live NBA', rank: 1 },
    { pattern: /\|\s*NCAAB\s*$/i, league: 'Live CBB' },
    { pattern: /\|\s*MLB\s*$/i, league: 'Live MLB' },
    { pattern: /\|\s*NHL\s*$/i, league: 'Live NHL' },
    { pattern: /\|\s*UFC\s*&\s*MMA\s*$/i, league: 'Live UFC/Boxing' },
  ],
  noSportsCategoryPatterns: [/\|\s*ESPN\s+PLUS\s*$/i, /\|\s*FLO\s+SPORTS/i],
};

const PROFILES: Record<string, ProviderProfile> = {
  elite: ELITE_PROFILE,
};

export function getProviderProfile(providerId: string, defaults: ProfileDefaults): ProviderProfile {
  return PROFILES[providerId] ?? defaultProfile(defaults);
}

/**
 * Optional secret-level overrides (liveIncludePatterns / seriesExcludePatterns in
 * XTREAM_PROVIDERS) layer on top of the profile. A secret seriesExcludePatterns
 * switches series filtering back to exclude-list mode.
 */
export function applyOverrides(
  profile: ProviderProfile,
  overrides: { liveIncludePatterns?: RegExp[]; seriesExcludePatterns?: RegExp[] },
): ProviderProfile {
  const out = { ...profile };
  if (overrides.liveIncludePatterns) out.liveIncludePatterns = overrides.liveIncludePatterns;
  if (overrides.seriesExcludePatterns) {
    out.seriesExcludePatterns = overrides.seriesExcludePatterns;
    out.seriesIncludePatterns = undefined;
  }
  return out;
}

/** Name used for guide/sports matching: provider prefix removed. */
export function stripChannelPrefix(name: string, profile: ProviderProfile): string {
  const n = name.trim();
  return profile.channelNamePrefix ? n.replace(profile.channelNamePrefix, '') : n;
}

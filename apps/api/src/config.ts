import { assertSigningKey, parseProvidersFromEnv, pickDefaultProviderId, resolveUserAgent, type ProviderConfig } from '@stream/proxy';

/** A configured provider with its category-filter overrides compiled. Holds credentials: never log or serialize. */
export interface ProviderSettings extends Omit<ProviderConfig, 'liveIncludePatterns' | 'seriesExcludePatterns'> {
  /** undefined = use the global US_FILTER_PATTERNS defaults. */
  liveIncludePatterns?: RegExp[];
  /** undefined = use the global SERIES_EXCLUDE_PATTERNS defaults; [] = no filtering. */
  seriesExcludePatterns?: RegExp[];
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

function parseUsFilterPatterns(): RegExp[] {
  const raw = process.env.US_FILTER_PATTERNS;
  // Default assumes the common Xtream convention of a leading region prefix
  // like "US| ..." (verified against this provider's real category list —
  // a loose "\bEN\b"/"English" match was tried first and wrongly pulled in
  // "ASIA| ENGLISH" etc., so prefix-anchoring matters here). Override via
  // US_FILTER_PATTERNS (comma-separated regexes) if your provider's
  // category names don't follow this convention.
  const defaults = ['^US\\s*\\|', '^USA\\s*\\|', '\\bUnited States\\b'];
  const patterns = raw ? raw.split(',').map((p) => p.trim()).filter(Boolean) : defaults;
  return patterns.map((p) => new RegExp(p, 'i'));
}

function parseSeriesExcludePatterns(): RegExp[] {
  const raw = process.env.SERIES_EXCLUDE_PATTERNS;
  // Series/VOD categories on this provider do NOT use the live-TV "US|"
  // prefix convention at all — they're named by streaming service (NETFLIX
  // SERIES, AMAZON SERIES, ...) with no region tag, by an explicit
  // "<code> - " prefix (including compound codes like "PT/BR - "), by a
  // bare region/service word with no dash at all (NORDIC, DANSKE, OSN+,
  // ...), or — for a large chunk of real categories — entirely in Arabic
  // script with no Latin marker whatsoever (verified against this
  // provider's real category list: ~90 categories like "أفلام عربية
  // حديثه"). No Latin-code regex can ever catch that last group, so
  // non-Latin script is matched directly. There's no reliable positive "is
  // US" signal here, so the safe default is an EXCLUDE list rather than
  // an include list — showing too much beats showing nothing. "EN -"
  // (English) is deliberately NOT in this list. Override via
  // SERIES_EXCLUDE_PATTERNS (comma-separated regexes); set it to an empty
  // value to disable this filtering entirely.
  const defaultCodes = [
    'AF', 'AL', 'BE', 'BG', 'BN', 'BR', 'CN', 'DE', 'ES', 'EX', 'FR', 'GR', 'IL', 'IN', 'IR', 'IT',
    'JP', 'KU', 'LA', 'MT', 'NL', 'PH', 'PK', 'PL', 'PT', 'QC', 'RO', 'RU', 'SO', 'TR',
  ];
  const codePrefix = `^(${defaultCodes.join('|')})(/(${defaultCodes.join('|')}))?\\s*-\\s`;
  // JS's "\b" only treats ASCII [A-Za-z0-9_] as word characters, so it
  // silently fails to match right next to "+" (OSN+) or a leading accented
  // letter (ÍSLANDS) — in both cases the boundary check falls between two
  // chars it considers non-word, which never satisfies \b. Those two are
  // matched without boundaries instead; everything else is plain ASCII and
  // safe to anchor normally.
  const bareWords = ['NORDIC', 'NORGE', 'DANSKE', 'SVENSKA', 'SUOMEN', 'VIAPLAY', 'ARABIA'];
  const bareWordPattern = `\\b(${bareWords.join('|')})\\b|OSN\\+|ÍSLANDS`;
  const nonLatinScript = '[\\u0590-\\u08FF]';
  const defaults = [codePrefix, bareWordPattern, nonLatinScript];
  const patterns = raw !== undefined ? raw.split(',').map((p) => p.trim()).filter(Boolean) : defaults;
  return patterns.map((p) => new RegExp(p, 'i'));
}

/**
 * HOMELAB_PROXY_URLS (or the older HOMELAB_PROXY_URL): comma-separated base
 * URLs in priority order, e.g. "https://lab2.example,https://lab.example".
 */
export function parseHomelabProxyUrls(env: Record<string, string | undefined>): string[] {
  const raw = env.HOMELAB_PROXY_URLS ?? env.HOMELAB_PROXY_URL ?? '';
  const urls = raw.split(',').map((u) => u.trim().replace(/\/+$/, '')).filter(Boolean);
  for (const u of urls) {
    let parsed: URL;
    try {
      parsed = new URL(u);
    } catch {
      throw new Error('HOMELAB_PROXY_URLS contains an invalid URL');
    }
    // Viewers load these from an HTTPS page: plain http would be blocked as mixed content.
    if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost') {
      throw new Error('HOMELAB_PROXY_URLS entries must use https');
    }
  }
  return [...new Set(urls)];
}

export interface AppConfig {
  port: number;
  host: string;
  nodeEnv: string;
  providers: ProviderSettings[];
  defaultProviderId: string;
  /** User-Agent for all upstream provider requests. */
  userAgent: string;
  sessionSigningKey: string;
  streamTokenHmacKey: string;
  cacheBucket: string;
  gcpProjectId: string;
  streamMode: 'cloudrun' | 'homelab';
  /** Homelab proxy base URLs in priority order (first healthy one wins). Empty = Cloud Run only. */
  homelabProxyUrls: string[];
  usFilterPatterns: RegExp[];
  seriesExcludePatterns: RegExp[];
  catalogRefreshMs: number;
  sportsRefreshMs: number;
}

export function loadProviders(env: Record<string, string | undefined>): { providers: ProviderSettings[]; defaultProviderId: string } {
  // Parser errors are value-free by construction (no server/user/password).
  const parsed = parseProvidersFromEnv(env);
  const providers: ProviderSettings[] = parsed.map((p) => ({
    ...p,
    liveIncludePatterns: p.liveIncludePatterns?.map((r) => new RegExp(r, 'i')),
    seriesExcludePatterns: p.seriesExcludePatterns?.map((r) => new RegExp(r, 'i')),
  }));
  return { providers, defaultProviderId: pickDefaultProviderId(parsed, env.DEFAULT_PROVIDER_ID?.trim() || undefined) };
}

export function loadConfig(): AppConfig {
  const streamMode = (process.env.STREAM_MODE ?? 'cloudrun') as 'cloudrun' | 'homelab';
  if (streamMode !== 'cloudrun' && streamMode !== 'homelab') {
    throw new Error(`Invalid STREAM_MODE: ${streamMode}`);
  }

  return {
    port: parseInt(process.env.PORT ?? '8080', 10),
    host: process.env.HOST ?? '0.0.0.0',
    nodeEnv: process.env.NODE_ENV ?? 'production',
    ...loadProviders(process.env),
    userAgent: resolveUserAgent(process.env),
    sessionSigningKey: assertSigningKey('SESSION_SIGNING_KEY', process.env.SESSION_SIGNING_KEY),
    streamTokenHmacKey: assertSigningKey('STREAM_TOKEN_HMAC_KEY', process.env.STREAM_TOKEN_HMAC_KEY),
    cacheBucket: process.env.CACHE_BUCKET ?? '',
    gcpProjectId: process.env.GCP_PROJECT_ID ?? '',
    streamMode,
    homelabProxyUrls: parseHomelabProxyUrls(process.env),
    usFilterPatterns: parseUsFilterPatterns(),
    seriesExcludePatterns: parseSeriesExcludePatterns(),
    catalogRefreshMs: Number(process.env.CATALOG_REFRESH_MS ?? 20 * 60 * 1000),
    sportsRefreshMs: Number(process.env.SPORTS_REFRESH_MS ?? 60 * 1000),
  };
}

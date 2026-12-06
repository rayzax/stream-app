// Provider configuration parsing, shared by the API (apps/api/src/config.ts)
// and the standalone homelab proxy so both validate identically.
//
// SECURITY: error messages here must NEVER include server/username/password
// values (or anything echoed from the raw JSON). Only field names and the
// provider's array index are used.

export interface ProviderConfig {
  id: string;
  name: string;
  maxConnections: number;
  server: string; // no trailing slash
  username: string;
  password: string;
  /** Regex sources; overrides the global live include defaults when set. */
  liveIncludePatterns?: string[];
  /** Regex sources; overrides the global series exclude defaults when set ([] = no filtering). */
  seriesExcludePatterns?: string[];
}

export const LEGACY_PROVIDER_ID = 'primary';
const ID_RE = /^[a-z0-9-]{1,32}$/;

function fail(msg: string): never {
  throw new Error(`Invalid XTREAM_PROVIDERS: ${msg}`);
}

function parsePatterns(value: unknown, where: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((p) => typeof p !== 'string' || p.length === 0 || p.length > 500)) {
    fail(`${where} must be an array of non-empty strings`);
  }
  for (const p of value as string[]) {
    try {
      new RegExp(p, 'i');
    } catch {
      fail(`${where} contains a pattern that does not compile`);
    }
  }
  return value as string[];
}

function validateServer(raw: unknown, where: string): string {
  if (typeof raw !== 'string' || !raw.trim()) fail(`${where}.server must be a non-empty string`);
  let url: URL;
  try {
    url = new URL((raw as string).trim());
  } catch {
    fail(`${where}.server is not a valid URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') fail(`${where}.server must be http or https`);
  if (url.username || url.password) fail(`${where}.server must not embed credentials`);
  if (url.search || url.hash) fail(`${where}.server must not have a query or fragment`);
  return url.toString().replace(/\/+$/, '');
}

export function parseProviderList(json: string): ProviderConfig[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    // Deliberately generic: JSON.parse messages can echo parts of the input.
    fail('not valid JSON');
  }
  if (!Array.isArray(data) || data.length === 0) fail('must be a non-empty JSON array');
  const seen = new Set<string>();
  return (data as unknown[]).map((item, i): ProviderConfig => {
    const where = `providers[${i}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(`${where} must be an object`);
    const o = item as Record<string, unknown>;
    if (typeof o.id !== 'string' || !ID_RE.test(o.id)) fail(`${where}.id must match ${ID_RE}`);
    const id = o.id as string;
    if (seen.has(id)) fail(`${where}.id is a duplicate`);
    seen.add(id);
    if (typeof o.name !== 'string' || !o.name.trim() || o.name.length > 64) {
      fail(`${where}.name must be a non-empty string (max 64)`);
    }
    if (!Number.isInteger(o.maxConnections) || (o.maxConnections as number) < 1 || (o.maxConnections as number) > 50) {
      fail(`${where}.maxConnections must be an integer 1..50`);
    }
    if (typeof o.username !== 'string' || !o.username) fail(`${where}.username must be a non-empty string`);
    if (typeof o.password !== 'string' || !o.password) fail(`${where}.password must be a non-empty string`);
    const cfg: ProviderConfig = {
      id,
      name: (o.name as string).trim(),
      maxConnections: o.maxConnections as number,
      server: validateServer(o.server, where),
      username: o.username as string,
      password: o.password as string,
    };
    const live = parsePatterns(o.liveIncludePatterns, `${where}.liveIncludePatterns`);
    const series = parsePatterns(o.seriesExcludePatterns, `${where}.seriesExcludePatterns`);
    if (live) cfg.liveIncludePatterns = live;
    if (series) cfg.seriesExcludePatterns = series;
    return cfg;
  });
}

/** XTREAM_PROVIDERS if set, else a single `primary` provider from the legacy XTREAM_* vars. */
export function parseProvidersFromEnv(env: Record<string, string | undefined>): ProviderConfig[] {
  if (env.XTREAM_PROVIDERS && env.XTREAM_PROVIDERS.trim()) return parseProviderList(env.XTREAM_PROVIDERS);
  for (const k of ['XTREAM_SERVER', 'XTREAM_USERNAME', 'XTREAM_PASSWORD']) {
    if (!env[k]) throw new Error(`Missing required env var: XTREAM_PROVIDERS (or legacy ${k})`);
  }
  return parseProviderList(
    JSON.stringify([
      {
        id: LEGACY_PROVIDER_ID,
        name: 'Default',
        maxConnections: 1,
        server: env.XTREAM_SERVER,
        username: env.XTREAM_USERNAME,
        password: env.XTREAM_PASSWORD,
      },
    ]),
  );
}

export function pickDefaultProviderId(providers: ProviderConfig[], requested: string | undefined): string {
  if (requested && providers.some((p) => p.id === requested)) return requested;
  return providers[0].id;
}

/** Effective provider: the user's choice if still configured, else the default. */
export function resolveProviderId(
  requested: string | undefined | null,
  configuredIds: Iterable<string>,
  defaultId: string,
): string {
  if (requested) for (const id of configuredIds) if (id === requested) return id;
  return defaultId;
}

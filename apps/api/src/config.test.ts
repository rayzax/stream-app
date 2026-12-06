import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadProviders } from './config.js';
import { ProviderRegistry } from './services/providerRegistry.js';
import type { AppConfig } from './config.js';
import type { GameMappingStore } from './services/gameMappings.js';

const PW = 'sup3r-secret-pw';
const prov = (over: Record<string, unknown> = {}) => ({
  id: 'elite',
  name: 'Elite',
  maxConnections: 4,
  server: 'http://p.example:80',
  username: 'uname',
  password: PW,
  ...over,
});

test('valid XTREAM_PROVIDERS; DEFAULT_PROVIDER_ID honored, else first', () => {
  const env = { XTREAM_PROVIDERS: JSON.stringify([prov({ id: 'primary', maxConnections: 1 }), prov()]) };
  assert.equal(loadProviders(env).defaultProviderId, 'primary');
  assert.equal(loadProviders({ ...env, DEFAULT_PROVIDER_ID: 'elite' }).defaultProviderId, 'elite');
  assert.equal(loadProviders({ ...env, DEFAULT_PROVIDER_ID: 'nope' }).defaultProviderId, 'primary');
});

test('override patterns are compiled to RegExp', () => {
  const { providers } = loadProviders({
    XTREAM_PROVIDERS: JSON.stringify([prov({ liveIncludePatterns: ['^US'], seriesExcludePatterns: [] })]),
  });
  assert.ok(providers[0].liveIncludePatterns![0] instanceof RegExp);
  assert.deepEqual(providers[0].seriesExcludePatterns, []);
});

test('legacy env fallback', () => {
  const { providers, defaultProviderId } = loadProviders({
    XTREAM_SERVER: 'http://x.example/',
    XTREAM_USERNAME: 'u',
    XTREAM_PASSWORD: 'p',
  });
  assert.equal(providers[0].id, 'primary');
  assert.equal(defaultProviderId, 'primary');
});

test('invalid config errors never leak the password/username/host', () => {
  for (const bad of [prov({ id: 'Bad Id' }), prov({ server: 'ftp://p.example' }), prov({ maxConnections: 0 })]) {
    try {
      loadProviders({ XTREAM_PROVIDERS: JSON.stringify([bad]) });
      assert.fail('should throw');
    } catch (e) {
      const m = (e as Error).message;
      assert.ok(!m.includes(PW) && !m.includes('uname') && !m.includes('p.example'), m);
    }
  }
  assert.throws(() => loadProviders({ XTREAM_PROVIDERS: JSON.stringify([prov(), prov()]) }));
});

test('registry resolves effective provider, falling back to default', () => {
  const loaded = loadProviders({
    XTREAM_PROVIDERS: JSON.stringify([prov({ id: 'primary', maxConnections: 1 }), prov()]),
    DEFAULT_PROVIDER_ID: 'elite',
  });
  const config = { ...loaded, cacheBucket: '', usFilterPatterns: [/^US/i], seriesExcludePatterns: [], userAgent: 'x' } as unknown as AppConfig;
  const reg = new ProviderRegistry(config, {} as GameMappingStore);
  assert.equal(reg.resolveId('primary'), 'primary');
  assert.equal(reg.resolveId('removed'), 'elite');
  assert.equal(reg.resolveId(undefined), 'elite');
  assert.ok(reg.cacheFor('missing'));
});

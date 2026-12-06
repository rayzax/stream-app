import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProviderList, parseProvidersFromEnv, pickDefaultProviderId, resolveProviderId } from './providers.js';

const SECRET_PW = 'hunter2-SECRET';
const base = (over: Record<string, unknown> = {}) => ({
  id: 'elite',
  name: 'Elite',
  maxConnections: 4,
  server: 'http://host.example:8080/',
  username: 'someuser',
  password: SECRET_PW,
  ...over,
});
const parse = (arr: unknown[]) => parseProviderList(JSON.stringify(arr));

function errorOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  return assert.fail('expected throw');
}

test('valid config parses; trailing slash stripped; overrides kept', () => {
  const [p] = parse([base({ liveIncludePatterns: ['^US'], seriesExcludePatterns: [] })]);
  assert.equal(p.server, 'http://host.example:8080');
  assert.deepEqual(p.liveIncludePatterns, ['^US']);
  assert.deepEqual(p.seriesExcludePatterns, []);
});

test('rejects invalid ids, duplicates, bad URL, bad limits, bad patterns', () => {
  assert.throws(() => parse([base({ id: 'Bad_ID' })]));
  assert.throws(() => parse([base({ id: '' })]));
  assert.throws(() => parse([base(), base()]));
  assert.throws(() => parse([base({ server: 'not a url' })]));
  assert.throws(() => parse([base({ server: 'ftp://host.example' })]));
  assert.throws(() => parse([base({ server: 'http://u:p@host.example' })]));
  assert.throws(() => parse([base({ maxConnections: 0 })]));
  assert.throws(() => parse([base({ maxConnections: 51 })]));
  assert.throws(() => parse([base({ maxConnections: 1.5 })]));
  assert.throws(() => parse([base({ name: ' ' })]));
  assert.throws(() => parse([base({ password: '' })]));
  assert.throws(() => parse([base({ username: 5 })]));
  assert.throws(() => parse([base({ liveIncludePatterns: ['(unclosed'] })]));
  assert.throws(() => parse([]));
  assert.throws(() => parseProviderList('{not json'));
});

test('error messages never contain server/username/password values', () => {
  const cases = [
    () => parse([base({ id: 'BAD' })]),
    () => parse([base({ server: 'ftp://host.example:8080' })]),
    () => parse([base({ maxConnections: 99 })]),
    () => parse([base(), base()]),
    () => parse([base({ liveIncludePatterns: ['(' + SECRET_PW] })]),
    () => parseProviderList(`[{"id":"x","password":"${SECRET_PW}" oops`),
  ];
  for (const c of cases) {
    const msg = errorOf(c);
    for (const secret of [SECRET_PW, 'someuser', 'host.example']) assert.ok(!msg.includes(secret), msg);
  }
});

test('legacy env fallback builds primary provider', () => {
  const [p] = parseProvidersFromEnv({ XTREAM_SERVER: 'http://a.example', XTREAM_USERNAME: 'u', XTREAM_PASSWORD: 'p' });
  assert.equal(p.id, 'primary');
  assert.equal(p.name, 'Default');
  assert.equal(p.maxConnections, 1);
  assert.throws(() => parseProvidersFromEnv({}));
});

test('XTREAM_PROVIDERS takes precedence over legacy vars', () => {
  const ps = parseProvidersFromEnv({
    XTREAM_PROVIDERS: JSON.stringify([base()]),
    XTREAM_SERVER: 'http://a.example',
    XTREAM_USERNAME: 'u',
    XTREAM_PASSWORD: 'p',
  });
  assert.equal(ps.length, 1);
  assert.equal(ps[0].id, 'elite');
});

test('default provider and provider resolution fall back', () => {
  const ps = parse([base({ id: 'primary' }), base({ id: 'elite' })]);
  assert.equal(pickDefaultProviderId(ps, 'elite'), 'elite');
  assert.equal(pickDefaultProviderId(ps, 'gone'), 'primary');
  assert.equal(pickDefaultProviderId(ps, undefined), 'primary');
  const ids = ps.map((p) => p.id);
  assert.equal(resolveProviderId('elite', ids, 'primary'), 'elite');
  assert.equal(resolveProviderId('removed', ids, 'primary'), 'primary');
  assert.equal(resolveProviderId(undefined, ids, 'elite'), 'elite');
  assert.equal(resolveProviderId(null, ids, 'elite'), 'elite');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CatalogCache } from './catalogCache.js';
import type { XtreamClient } from './xtreamClient.js';
import { ELITE_PROFILE, defaultProfile, getProviderProfile, applyOverrides } from './providerProfiles.js';
import type { LiveGame } from './espnScoreboard.js';

const NB = ' ';
const cat = (id: string, name: string) => ({ category_id: id, category_name: name, parent_id: 0 });
const live = (id: number, categoryId: string, name: string, epg: string | null = null) => ({
  num: id,
  name,
  stream_type: 'live',
  stream_id: id,
  stream_icon: '',
  epg_channel_id: epg,
  category_id: categoryId,
  tv_archive: 0,
});
const series = (id: number, categoryId: string, name: string) => ({
  num: id,
  name,
  series_id: id,
  cover: '',
  rating: '',
  category_id: categoryId,
  last_modified: '0',
});

const fakeClient = {
  getLiveCategories: async () => [
    cat('1', 'AM | USA | ENTERTAINMENT'),
    cat('2', `AM${NB}|${NB}USA${NB}|${NB}NFL`),
    cat('3', 'AM | USA | NBA'),
    cat('4', 'AM | USA | NBA IN ARENA'),
    cat('5', 'AM | USA | ESPN PLUS'),
    cat('6', 'AM | USA | UFC & MMA'),
    cat('7', 'UK | SPORTS'),
  ],
  getLiveStreams: async () => [
    live(10, '1', '##### ENTERTAINMENT #####'),
    live(11, '1', '#### NHL PPV ####'),
    live(12, '1', 'US - ESPN HD ◉'),
    live(13, '1', 'US - FOX 31 DENVER CO (KDVR) HD'),
    live(14, '2', 'US - NFL GAME 01 : '),
    live(15, '2', 'US - NFL GAME 02 : DETROIT LIONS @ ATLANTA FALCONS DEC 6 – 1:00 PM ET / 6:00 PM UK'),
    live(16, '4', "US - NBA GAME 01 : ROCKETS @ SUNS (ROCKETS IN-ARENA) DEC 6 – 6:00 PM ET / 11:00 PM UK"),
    live(17, '3', 'US - NBA GAME 03 : HOUSTON ROCKETS @ PHOENIX SUNS DEC 6 – 6:00 PM ET / 11:00 PM UK'),
    live(18, '5', 'US - NFL GAME 09 : DETROIT LIONS @ ATLANTA FALCONS DEC 6'),
    live(19, '6', 'US - UFC 01 : NO EVENT'),
    live(20, '7', 'UK - SOMETHING'),
  ],
  getSeriesCategories: async () => [
    cat('s1', 'SRS | EN - NETFLIX'),
    cat('s2', 'SRS | FR - NETFLIX'),
    cat('s3', 'SRS | ARABIC'),
    cat('s4', 'SRS | MULTI-LANG - X'),
  ],
  getSeries: async () => [series(1, 's1', 'Show A'), series(2, 's2', 'Show B'), series(3, 's3', 'Show C'), series(4, 's4', 'Show D')],
  getXmltv: async () => '<tv></tv>',
} as unknown as XtreamClient;

const game = (home: string, away: string): LiveGame => ({
  league: '',
  name: `${away} vs ${home}`,
  homeTeam: home,
  awayTeam: away,
  homeScore: '1',
  awayScore: '2',
  clock: '',
  period: '',
});

async function eliteCache() {
  const cache = new CatalogCache({ providerId: 'elite', cacheBucket: '', profile: ELITE_PROFILE }, fakeClient);
  await cache.refreshFull();
  return cache;
}

test('elite: US filter (incl. U+00A0), separators and placeholders skipped', async () => {
  const cache = await eliteCache();
  const names = cache.categoriesTv().map((c) => c.category_name);
  assert.equal(names.length, 6);
  assert.ok(names.some((n) => n.includes(NB)));
  assert.ok(!names.includes('UK | SPORTS'));
  const all = cache.categoriesTv().flatMap((c) => cache.channelsForCategoryBasic(c.category_id).map((ch) => ch.name));
  assert.ok(all.includes('US - ESPN HD ◉'));
  assert.ok(!all.some((n) => n.startsWith('#')));
  assert.ok(!all.includes('US - NFL GAME 01 : '));
  assert.ok(!all.includes('US - UFC 01 : NO EVENT'));
  assert.ok(all.includes('US - NFL GAME 02 : DETROIT LIONS @ ATLANTA FALCONS DEC 6 – 1:00 PM ET / 6:00 PM UK'));
});

test('elite: series include-list keeps only English categories', async () => {
  const cache = await eliteCache();
  assert.deepEqual(
    cache.categoriesSeries().map((c) => c.category_name),
    ['SRS | EN - NETFLIX'],
  );
});

test('elite: guide matching runs on the prefix-stripped name', async () => {
  const cache = await eliteCache();
  const guide = cache.channelsForGuide();
  assert.ok(guide.some((c) => c.name === 'ESPN' && c.streamId === 12));
  assert.ok(guide.some((c) => c.name === 'FOX (KDVR)' && c.streamId === 13));
});

test('elite: sports detection by category, team match, in-arena ranked after main, ESPN PLUS ignored', async () => {
  const cache = await eliteCache();
  cache.setSportsData(
    {
      'Live NFL': [game('Atlanta Falcons', 'Detroit Lions')],
      'Live NBA': [game('Phoenix Suns', 'Houston Rockets')],
    },
    [],
  );
  const sports = cache.sportsNow();
  assert.deepEqual(
    sports['Live NFL'].map((e) => e.streamId),
    [15],
  );
  assert.deepEqual(
    sports['Live NBA'].map((e) => e.streamId),
    [17],
  );
  assert.equal(sports['Live NFL'][0].homeTeam, 'Atlanta Falcons');
});

test('default profile reproduces legacy behavior (leading-token league, exclude-list series)', async () => {
  const profile = defaultProfile({ liveIncludePatterns: [/^AM\s*\|/i], seriesExcludePatterns: [/ARABIC/i] });
  const cache = new CatalogCache({ providerId: 'primary', cacheBucket: '', profile }, fakeClient);
  await cache.refreshFull();
  assert.equal(cache.categoriesSeries().length, 3);
  assert.equal(cache.categoriesTv().length, 6);
});

test('unknown provider ids get the default profile; secret overrides win', () => {
  const d = { liveIncludePatterns: [/^X/], seriesExcludePatterns: [/Y/] };
  assert.equal(getProviderProfile('whatever', d).liveIncludePatterns[0].source, '^X');
  assert.equal(getProviderProfile('elite', d), ELITE_PROFILE);
  const o = applyOverrides(ELITE_PROFILE, { seriesExcludePatterns: [] });
  assert.equal(o.seriesIncludePatterns, undefined);
  assert.deepEqual(o.seriesExcludePatterns, []);
});

test('displayChannelName strips the elite prefix and status glyph but keeps "+"', async () => {
  const { displayChannelName } = await import('./catalogCache.js');
  const { getProviderProfile } = await import('./providerProfiles.js');
  const elite = getProviderProfile('elite', { liveIncludePatterns: [], seriesExcludePatterns: [] });
  assert.equal(displayChannelName('US - A&E EAST HD ◉', elite), 'A&E EAST HD');
  assert.equal(displayChannelName('US - ESPN+ 001 : SALISBURY FC @ BLACKPOOL', elite), 'ESPN+ 001 : SALISBURY FC @ BLACKPOOL');
  assert.equal(displayChannelName('US - AMC+', elite), 'AMC+');
  const legacy = getProviderProfile('primary', { liveIncludePatterns: [], seriesExcludePatterns: [] });
  assert.equal(displayChannelName('AT&T: 4UV', legacy), 'AT&T: 4UV');
});

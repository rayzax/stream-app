/**
 * Mobile app-shell + provider picker, verified against a fully mocked API
 * (page.route on /api/**) — no backend or secrets needed.
 *
 *   npx playwright test -c playwright.mock.config.ts
 *
 * The config starts the Vite dev server itself. Set SHOTS=1 to also write
 * screenshots of every page into docs/ui-upgrade/mobile-v2/.
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const SHOT_DIR = 'docs/ui-upgrade/mobile-v2';
const SHOTS = !!process.env.SHOTS;

function poster(title: string, hue: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450"><rect width="300" height="450" fill="hsl(${hue},35%,22%)"/><text x="150" y="235" font-size="30" fill="#F3EADA" text-anchor="middle" font-family="sans-serif">${title}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
function logo(label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="88" height="88"><rect width="88" height="88" rx="12" fill="#202849"/><text x="44" y="54" font-size="26" fill="#D4AF37" text-anchor="middle" font-family="sans-serif">${label}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const nowIso = (offsetMin: number) => new Date(Date.now() + offsetMin * 60_000).toISOString();

const game = (streamId: number, away: string, home: string, a: string, h: string, clock: string, league: string) => ({
  streamId, name: `${away} vs ${home}`, league, awayTeam: away, homeTeam: home, awayScore: a, homeScore: h, clock,
});

const SPORTS = {
  leagues: {
    'Live NFL': [
      game(101, 'Kansas City Chiefs', 'Buffalo Bills', '21', '17', 'Q3 4:12', 'Live NFL'),
      game(102, 'Philadelphia Eagles', 'Dallas Cowboys', '10', '13', 'Q2 0:48', 'Live NFL'),
      game(103, 'San Francisco 49ers', 'Seattle Seahawks', '3', '0', 'Q1 9:30', 'Live NFL'),
    ],
    'Live NBA': [game(104, 'Boston Celtics', 'Miami Heat', '88', '84', 'Q3 2:15', 'Live NBA')],
    'Live CFB': [],
    'Live CBB': [],
    'Live MLB': [],
    'Live NHL': [],
    'Live Soccer': [],
    'Live UFC/Boxing': [],
  },
  lastRefreshed: new Date().toISOString(),
};

const SHOWS = ['Sports Center', 'Evening News', 'Movie Night', 'Game Day Live', 'The Late Show', 'Cooking Hour', 'Morning Report', 'Documentary'];
function channels(cat: number, count: number, base: number) {
  return Array.from({ length: count }, (_, i) => ({
    streamId: base + i,
    num: base + i - 1000,
    name: `${['ESPN', 'FOX', 'CBS', 'NBC', 'ABC', 'TNT', 'FS1', 'USA'][i % 8]} ${cat}${i + 1}`,
    logo: i % 3 === 0 ? '' : logo(String(i + 1)),
    categoryName: `US| Category ${cat}`,
    now: { title: SHOWS[i % SHOWS.length], start: nowIso(-20 - i), stop: nowIso(40 - i) },
    next: { title: SHOWS[(i + 3) % SHOWS.length], start: nowIso(40 - i), stop: nowIso(100 - i) },
  }));
}
const TV = {
  categories: [
    { categoryId: 'c1', categoryName: 'US| Sports', channels: channels(1, 12, 2000) },
    { categoryId: 'c2', categoryName: 'US| News', channels: channels(2, 7, 3000) },
    { categoryId: 'c3', categoryName: 'US| Entertainment', channels: channels(3, 5, 4000) },
  ],
};
const GUIDE = { channels: TV.categories.flatMap((c) => c.channels) };

const TITLES = ['The Long Night', 'Harbor Lights', 'Quiet Empire', 'Northern Line', 'Paper Crown', 'Salt & Iron', 'Meridian', 'Low Tide'];
const series = (id: number, i: number) => ({
  seriesId: id, name: TITLES[i % TITLES.length], logo: poster(TITLES[i % TITLES.length], (i * 47) % 360),
  categoryName: 'US| Drama', rating: (7 + (i % 3) * 0.7).toFixed(1), added: 1_700_000_000 + i,
});
const SERIES = {
  categories: [
    { categoryId: 's1', categoryName: 'US| Drama', series: TITLES.slice(0, 6).map((_, i) => series(500 + i, i)) },
    { categoryId: 's2', categoryName: 'US| Thriller', series: TITLES.slice(2, 8).map((_, i) => series(600 + i, i + 2)) },
  ],
};
const SERIES_DETAIL = {
  info: { name: 'The Long Night', genre: 'Drama, Mystery', plot: 'A coastal town keeps a secret that surfaces every winter, and one detective has until the thaw to find out why.', cover: poster('The Long Night', 200) },
  seasons: [1, 2, 3].map((n) => ({ season_number: n, name: `Season ${n}`, episode_count: 4 })),
  episodes: Object.fromEntries(
    [1, 2, 3].map((sn) => [String(sn), Array.from({ length: 4 }, (_, i) => ({ id: `${sn}${i}`, episode_num: i + 1, title: `Episode title ${i + 1}`, container_extension: 'mp4', season: sn, info: { plot: 'The tide brings something in.' } }))]),
  ),
};

interface MockState {
  selected: string;
  puts: string[];
  sportsHits: number;
  tokenHits: number;
  tokenBodies: Array<Record<string, unknown>>;
}

const PROVIDERS = (selected: string) => ({
  providers: [
    { id: 'legacy', name: 'Legacy', maxConnections: 1, activeConnections: 1, available: false },
    { id: 'elite', name: 'Elite', maxConnections: 4, activeConnections: 1, available: true },
  ],
  selected,
  hlsAvailable: true,
});

async function mockApi(page: Page, opts: { selected?: string; admin?: boolean } = {}): Promise<MockState> {
  const st: MockState = { selected: opts.selected ?? 'elite', puts: [], sportsHits: 0, tokenHits: 0, tokenBodies: [] };
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const m = req.method();
    if (path === '/api/session') return json(route, { ok: true, user: { id: 'u1', username: 'rayza', role: opts.admin === false ? 'user' : 'admin', providerId: st.selected } });
    if (path === '/api/providers') return json(route, PROVIDERS(st.selected));
    if (path === '/api/me/provider' && m === 'PUT') {
      const body = req.postDataJSON() as { providerId: string };
      if (!['legacy', 'elite'].includes(body.providerId)) return json(route, { error: 'unknown_provider' }, 400);
      st.puts.push(body.providerId);
      st.selected = body.providerId;
      return json(route, { selected: st.selected });
    }
    if (path === '/api/sports') { st.sportsHits++; return json(route, SPORTS); }
    if (path === '/api/tv') return json(route, TV);
    if (path === '/api/tv/guide') return json(route, GUIDE);
    if (path === '/api/series') return json(route, SERIES);
    if (path.startsWith('/api/series/')) return json(route, SERIES_DETAIL);
    if (path === '/api/watch-history') return json(route, { items: [{ streamId: 500, type: 'series', name: 'The Long Night — Episode title 2', logo: poster('The Long Night', 200), playStreamId: 12, ext: 'mp4', watchedAt: nowIso(-60) }] });
    if (path === '/api/search') {
      return json(route, {
        live: [{ type: 'live', streamId: 2001, name: 'ESPN 11', categoryName: 'US| Sports' }, { type: 'live', streamId: 2002, name: 'ESPN 2 Extremely Long Channel Name HD', categoryName: 'US| Sports' }],
        series: [{ type: 'series', streamId: 500, name: 'The Long Night', categoryName: 'US| Drama' }],
      });
    }
    if (path === '/api/stream-token') {
      st.tokenHits++;
      st.tokenBodies.push(req.postDataJSON() as Record<string, unknown>);
      if (st.selected === 'legacy') return json(route, { error: 'provider_busy', providerId: 'legacy', alternatives: ['elite'] }, 429);
      const body = req.postDataJSON() as { format?: string; type?: string };
      const url = body.format === 'hls' ? '/mock/hls/live.m3u8?token=t' : body.type === 'series' ? '/mock/ep.mp4' : '/mock/stream.ts';
      return json(route, { url, via: 'cloud', expiresInSeconds: 300 });
    }
    if (path === '/api/logout') return json(route, { ok: true });
    return json(route, { error: 'not_mocked' }, 404);
  });
  return st;
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(250);
}

async function shot(page: Page, name: string, fullPage = true) {
  if (!SHOTS) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: `${SHOT_DIR}/${name}.png`, fullPage });
}

const ROUTES: Array<{ name: string; path: string; ready: string }> = [
  { name: 'sports', path: '/', ready: 'h1:has-text("Sports")' },
  { name: 'tv', path: '/tv', ready: '.chan-row' },
  { name: 'stream', path: '/stream', ready: 'h2:has-text("New Releases")' },
  { name: 'series-detail', path: '/series/500', ready: 'h1:has-text("The Long Night")' },
  { name: 'search', path: '/search?q=espn', ready: '.row--full' },
  { name: 'player', path: '/player/live/101', ready: '.player-status:has-text("Elite")' },
];

for (const vp of [
  { w: 360, h: 740 },
  { w: 390, h: 844 },
]) {
  test.describe(`mobile ${vp.w}px`, () => {
    test.use({ viewport: { width: vp.w, height: vp.h }, isMobile: true, hasTouch: true });

    for (const r of ROUTES) {
      test(`no horizontal overflow: ${r.name}`, async ({ page }) => {
        await mockApi(page);
        await page.goto(r.path);
        await expect(page.locator(r.ready).first()).toBeVisible();
        await settle(page);
        const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
        expect(sw).toBeLessThanOrEqual(iw);
        if (vp.w === 390) await shot(page, `${r.name}-390x844`);
      });
    }

    test('top bar fits: brand, search and account buttons inside the viewport', async ({ page }) => {
      await mockApi(page);
      await page.goto('/');
      await settle(page);
      const acct = await page.getByRole('button', { name: 'Account' }).boundingBox();
      expect(acct!.x + acct!.width).toBeLessThanOrEqual(vp.w);
      const header = await page.locator('.app-header').boundingBox();
      expect(header!.height).toBeLessThanOrEqual(56);
      await expect(page.locator('.header-search')).toBeHidden();
      await expect(page.locator('.app-header .tabs')).toBeHidden();
    });
  });
}

test.describe('mobile shell behaviour', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('bottom tab bar: 4 tabs, active state, does not cover last content', async ({ page }) => {
    await mockApi(page);
    await page.goto('/tv');
    await expect(page.getByRole('button', { name: /ESPN 11/ }).first()).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Primary' });
    await expect(nav.getByRole('link')).toHaveCount(4);
    await expect(nav.getByRole('link', { name: 'Live TV' })).toHaveAttribute('aria-current', 'page');
    const box = await nav.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(56);
    expect(box!.y + box!.height).toBeCloseTo(844, 0);

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(200);
    const last = await page.locator('.chan-row').last().boundingBox();
    const bar = await nav.boundingBox();
    expect(last!.y + last!.height).toBeLessThanOrEqual(bar!.y + 1);

    await nav.getByRole('link', { name: 'Stream' }).click();
    await expect(page).toHaveURL(/\/stream$/);
    await expect(nav.getByRole('link', { name: 'Stream' })).toHaveAttribute('aria-current', 'page');
  });

  test('sports: live leagues first, empty leagues collapse to one line, peeking cards', async ({ page }) => {
    await mockApi(page);
    await page.goto('/');
    await expect(page.getByText('Nothing live:')).toBeVisible();
    await expect(page.locator('.quiet-line')).toContainText('CFB · CBB · MLB · NHL · Soccer · UFC/Boxing');
    await expect(page.getByText('Nothing live right now.')).toHaveCount(0);
    await expect(page.locator('.league-section')).toHaveCount(2);
    const cards = page.locator('.game-card');
    const w = (await cards.first().boundingBox())!.width;
    expect(w).toBeGreaterThan(390 * 0.8);
    expect(w).toBeLessThan(390 * 0.9);
    const second = (await cards.nth(1).boundingBox())!;
    expect(second.x).toBeLessThan(390); // next card peeks
    await shot(page, 'sports-390x844-viewport', false);
  });

  test('live TV: sticky chip bar + filter, compact rows, Guide toggle kept', async ({ page }) => {
    await mockApi(page);
    await page.goto('/tv');
    await expect(page.locator('.chan-row').first()).toBeVisible();
    const row = (await page.locator('.chan-row').first().boundingBox())!;
    expect(row.height).toBeGreaterThanOrEqual(56);
    await page.evaluate(() => window.scrollTo(0, 300));
    await page.waitForTimeout(150);
    const bar = (await page.locator('.tv-toolbar').boundingBox())!;
    expect(bar.y).toBeLessThan(60); // pinned right under the app bar
    await page.getByRole('group', { name: 'Categories' }).getByRole('button', { name: 'News' }).click();
    await expect(page.locator('.chan-row')).toHaveCount(7);
    await page.getByRole('searchbox', { name: 'Filter channels' }).first().fill('fox');
    await expect(page.locator('.chan-row')).toHaveCount(1); // News has one FOX
    await page.getByRole('button', { name: 'Guide' }).click();
    await expect(page.locator('.guide-row').first()).toBeVisible();
  });

  test('account sheet: opens, radiogroup, switching provider PUTs and refetches', async ({ page }) => {
    const st = await mockApi(page, { selected: 'legacy' });
    await page.goto('/');
    await expect(page.locator('.game-card').first()).toBeVisible();
    const hitsBefore = st.sportsHits;
    await page.getByRole('button', { name: 'Account' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText('rayza')).toBeVisible();
    const group = dlg.getByRole('radiogroup').or(dlg.getByRole('group', { name: 'Streaming provider' }));
    await expect(group).toBeVisible();
    await expect(dlg.getByText('1 of 1 streams in use')).toBeVisible();
    await expect(dlg.getByText('1 of 4 streams in use')).toBeVisible();
    await expect(dlg.getByText('Full')).toBeVisible();
    await expect(dlg.getByRole('radio', { name: /Legacy/ })).toBeChecked();
    await expect(dlg.getByRole('link', { name: 'Admin Portal' })).toBeVisible();
    await expect(dlg.getByRole('button', { name: 'Log out' })).toBeVisible();
    await page.waitForTimeout(700); // let the sheet finish sliding in
    await shot(page, 'account-sheet-390x844', false);

    await dlg.getByRole('radio', { name: /Elite/ }).click();
    await expect.poll(() => st.puts).toEqual(['elite']);
    await expect.poll(() => st.sportsHits).toBeGreaterThan(hitsBefore);
    await expect(dlg).toBeHidden();
    await page.getByRole('button', { name: 'Account' }).click();
    await expect(page.getByRole('radio', { name: /Elite/ })).toBeChecked();
  });

  test('account sheet hides Admin Portal for non-admins', async ({ page }) => {
    await mockApi(page, { admin: false });
    await page.goto('/');
    await page.getByRole('button', { name: 'Account' }).click();
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Log out' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Admin Portal' })).toHaveCount(0);
  });

  test('player: 429 provider_busy shows message + switch button that retries', async ({ page }) => {
    const st = await mockApi(page, { selected: 'legacy' });
    await page.goto('/player/live/101');
    await expect(page.getByText('Legacy is at its stream limit')).toBeVisible();
    const btn = page.getByRole('button', { name: 'Switch to Elite and retry' });
    await expect(btn).toBeVisible();
    await shot(page, 'player-busy-390x844', false);
    const before = st.tokenHits;
    await btn.click();
    await expect.poll(() => st.puts).toEqual(['elite']);
    await expect.poll(() => st.tokenHits).toBeGreaterThan(before);
    await expect(page.getByText('Legacy is at its stream limit')).toHaveCount(0);
    await expect(page.getByText(/Elite · via Cloud/).first()).toBeVisible();
  });

  test('player: video is edge-to-edge, 16:9, sticky, playsInline', async ({ page }) => {
    await mockApi(page);
    await page.goto('/player/live/101');
    await expect(page.locator('video')).toHaveAttribute('playsinline', '');
    const v = (await page.locator('.video-wrap').boundingBox())!;
    expect(v.x).toBe(0);
    expect(Math.round(v.width)).toBe(390);
    expect(Math.abs(v.width / v.height - 16 / 9)).toBeLessThan(0.02);
    await expect(page.locator('.app-header')).toBeHidden();
    await expect(page.locator('.player-stage')).toHaveCSS('position', 'sticky');
  });

  test('search: input autofocuses, results are full-width rows, inputs >=16px', async ({ page }) => {
    await mockApi(page);
    await page.goto('/search');
    const input = page.getByRole('searchbox', { name: /Search channels/ });
    await expect(input).toBeFocused();
    expect(await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    await input.fill('espn');
    const row = page.locator('.row--full').first();
    await expect(row).toBeVisible();
    const rb = (await row.boundingBox())!;
    expect(rb.width).toBeGreaterThan(390 - 40);
    expect(rb.height).toBeGreaterThanOrEqual(56);
  });

  test('series detail: season chips switch episode list', async ({ page }) => {
    await mockApi(page);
    await page.goto('/series/500');
    await expect(page.getByRole('button', { name: 'Season 2' })).toBeVisible();
    await page.getByRole('button', { name: 'Season 2' }).click();
    await expect(page.getByRole('button', { name: 'Season 2' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.episode-list .row')).toHaveCount(4);
  });
});

test.describe('AirPlay', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  // Media requests hang (never answered) so the <video> neither errors nor plays.
  async function hangMedia(page: Page) {
    await page.route('**/mock/**', () => {});
  }

  // Stubs what Safari provides: native HLS, the availability event and the picker.
  const SAFARI_STUBS = () => {
    const w = window as unknown as Record<string, unknown>;
    w.WebKitPlaybackTargetAvailabilityEvent = class {};
    w.__pickerCalls = 0;
    const proto = HTMLVideoElement.prototype as unknown as Record<string, unknown>;
    const orig = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (t: string) {
      return t === 'application/vnd.apple.mpegurl' ? 'maybe' : orig.call(this, t);
    };
    proto.webkitShowPlaybackTargetPicker = function () {
      (window as unknown as { __pickerCalls: number }).__pickerCalls++;
    };
    HTMLMediaElement.prototype.play = () => Promise.resolve();
  };

  const NO_SAFARI = () => {
    delete (window as unknown as Record<string, unknown>).WebKitPlaybackTargetAvailabilityEvent;
    HTMLMediaElement.prototype.canPlayType = () => '';
    HTMLMediaElement.prototype.play = () => Promise.resolve();
  };

  function fireAvailability(page: Page, availability: string) {
    return page.evaluate((a) => {
      const ev = new Event('webkitplaybacktargetavailabilitychanged');
      Object.assign(ev, { availability: a });
      document.querySelector('video')!.dispatchEvent(ev);
    }, availability);
  }

  test('native HLS: token asked with format hls, AirPlay button shows when available and opens the picker', async ({ page }) => {
    await page.addInitScript(SAFARI_STUBS);
    await hangMedia(page);
    const st = await mockApi(page);
    await page.goto('/player/live/101');
    await expect(page.locator('.player-status:has-text("Elite")')).toBeVisible();
    expect(st.tokenBodies.at(-1)).toMatchObject({ streamId: 101, type: 'live', format: 'hls' });
    await expect(page.locator('video')).toHaveAttribute('x-webkit-airplay', 'allow');
    await expect(page.locator('video')).not.toHaveAttribute('disableremoteplayback');

    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.src)).toMatch(/\/mock\/hls\/live\.m3u8\?token=t$/);
    await expect(page.getByRole('button', { name: 'AirPlay' })).toHaveCount(0); // not available yet
    await fireAvailability(page, 'available');
    const btn = page.getByRole('button', { name: 'AirPlay' });
    await expect(btn).toBeVisible();
    const box = (await btn.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await btn.click();
    expect(await page.evaluate(() => (window as unknown as { __pickerCalls: number }).__pickerCalls)).toBe(1);

    // Casting: "Playing on TV" state.
    await page.evaluate(() => {
      const v = document.querySelector('video')!;
      Object.defineProperty(v, 'webkitCurrentPlaybackTargetIsWireless', { value: true, configurable: true });
      v.dispatchEvent(new Event('webkitcurrentplaybacktargetiswirelesschanged'));
    });
    await expect(page.getByText('Playing on TV')).toBeVisible();
    await expect(btn).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(400);
    await shot(page, 'player-airplay-390x844', false);

    await fireAvailability(page, 'not-available');
    await expect(page.getByRole('button', { name: 'AirPlay' })).toHaveCount(0);
  });

  test('without WebKit AirPlay / native HLS: no AirPlay button, plain stream token', async ({ page }) => {
    await page.addInitScript(NO_SAFARI);
    await hangMedia(page);
    const st = await mockApi(page);
    await page.goto('/player/live/101');
    await expect(page.locator('.player-status:has-text("Elite")')).toBeVisible();
    expect(st.tokenBodies.at(-1)).not.toHaveProperty('format');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Fullscreen' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'AirPlay' })).toHaveCount(0);
  });

  test('series episode: MP4 src, no hls format, AirPlay button available', async ({ page }) => {
    await page.addInitScript(SAFARI_STUBS);
    await hangMedia(page);
    const st = await mockApi(page);
    await page.goto('/player/series/12?ext=mp4&name=Ep');
    await expect(page.locator('.player-status:has-text("Elite")')).toBeVisible();
    expect(st.tokenBodies.at(-1)).toMatchObject({ type: 'series' });
    expect(st.tokenBodies.at(-1)).not.toHaveProperty('format');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.src)).toMatch(/\/mock\/ep\.mp4$/);
    await fireAvailability(page, 'available');
    await expect(page.getByRole('button', { name: 'AirPlay' })).toBeVisible();
  });
});

test.describe('desktop 1280', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const r of ROUTES) {
    test(`renders without overflow: ${r.name}`, async ({ page }) => {
      await mockApi(page);
      await page.goto(r.path);
      await expect(page.locator(r.ready).first()).toBeVisible();
      await settle(page);
      const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      expect(sw).toBeLessThanOrEqual(iw);
      await expect(page.locator('.tabbar')).toBeHidden();
      await shot(page, `${r.name}-1280x800`);
    });
  }

  test('header tabs + account panel work on desktop', async ({ page }) => {
    const st = await mockApi(page, { selected: 'legacy' });
    await page.goto('/');
    await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
    await page.getByRole('button', { name: 'Account' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toBeVisible();
    await page.waitForTimeout(700);
    await shot(page, 'account-panel-1280x800', false);
    await dlg.getByRole('radio', { name: /Elite/ }).click();
    await expect.poll(() => st.puts).toEqual(['elite']);
  });
});

test.describe('player loading indicator', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const LOGO = logo('CNN');

  test('shows "Connecting" with the channel logo while the stream link is fetched', async ({ page }) => {
    await mockApi(page);
    // Hold the token request so the pre-player state is observable.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route('**/api/stream-token', async (route) => {
      await held;
      await route.fallback();
    });
    await page.goto(`/player/live/101?logo=${encodeURIComponent(LOGO)}`);
    const loading = page.locator('.video-wrap .stream-loading');
    await expect(loading).toBeVisible();
    await expect(loading).toHaveText(/Connecting/);
    await expect(loading.locator('img')).toHaveAttribute('src', LOGO);
    await shot(page, 'player-connecting-390x844', false);
    release();
    await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
    await expect(loading).toHaveCount(0);
  });

  test('shows "Tuning in" after tapping play until the first frame', async ({ page }) => {
    await mockApi(page);
    await page.route('**/mock/**', () => {}); // stream never delivers a frame
    await page.goto(`/player/live/101?logo=${encodeURIComponent(LOGO)}`);
    await page.getByRole('button', { name: 'Play' }).click();
    const loading = page.locator('.video-wrap .stream-loading');
    await expect(loading).toBeVisible();
    await expect(loading).toHaveText(/Tuning in/);
    await shot(page, 'player-tuning-in-390x844', false);
    // Controls stay usable on top of the overlay.
    await expect(page.getByRole('button', { name: 'Fullscreen' })).toBeVisible();
  });

  test('a stall after playback started shows a delayed "Buffering"', async ({ page }) => {
    await mockApi(page);
    await page.route('**/mock/**', () => {});
    await page.goto('/player/live/101');
    await page.getByRole('button', { name: 'Play' }).click();
    const video = page.locator('video');
    await video.dispatchEvent('playing');
    await expect(page.locator('.stream-loading')).toHaveCount(0);
    await video.dispatchEvent('waiting');
    const loading = page.locator('.stream-loading.is-delayed');
    await expect(loading).toHaveText(/Buffering/);
    await expect(loading).toHaveCSS('opacity', '1');
    await video.dispatchEvent('playing');
    await expect(page.locator('.stream-loading')).toHaveCount(0);
  });
});

import { join } from 'node:path';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { streamProxyPlugin, ConnectionTracker, createHlsManager } from '@stream/proxy';
import { loadConfig } from './config.js';
import { requireSession, requireAdmin } from './lib/authGuard.js';
import { authRoutes } from './routes/auth.js';
import { catalogRoutes } from './routes/catalog.js';
import { streamRoutes } from './routes/stream.js';
import { adminRoutes } from './routes/admin.js';
import { watchHistoryRoutes } from './routes/watchHistory.js';
import { providerRoutes } from './routes/providers.js';
import { leaseRoutes } from './routes/leases.js';
import { ProviderRegistry } from './services/providerRegistry.js';
import { UserStore } from './services/users.js';
import { GameMappingStore } from './services/gameMappings.js';
import { WatchHistoryStore } from './services/watchHistory.js';

const config = loadConfig();
const fastify = Fastify({
  logger: {
    // Stream tokens are bearer credentials carried in the query string
    // (/stream/live?token=...) — never write query strings to the logs.
    serializers: {
      req(req) {
        return { method: req.method, url: (req.url ?? '').split('?')[0], remoteAddress: req.ip };
      },
    },
  },
});

await fastify.register(cors, {
  origin: config.nodeEnv === 'production' ? false : true,
  credentials: true,
});
await fastify.register(cookie);

fastify.get('/healthz', async () => ({ status: 'ok' }));

const users = new UserStore();
const mappings = new GameMappingStore();
const watchHistory = new WatchHistoryStore();
// The one connection count per provider for the whole deployment: shared by the
// token-issuing API, the in-process proxy, and (via /api/lease/*) homelab nodes.
const tracker = new ConnectionTracker();
// ffmpeg is detected once; HLS routes answer 503 hls_unavailable without it.
const hls = await createHlsManager(config.providers, (m) => fastify.log.warn(m));
const registry = new ProviderRegistry(config, mappings);

// --- Auth (public: /api/login, /api/logout) ---------------------------------
await authRoutes(fastify, config, users);

// --- Lease coordinator for homelab proxy nodes (own bearer auth, not session-gated) ---
if (config.streamMode === 'homelab') await leaseRoutes(fastify, config, tracker);

// --- Session-gated API routes -----------------------------------------------
await fastify.register(async (instance) => {
  instance.addHook('preHandler', requireSession(config.sessionSigningKey, users, (requested) => registry.resolveId(requested)));
  instance.get('/api/session', async (req) => ({ ok: true, user: req.user }));
  await catalogRoutes(instance, registry);
  await providerRoutes(instance, config, users, tracker, hls);
  await streamRoutes(instance, config, tracker, hls);
  await watchHistoryRoutes(instance, watchHistory);

  // Admin-only sub-group — same session requirement plus a role check.
  await instance.register(async (admin) => {
    admin.addHook('preHandler', requireAdmin);
    await adminRoutes(admin, users, mappings, registry);
  });
});

// --- Stream proxy (public route, but gated by its own short-lived token) ---
// Mounted here for STREAM_MODE=cloudrun; in STREAM_MODE=homelab the player
// is issued a homelab URL instead and this still serves as the fallback.
await fastify.register(streamProxyPlugin, {
  providers: config.providers,
  hmacKey: config.streamTokenHmacKey,
  tracker,
  userAgent: config.userAgent,
  hls,
});

// --- Static frontend (built React app) + SPA fallback -----------------------
const webDist = join(import.meta.dirname, '..', '..', 'web', 'dist');
await fastify.register(fastifyStatic, { root: webDist });
fastify.setNotFoundHandler(async (req, reply) => {
  // "/stream/" (trailing slash) only — the video-proxy routes are always
  // /stream/live, /stream/vod, /stream/series, never a bare "/stream". The
  // frontend's own page route IS "/stream" (the on-demand browse page), so
  // a prefix check without the slash would 404 that page's SPA fallback.
  if (req.raw.url?.startsWith('/api') || req.raw.url?.startsWith('/stream/')) {
    return reply.status(404).send({ error: 'not_found' });
  }
  return reply.sendFile('index.html', webDist);
});

// --- Start listening first; the catalog populates in the background so a --
// --- slow/large upstream fetch never delays Cloud Run's startup probe. -----
try {
  await fastify.listen({ port: config.port, host: config.host });
  fastify.log.info(`Stream API listening on http://${config.host}:${config.port} (mode: ${config.streamMode}, homelab nodes: ${config.homelabProxyUrls.length})`);
} catch (err) {
  fastify.log.error(err);
  process.exit(1);
}

// Providers refresh strictly one after another (never concurrently) to cap peak memory.
const logErr = (err: unknown) => fastify.log.error({ msg: (err as Error)?.message }, 'catalog refresh failed');
registry.bootstrap(logErr).catch(logErr);
setInterval(() => registry.refreshAllFull(logErr).catch(logErr), config.catalogRefreshMs);
setInterval(() => registry.refreshSportsOnly().catch(logErr), config.sportsRefreshMs);

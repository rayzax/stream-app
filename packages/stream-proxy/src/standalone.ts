// Standalone entrypoint used by the homelab Docker image. Cloud Run runs
// this same proxy logic mounted inside apps/api instead (see apps/api/src/index.ts).
import Fastify from 'fastify';
import { streamProxyPlugin } from './proxy.js';
import { ConnectionTracker } from './connectionTracker.js';
import { parseProvidersFromEnv } from './providers.js';
import { resolveUserAgent } from './xtreamUpstream.js';
import { createHlsManager } from './hlsSessions.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`Missing required env var: ${name}`);
    process.exit(1);
  }
  return value;
}

let providers;
try {
  providers = parseProvidersFromEnv(process.env);
} catch (err) {
  // Messages from the parser never contain credential values.
  console.error((err as Error).message);
  process.exit(1);
}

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

fastify.get('/healthz', async () => ({ status: 'ok' }));

// Connection limits are per-process: this tracker knows nothing about
// streams served by Cloud Run (see homelab/README.md).
await fastify.register(streamProxyPlugin, {
  providers,
  hmacKey: requireEnv('STREAM_TOKEN_HMAC_KEY'),
  tracker: new ConnectionTracker(),
  userAgent: resolveUserAgent(process.env),
  hls: await createHlsManager(providers, (m) => fastify.log.warn(m)),
});

const port = Number(process.env.PORT ?? 8181);
fastify.listen({ port, host: '0.0.0.0' }, (err, address) => {
  if (err) {
    fastify.log.error(err);
    process.exit(1);
  }
  fastify.log.info(`homelab stream proxy listening on ${address}`);
});

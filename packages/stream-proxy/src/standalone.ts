// Standalone entrypoint used by the homelab Docker image. Cloud Run runs
// this same proxy logic mounted inside apps/api instead (see apps/api/src/index.ts).
import Fastify from 'fastify';
import { streamProxyPlugin } from './proxy.js';
import { ConnectionTracker, type LeaseTracker } from './connectionTracker.js';
import { RemoteLeaseTracker } from './remoteLeaseTracker.js';
import { parseProvidersFromEnv } from './providers.js';
import { resolveUserAgent } from './xtreamUpstream.js';
import { createHlsManager } from './hlsSessions.js';
import { assertSigningKey } from './tokens.js';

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

let hmacKey: string;
try {
  hmacKey = assertSigningKey('STREAM_TOKEN_HMAC_KEY', process.env.STREAM_TOKEN_HMAC_KEY);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

// Connection limits: with COORDINATOR_URL set (the normal setup) every slot is
// claimed from the API's tracker, so Cloud Run and every homelab node share one
// count per provider. Without it this node counts on its own and can push the
// provider past its real limit while another path is also streaming.
let tracker: LeaseTracker;
let remote: RemoteLeaseTracker | null = null;
const coordinatorUrl = process.env.COORDINATOR_URL?.trim();
if (coordinatorUrl) {
  try {
    remote = new RemoteLeaseTracker({
      coordinatorUrl,
      hmacKey,
      nodeId: requireEnv('NODE_ID'),
      log: (m) => fastify.log.warn(m),
    });
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
  remote.start();
  fastify.addHook('onClose', async () => remote?.stop());
  tracker = remote;
} else {
  fastify.log.warn('COORDINATOR_URL is not set: connection limits are counted by this node alone');
  tracker = new ConnectionTracker();
}

// The API health-checks this before sending a viewer here. Unhealthy while the
// coordinator is unreachable, so viewers go to the next node or to Cloud Run
// instead of getting coordinator_unavailable errors.
fastify.get('/healthz', async (_req, reply) => {
  if (remote && !remote.coordinatorReachable) return reply.status(503).send({ status: 'coordinator_unreachable' });
  return { status: 'ok' };
});

await fastify.register(streamProxyPlugin, {
  providers,
  hmacKey,
  tracker,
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

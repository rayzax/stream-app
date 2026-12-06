import type { FastifyInstance } from 'fastify';
import type { ConnectionTracker, HlsSessionManager } from '@stream/proxy';
import type { AppConfig } from '../config.js';
import type { UserStore } from '../services/users.js';

export async function providerRoutes(
  fastify: FastifyInstance,
  config: AppConfig,
  users: UserStore,
  tracker: ConnectionTracker,
  hls: HlsSessionManager,
): Promise<void> {
  // SECURITY: only id/name/capacity are ever exposed — never server/username/password.
  fastify.get('/api/providers', async (req) => {
    return {
      // True when ffmpeg is installed and live HLS (AirPlay) can be served.
      hlsAvailable: hls.available,
      providers: config.providers.map((p) => {
        const activeConnections = tracker.activeCount(p.id);
        return {
          id: p.id,
          name: p.name,
          maxConnections: p.maxConnections,
          activeConnections,
          available: activeConnections < p.maxConnections,
        };
      }),
      selected: req.user!.providerId,
    };
  });

  // Users can only change their OWN selection: the target is the session's user id, never a body field.
  fastify.put<{ Body: { providerId?: unknown } }>('/api/me/provider', async (req, reply) => {
    const providerId = req.body?.providerId;
    if (typeof providerId !== 'string' || !config.providers.some((p) => p.id === providerId)) {
      return reply.status(400).send({ error: 'unknown_provider' });
    }
    await users.setProvider(req.user!.id, providerId);
    return { selected: providerId };
  });
}

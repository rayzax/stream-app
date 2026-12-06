import type { FastifyInstance, FastifyRequest } from 'fastify';
import { issueStreamToken, type ConnectionTracker } from '@stream/proxy';
import type { AppConfig } from '../config.js';

async function homelabHealthy(homelabProxyUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${homelabProxyUrl.replace(/\/+$/, '')}/healthz`, { signal: AbortSignal.timeout(2_000) });
    return res.ok;
  } catch {
    return false;
  }
}

type TokenBody = { streamId: number; type: 'live' | 'series'; ext?: string };

export async function streamRoutes(fastify: FastifyInstance, config: AppConfig, tracker: ConnectionTracker): Promise<void> {
  fastify.post<{ Body: TokenBody }>('/api/stream-token', async (req: FastifyRequest<{ Body: TokenBody }>, reply) => {
    const { streamId, type, ext } = req.body ?? {};
    if (
      !Number.isSafeInteger(streamId) ||
      streamId <= 0 ||
      (type !== 'live' && type !== 'series') ||
      (ext !== undefined && (typeof ext !== 'string' || !/^[a-z0-9]{1,8}$/i.test(ext)))
    ) {
      return reply.status(400).send({ error: 'invalid_request' });
    }

    const providerId = req.user!.providerId;
    const provider = config.providers.find((p) => p.id === providerId)!;

    // Account-wide capacity check (the user's own current stream is replaced, not double counted).
    // The proxy re-checks at connect time to close the race.
    if (!tracker.canAdmit(providerId, req.sessionId!, provider.maxConnections)) {
      const alternatives = config.providers
        .filter((p) => p.id !== providerId && tracker.canAdmit(p.id, req.sessionId!, p.maxConnections))
        .map((p) => p.id);
      return reply.status(429).send({ error: 'provider_busy', providerId, alternatives });
    }

    const token = issueStreamToken(
      { sid: String(streamId), t: type, ext, sess: req.sessionId!, p: providerId },
      config.streamTokenHmacKey,
    );

    let via: 'homelab' | 'cloud' = 'cloud';
    let baseUrl = '';
    if (config.streamMode === 'homelab' && config.homelabProxyUrl) {
      if (await homelabHealthy(config.homelabProxyUrl)) {
        via = 'homelab';
        baseUrl = config.homelabProxyUrl.replace(/\/+$/, '');
      }
    }

    const path = `/stream/${type}?token=${token}`;
    return { url: `${baseUrl}${path}`, via, expiresInSeconds: 6 * 60 * 60 };
  });
}

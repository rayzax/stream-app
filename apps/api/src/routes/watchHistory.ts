import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WatchHistoryStore } from '../services/watchHistory.js';

interface RecordBody {
  streamId: number;
  type: 'series';
  name: string;
  logo: string;
  playStreamId: number;
  ext: string;
}

export async function watchHistoryRoutes(fastify: FastifyInstance, store: WatchHistoryStore): Promise<void> {
  fastify.post<{ Body: RecordBody }>('/api/watch-history', async (req: FastifyRequest<{ Body: RecordBody }>, reply) => {
    const { streamId, type, name, logo, playStreamId, ext } = req.body ?? {};
    if (
      !Number.isSafeInteger(streamId) ||
      streamId <= 0 ||
      type !== 'series' ||
      typeof name !== 'string' ||
      !name ||
      name.length > 300 ||
      !Number.isSafeInteger(playStreamId) ||
      playStreamId <= 0 ||
      typeof ext !== 'string' ||
      !/^[a-z0-9]{1,8}$/i.test(ext) ||
      (logo !== undefined && (typeof logo !== 'string' || logo.length > 2000))
    ) {
      return reply.status(400).send({ error: 'invalid_request' });
    }
    await store.record(req.user!.id, { providerId: req.user!.providerId, streamId, type, name, logo: logo ?? '', playStreamId, ext });
    return { ok: true };
  });

  fastify.get('/api/watch-history', async (req) => {
    const items = await store.list(req.user!.id, req.user!.providerId);
    return { items };
  });
}

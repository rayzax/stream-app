import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ProviderRegistry } from '../services/providerRegistry.js';

export async function catalogRoutes(fastify: FastifyInstance, registry: ProviderRegistry): Promise<void> {
  // Every catalog read is scoped to the requesting user's effective provider.
  const cacheOf = (req: FastifyRequest) => registry.cacheFor(req.user!.providerId);

  fastify.get('/api/sports', async (req) => {
    const cache = cacheOf(req);
    return { leagues: cache.sportsNow(), lastRefreshed: cache.lastRefreshedAt };
  });

  fastify.get('/api/tv', async (req) => {
    const cache = cacheOf(req);
    const categories = cache.categoriesTv().map((c) => ({
      categoryId: c.category_id,
      categoryName: c.category_name,
      channels: cache.channelsForCategory(c.category_id),
    }));
    return { categories };
  });

  fastify.get('/api/tv/guide', async (req) => {
    const cache = cacheOf(req);
    return { channels: cache.channelsForGuide() };
  });

  fastify.get('/api/series', async (req) => {
    const cache = cacheOf(req);
    const categories = cache.categoriesSeries().map((c) => ({
      categoryId: c.category_id,
      categoryName: c.category_name,
      series: cache.seriesForCategory(c.category_id),
    }));
    return { categories };
  });

  fastify.get<{ Params: { id: string } }>('/api/series/:id', async (req, reply) => {
    const seriesId = Number(req.params.id);
    if (!Number.isSafeInteger(seriesId) || seriesId <= 0) return reply.status(400).send({ error: 'invalid_id' });
    const cache = cacheOf(req);
    try {
      return await cache.seriesDetails(seriesId);
    } catch {
      return reply.status(502).send({ error: 'upstream_error' });
    }
  });

  fastify.get<{ Querystring: { q?: string } }>('/api/search', async (req) => {
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : '';
    const results = cacheOf(req).search(q);
    return {
      live: results.filter((r) => r.type === 'live'),
      series: results.filter((r) => r.type === 'series'),
    };
  });
}

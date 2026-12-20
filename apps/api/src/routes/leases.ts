// Lease coordinator for homelab proxy nodes. The API's ConnectionTracker is the
// single count per provider for the whole deployment; homelab nodes claim,
// heartbeat and release their slots here (see @stream/proxy remoteLeaseTracker).
//
// Not session-gated: callers are proxy nodes, authenticated with a bearer token
// derived from the stream-token HMAC key both sides already hold.

import type { FastifyInstance } from 'fastify';
import { checkLeaseAuth, NODE_ID_PATTERN, type ConnectionTracker, type RemoteLeaseReport } from '@stream/proxy';
import type { AppConfig } from '../config.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEY = /^[a-z]{1,8}:[0-9]{1,12}$/; // e.g. live:123, series:9, hls:123
const MAX_LEASES_PER_HEARTBEAT = 64;

function isNode(v: unknown): v is string {
  return typeof v === 'string' && NODE_ID_PATTERN.test(v);
}

function parseReport(v: unknown, providerIds: Set<string>): RemoteLeaseReport | null {
  if (!v || typeof v !== 'object') return null;
  const { leaseId, providerId, sessionId, key } = v as Record<string, unknown>;
  if (typeof leaseId !== 'string' || !UUID.test(leaseId)) return null;
  if (typeof providerId !== 'string' || !providerIds.has(providerId)) return null;
  if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 128) return null;
  if (typeof key !== 'string' || !KEY.test(key)) return null;
  return { leaseId, providerId, sessionId, key };
}

export async function leaseRoutes(fastify: FastifyInstance, config: AppConfig, tracker: ConnectionTracker): Promise<void> {
  const providerIds = new Set(config.providers.map((p) => p.id));
  const maxFor = (providerId: string) => config.providers.find((p) => p.id === providerId)!.maxConnections;

  await fastify.register(async (scope) => {
    scope.addHook('onRequest', async (req, reply) => {
      if (!checkLeaseAuth(req.headers.authorization, config.streamTokenHmacKey)) {
        return reply.status(401).send({ error: 'unauthorized' });
      }
    });

    scope.post('/api/lease/acquire', async (req, reply) => {
      const body = req.body as Record<string, unknown> | undefined;
      const report = parseReport(body, providerIds);
      if (!report || !isNode(body?.node)) return reply.status(400).send({ error: 'invalid_request' });
      if (!tracker.acquireRemote(body.node, report, maxFor(report.providerId))) {
        return reply.status(429).send({ error: 'provider_busy', providerId: report.providerId });
      }
      return { ok: true };
    });

    scope.post('/api/lease/heartbeat', async (req, reply) => {
      const body = req.body as Record<string, unknown> | undefined;
      const raw = body?.leases;
      if (!isNode(body?.node) || !Array.isArray(raw) || raw.length > MAX_LEASES_PER_HEARTBEAT) {
        return reply.status(400).send({ error: 'invalid_request' });
      }
      const reports: RemoteLeaseReport[] = [];
      const revoked: string[] = [];
      for (const item of raw) {
        const r = parseReport(item, providerIds);
        if (r) reports.push(r);
        // A lease naming a provider this API no longer has can't be counted: end it.
        else if (item && typeof (item as { leaseId?: unknown }).leaseId === 'string') revoked.push((item as { leaseId: string }).leaseId);
      }
      return { revoked: [...revoked, ...tracker.heartbeat(body.node, reports)] };
    });

    scope.post('/api/lease/release', async (req, reply) => {
      const body = req.body as Record<string, unknown> | undefined;
      if (!isNode(body?.node) || typeof body.leaseId !== 'string' || !UUID.test(body.leaseId)) {
        return reply.status(400).send({ error: 'invalid_request' });
      }
      tracker.releaseRemote(body.node, body.leaseId);
      return { ok: true };
    });
  });
}

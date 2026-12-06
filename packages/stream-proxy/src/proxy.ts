import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { verifyStreamToken, type StreamTokenPayload, type StreamType } from './tokens.js';
import { liveUpstreamUrl, seriesUpstreamUrl, DEFAULT_USER_AGENT, type XtreamCreds } from './xtreamUpstream.js';
import { ConnectionTracker, type Lease } from './connectionTracker.js';
import { LEGACY_PROVIDER_ID } from './providers.js';

export interface ProxyProvider extends XtreamCreds {
  id: string;
  maxConnections: number;
}

export interface StreamProxyOptions {
  providers: ProxyProvider[];
  hmacKey: string;
  /** Shared with the API's /api/stream-token so both see the same counts. */
  tracker: ConnectionTracker;
  /** Sent on every upstream request (default: VLC-style UA). */
  userAgent?: string;
}

/** Streams the upstream response straight through — used for both continuous live TS and VOD files. */
function proxyBinary(upstreamRes: Response, reply: FastifyReply): FastifyReply {
  reply.status(upstreamRes.status);
  for (const header of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const value = upstreamRes.headers.get(header);
    if (value) reply.header(header, value);
  }
  reply.header('cache-control', 'no-store');
  if (!upstreamRes.body) {
    return reply.send();
  }
  // Must return the reply from the (async) handler, or Fastify ends the response early.
  return reply.send(upstreamRes.body as unknown as NodeJS.ReadableStream);
}

export async function streamProxyPlugin(fastify: FastifyInstance, opts: StreamProxyOptions): Promise<void> {
  const { hmacKey, tracker } = opts;
  const userAgent = opts.userAgent ?? DEFAULT_USER_AGENT;
  const providers = new Map(opts.providers.map((p) => [p.id, p]));

  // Verifies the token and resolves the provider it names. Tokens without
  // `p` predate multi-provider support and map to the legacy 'primary'.
  function authorize(
    token: unknown,
    type: StreamType,
  ): { payload: StreamTokenPayload; provider: ProxyProvider } | null {
    if (typeof token !== 'string' || !token) return null;
    const verified = verifyStreamToken(token, hmacKey);
    if (!verified.ok || verified.payload.t !== type) return null;
    const provider = providers.get(verified.payload.p ?? LEGACY_PROVIDER_ID);
    if (!provider) return null;
    return { payload: verified.payload, provider };
  }

  // Acquire a connection slot; replies 429 (and returns null) when the
  // provider is at capacity. The lease is released on EVERY exit path: the
  // response closing (client abort, completion, upstream stream error) is
  // covered by reply.raw 'close'; failures before streaming release directly.
  function claim(req: FastifyRequest, reply: FastifyReply, provider: ProxyProvider, sess: string, key: string): Lease | null {
    const lease = tracker.acquire(provider.id, sess, key, provider.maxConnections);
    if (!lease) {
      reply.status(429).send({ error: 'provider_busy', providerId: provider.id });
      return null;
    }
    reply.raw.once('close', () => lease.release());
    return lease;
  }

  // Continuous raw MPEG-TS passthrough (see xtreamUpstream.ts for why this
  // isn't real HLS). fetch() follows the upstream's 302 to the actual
  // stream automatically.
  fastify.get<{ Querystring: { token?: string } }>('/stream/live', async (req, reply) => {
    const auth = authorize(req.query.token, 'live');
    if (!auth) return reply.status(401).send({ error: 'invalid_token' });
    const { sid, sess } = auth.payload;
    const lease = claim(req, reply, auth.provider, sess, `live:${sid}`);
    if (!lease) return reply;

    let upstreamRes: Response;
    try {
      upstreamRes = await fetch(liveUpstreamUrl(auth.provider, sid), { signal: lease.signal, headers: { 'user-agent': userAgent } });
    } catch {
      lease.release();
      return reply.status(502).send({ error: 'upstream_unreachable' });
    }
    if (!upstreamRes.ok) {
      lease.release();
      void upstreamRes.body?.cancel().catch(() => {});
      return reply.status(502).send({ error: 'upstream_error', status: upstreamRes.status });
    }
    return proxyBinary(upstreamRes, reply);
  });

  fastify.get<{ Querystring: { token?: string } }>('/stream/series', async (req, reply) => {
    const auth = authorize(req.query.token, 'series');
    if (!auth) return reply.status(401).send({ error: 'invalid_token' });
    const { sid, ext, sess } = auth.payload;
    const lease = claim(req, reply, auth.provider, sess, `series:${sid}`);
    if (!lease) return reply;

    let upstreamRes: Response;
    try {
      upstreamRes = await fetch(seriesUpstreamUrl(auth.provider, sid, ext ?? 'mp4'), {
        signal: lease.signal,
        headers: {
          'user-agent': userAgent,
          ...(req.headers.range ? { range: req.headers.range as string } : {}),
        },
      });
    } catch {
      lease.release();
      return reply.status(502).send({ error: 'upstream_unreachable' });
    }
    if (!upstreamRes.ok && upstreamRes.status !== 206) {
      lease.release();
      void upstreamRes.body?.cancel().catch(() => {});
      return reply.status(502).send({ error: 'upstream_error', status: upstreamRes.status });
    }
    return proxyBinary(upstreamRes, reply);
  });
}

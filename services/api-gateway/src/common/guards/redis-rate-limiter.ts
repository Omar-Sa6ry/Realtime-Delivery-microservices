import { RedisService } from '@bts-soft/cache';

export interface RateLimitConfig {
  limit: number;
  windowMs: number;
  keyPrefix?: string;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetMs: number;
}

interface MemoryBucket {
  count: number;
  expiresAt: number;
}

const HEALTH_PATH_RE = /^\/(?:health(?:\/(?:live|ready))?|metrics|favicon\.ico)$/;

/** Extracts a Redis client regardless of `@bts-soft/cache` wrapper shape. */
function resolveRedisClient(redisService?: RedisService): any {
  if (!redisService) return undefined;
  const candidate =
    typeof (redisService as any).getClient === 'function'
      ? (redisService as any).getClient()
      : ((redisService as any).client ??
        (redisService as any).redis ??
        redisService);
  return typeof candidate?.incr === 'function' ? candidate : undefined;
}

export function resolveRateLimitConfig(): RateLimitConfig {
  const parsedLimit = Number(process.env.RATE_LIMIT_LIMIT);
  const parsedWindow = Number(process.env.RATE_LIMIT_WINDOW_MS);
  return {
    limit:
      Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 100,
    windowMs:
      Number.isFinite(parsedWindow) && parsedWindow > 0
        ? parsedWindow
        : 60_000,
    keyPrefix: 'gateway:rl:',
  };
}

export function shouldSkipRateLimit(req: any): boolean {
  const url = String(req?.originalUrl ?? req?.url ?? '').split('?')[0];
  if (HEALTH_PATH_RE.test(url)) return true;

  if (req?.body?.query && typeof req.body.query === 'string') {
    const query = req.body.query;
    const isIntrospection =
      req.body.operationName === 'IntrospectionQuery' ||
      (/\b__schema\b/.test(query) && !/\bmutation\b/i.test(query));
    if (isIntrospection) return true;
  }
  return false;
}

export function extractRateLimitKey(req: any): string {
  const userId = req?.user?.userId ?? req?.user?.id;
  if (userId) return `user:${userId}`;

  const forwarded = req?.headers?.['x-forwarded-for'];
  const firstForwarded = Array.isArray(forwarded)
    ? forwarded[0]
    : typeof forwarded === 'string'
      ? forwarded.split(',')[0]?.trim()
      : undefined;
  const ip = firstForwarded || req?.ip || req?.socket?.remoteAddress || 'anon';
  return `ip:${ip}`;
}

/**
 * Shared Redis-backed fixed-window rate limiter with automatic in-memory fallback
 * when Redis is unavailable. Replaces `@bts-soft/validation@1.2.1`, whose
 * `RateLimiter` ignores `config.store` and never protects Apollo `/graphql`.
 */
export class GatewayRateLimiter {
  private readonly memoryBuckets = new Map<string, MemoryBucket>();

  constructor(
    private readonly redisService: RedisService,
    private readonly config: RateLimitConfig,
  ) {}

  async check(key: string): Promise<RateLimitResult> {
    const fullKey = `${this.config.keyPrefix ?? 'gateway:rl:'}${key}`;
    const client = resolveRedisClient(this.redisService);

    if (client) {
      try {
        const count = Number(await client.incr(fullKey));
        let ttlMs = this.config.windowMs;
        if (count === 1) {
          if (typeof client.pexpire === 'function') {
            await client.pexpire(fullKey, this.config.windowMs);
          } else if (typeof client.expire === 'function') {
            await client.expire(
              fullKey,
              Math.max(1, Math.ceil(this.config.windowMs / 1000)),
            );
          }
        } else if (typeof client.pttl === 'function') {
          const remainingTtl = Number(await client.pttl(fullKey));
          if (remainingTtl > 0) {
            ttlMs = remainingTtl;
          } else if (remainingTtl === -1) {
            // Self-heal keys left without a TTL if a crash occurred between INCR and PEXPIRE
            if (typeof client.pexpire === 'function') {
              await client.pexpire(fullKey, this.config.windowMs);
            } else if (typeof client.expire === 'function') {
              await client.expire(
                fullKey,
                Math.max(1, Math.ceil(this.config.windowMs / 1000)),
              );
            }
          }
        }
        return {
          allowed: count <= this.config.limit,
          remaining: Math.max(0, this.config.limit - count),
          resetMs: ttlMs,
        };
      } catch {
        // Fall through to bounded in-memory bucket so a Redis blip doesn't take down the gateway
      }
    }

    return this.checkMemory(fullKey);
  }

  private checkMemory(fullKey: string): RateLimitResult {
    const now = Date.now();
    // Opportunistically prune expired entries if map grows large
    if (this.memoryBuckets.size > 5_000) {
      for (const [k, v] of this.memoryBuckets) {
        if (v.expiresAt <= now) this.memoryBuckets.delete(k);
      }
    }

    let bucket = this.memoryBuckets.get(fullKey);
    if (!bucket || bucket.expiresAt <= now) {
      bucket = { count: 0, expiresAt: now + this.config.windowMs };
      this.memoryBuckets.set(fullKey, bucket);
    }
    bucket.count += 1;
    return {
      allowed: bucket.count <= this.config.limit,
      remaining: Math.max(0, this.config.limit - bucket.count),
      resetMs: Math.max(0, bucket.expiresAt - now),
    };
  }
}

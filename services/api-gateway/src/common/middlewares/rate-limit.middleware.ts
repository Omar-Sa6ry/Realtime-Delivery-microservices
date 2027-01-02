import { Injectable, NestMiddleware } from '@nestjs/common';
import { RedisService } from '@bts-soft/cache';
import { Request, Response, NextFunction } from 'express';
import {
  extractRateLimitKey,
  GatewayRateLimiter,
  resolveRateLimitConfig,
  shouldSkipRateLimit,
} from '../guards/redis-rate-limiter';

/**
 * Express middleware enforcing Redis-backed rate limiting across ALL routes
 * including Apollo `/graphql` (which NestJS `APP_GUARD` does not cover).
 */
@Injectable()
export class RateLimitMiddleware implements NestMiddleware {
  private readonly limiter: GatewayRateLimiter;
  private readonly limit: number;

  constructor(redisService: RedisService) {
    const config = resolveRateLimitConfig();
    this.limit = config.limit;
    this.limiter = new GatewayRateLimiter(redisService, config);
  }

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    if (shouldSkipRateLimit(req)) {
      next();
      return;
    }

    const result = await this.limiter.check(extractRateLimitKey(req));
    if (typeof res?.setHeader === 'function') {
      res.setHeader('X-RateLimit-Limit', String(this.limit));
      res.setHeader('X-RateLimit-Remaining', String(result.remaining));
      res.setHeader(
        'X-RateLimit-Reset',
        String(Math.ceil((Date.now() + Math.max(0, result.resetMs)) / 1000)),
      );
    }

    if (!result.allowed) {
      const retryAfterSec = Math.max(1, Math.ceil(result.resetMs / 1000));
      if (typeof res?.setHeader === 'function') {
        res.setHeader('Retry-After', String(retryAfterSec));
      }
      res.status(429).json({
        statusCode: 429,
        message: 'Too Many Requests',
        retryAfter: retryAfterSec,
      });
      return;
    }

    next();
  }
}

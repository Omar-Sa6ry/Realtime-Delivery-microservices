import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { GqlExecutionContext } from '@nestjs/graphql';
import { RedisService } from '@bts-soft/cache';
import {
  extractRateLimitKey,
  GatewayRateLimiter,
  resolveRateLimitConfig,
  shouldSkipRateLimit,
} from './redis-rate-limiter';

/**
 * Builds a Redis-backed rate-limiter guard (`CanActivate`) using the shared
 * `GatewayRateLimiter` helper (with in-memory fallback when Redis is unavailable).
 */
export function createRateLimiterGuard(
  redisService: RedisService,
): CanActivate {
  const limiter = new GatewayRateLimiter(
    redisService,
    resolveRateLimitConfig(),
  );

  return {
    async canActivate(context: ExecutionContext): Promise<boolean> {
      const req =
        context.getType().toString() === 'graphql'
          ? GqlExecutionContext.create(context).getContext().req
          : context.switchToHttp().getRequest();

      if (shouldSkipRateLimit(req)) return true;

      const result = await limiter.check(extractRateLimitKey(req));
      if (!result.allowed) {
        throw new HttpException(
          'Too Many Requests',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      return true;
    },
  };
}

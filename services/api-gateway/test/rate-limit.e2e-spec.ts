import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createGatewayHarness, GatewayHarness } from './support/harness';

/**
 * E2E: rate limiting on the API gateway.
 *
 * Enforced by `RateLimitMiddleware` (`GatewayRateLimiter`), which runs as
 * Express middleware across REST routes AND Apollo `/graphql` using Redis
 * (with automatic in-memory fallback when Redis is unavailable).
 *
 * Behaviour:
 *  - Probe endpoints (`/health`, `/health/live`, `/health/ready`, `/metrics`)
 *    and GraphQL introspection queries bypass rate limiting.
 *  - Keys are derived from authenticated `user:<userId>` or client IP
 *    (`x-forwarded-for` → `req.ip`).
 *  - Sets `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`,
 *    and `Retry-After` on `429`.
 *  - Uses a fixed window of `RATE_LIMIT_WINDOW_MS`.
 */
jest.setTimeout(120_000);

describe('Rate limiting (e2e)', () => {
  let app: INestApplication;
  let h: GatewayHarness;
  let seq = 0;

  const IP = () => `10.0.${Math.floor(seq / 200)}.${(seq++ % 200) + 1}`;

  beforeAll(async () => {
    h = await createGatewayHarness({
      RATE_LIMIT_LIMIT: '3',
      RATE_LIMIT_WINDOW_MS: '1000',
    });
    app = h.app;
  });

  afterAll(async () => {
    await h?.close();
  });

  it('sets X-RateLimit-* headers and counts down on every request', async () => {
    const ip = IP();
    for (let i = 0; i < 3; i++) {
      const res = await request(app.getHttpServer())
        .get('/ping')
        .set('x-forwarded-for', ip)
        .expect(200);

      expect(res.headers['x-ratelimit-limit']).toBe('3');
      expect(res.headers['x-ratelimit-remaining']).toBe(String(2 - i));
      expect(res.headers['x-ratelimit-reset']).toBeDefined();
    }
  });

  it('answers 429 with a Retry-After header once the window budget is spent', async () => {
    const ip = IP();
    for (let i = 0; i < 3; i++) {
      await request(app.getHttpServer())
        .get('/ping')
        .set('x-forwarded-for', ip)
        .expect(200);
    }

    const res = await request(app.getHttpServer())
      .get('/ping')
      .set('x-forwarded-for', ip)
      .expect(429);

    expect(res.headers['retry-after']).toBeDefined();
    expect(res.body).toMatchObject({
      statusCode: 429,
    });
    expect(res.body.message).toMatch(/too many requests|rate limit/i);
  });

  it('skips /health probe endpoints while sharing one bucket across normal routes', async () => {
    const ip = IP();
    // Health probes must never consume the client's budget.
    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer())
        .get('/health')
        .set('x-forwarded-for', ip)
        .expect(200);
    }

    await request(app.getHttpServer())
      .get('/ping')
      .set('x-forwarded-for', ip)
      .expect(200);
    await request(app.getHttpServer())
      .get('/ping')
      .set('x-forwarded-for', ip)
      .expect(200);
    await request(app.getHttpServer())
      .post('/graphql')
      .set('x-forwarded-for', ip)
      .send({ query: '{ pingForUser { statusCode success data } }' })
      .expect(200);

    // fourth non-probe request in the window → rejected
    const res = await request(app.getHttpServer())
      .get('/ping')
      .set('x-forwarded-for', ip)
      .expect(429);
    expect(res.body).toMatchObject({ statusCode: 429 });
  });

  it('keys buckets by client IP: distinct X-Forwarded-For values get independent budgets', async () => {
    const ipA = IP();
    const ipB = IP();

    await request(app.getHttpServer())
      .get('/ping')
      .set('x-forwarded-for', ipA)
      .expect(200);
    await request(app.getHttpServer())
      .get('/ping')
      .set('x-forwarded-for', ipA)
      .expect(200);

    // ipB is untouched by ipA's consumption
    await request(app.getHttpServer())
      .get('/ping')
      .set('x-forwarded-for', ipB)
      .expect(200);

    // ipA is now over its budget
    await request(app.getHttpServer())
      .get('/ping')
      .set('x-forwarded-for', ipA)
      .expect(200);
    await request(app.getHttpServer())
      .get('/ping')
      .set('x-forwarded-for', ipA)
      .expect(429);
  });

  it('recovers the budget once the fixed window has elapsed', async () => {
    const ip = IP();

    for (let i = 0; i < 3; i++) {
      await request(app.getHttpServer())
        .get('/ping')
        .set('x-forwarded-for', ip)
        .expect(200);
    }
    await request(app.getHttpServer())
      .get('/ping')
      .set('x-forwarded-for', ip)
      .expect(429);

    // RATE_LIMIT_WINDOW_MS = 1000 for this suite — wait it out.
    await new Promise((r) => setTimeout(r, 1100));

    const res = await request(app.getHttpServer())
      .get('/ping')
      .set('x-forwarded-for', ip)
      .expect(200);
    expect(res.headers['x-ratelimit-remaining']).toBe('2');
  });

  it('throttles GraphQL operations once the window budget is spent', async () => {
    const ip = IP();
    for (let i = 0; i < 3; i++) {
      const res = await request(app.getHttpServer())
        .post('/graphql')
        .set('x-forwarded-for', ip)
        .send({ query: '{ pingForUser { statusCode success data } }' })
        .expect(200);
      expect(res.body.errors).toBeUndefined();
      expect(res.body.data.pingForUser).toMatchObject({
        statusCode: 200,
        success: true,
        data: true,
      });
    }

    const blocked = await request(app.getHttpServer())
      .post('/graphql')
      .set('x-forwarded-for', ip)
      .send({ query: '{ pingForUser { statusCode success data } }' })
      .expect(429);
    expect(blocked.body).toMatchObject({ statusCode: 429 });
    expect(blocked.headers['retry-after']).toBeDefined();
  });

  it('persists rate-limit buckets in Redis', async () => {
    const ip = IP();
    for (let i = 0; i < 3; i++) {
      await request(app.getHttpServer())
        .get('/ping')
        .set('x-forwarded-for', ip)
        .expect(200);
    }
    await request(app.getHttpServer())
      .get('/ping')
      .set('x-forwarded-for', ip)
      .expect(429);

    expect(h.redis.size()).toBeGreaterThan(0);
    expect(await h.redis.exists(`gateway:rl:ip:${ip}`)).toBe(true);
  });
});

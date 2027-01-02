import { RateLimitMiddleware } from './rate-limit.middleware';

describe('RateLimitMiddleware', () => {
  const envBackup = { ...process.env };

  afterEach(() => {
    process.env = { ...envBackup };
  });

  function makeRes() {
    return {
      setHeader: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as any;
  }

  it('uses Redis incr/pexpire and allows requests under limit including /graphql', async () => {
    process.env.RATE_LIMIT_LIMIT = '5';
    process.env.RATE_LIMIT_WINDOW_MS = '60000';
    const client = {
      incr: jest.fn().mockResolvedValue(1),
      pexpire: jest.fn().mockResolvedValue(1),
      pttl: jest.fn().mockResolvedValue(59000),
    };
    const mw = new RateLimitMiddleware({ getClient: () => client } as any);
    const res = makeRes();
    const next = jest.fn();

    await mw.use(
      { originalUrl: '/graphql', headers: {}, ip: '1.2.3.4', body: { query: '{ ping }' } } as any,
      res,
      next,
    );

    expect(client.incr).toHaveBeenCalledWith('gateway:rl:ip:1.2.3.4');
    expect(client.pexpire).toHaveBeenCalledWith('gateway:rl:ip:1.2.3.4', 60000);
    expect(res.setHeader).toHaveBeenCalledWith('X-RateLimit-Remaining', '4');
    expect(next).toHaveBeenCalled();
  });

  it('blocks requests over limit with 429 and Retry-After', async () => {
    process.env.RATE_LIMIT_LIMIT = '2';
    process.env.RATE_LIMIT_WINDOW_MS = '60000';
    const client = {
      incr: jest.fn().mockResolvedValue(3),
      pexpire: jest.fn(),
      pttl: jest.fn().mockResolvedValue(12000),
    };
    const mw = new RateLimitMiddleware({ getClient: () => client } as any);
    const res = makeRes();
    const next = jest.fn();

    await mw.use(
      { originalUrl: '/graphql', headers: {}, user: { userId: 'u1' } } as any,
      res,
      next,
    );

    expect(client.incr).toHaveBeenCalledWith('gateway:rl:user:u1');
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '12');
    expect(res.status).toHaveBeenCalledWith(429);
    expect(next).not.toHaveBeenCalled();
  });

  it('falls back to in-memory limiting when Redis throws', async () => {
    process.env.RATE_LIMIT_LIMIT = '1';
    process.env.RATE_LIMIT_WINDOW_MS = '60000';
    const client = {
      incr: jest.fn().mockRejectedValue(new Error('redis down')),
    };
    const mw = new RateLimitMiddleware({ getClient: () => client } as any);
    const next = jest.fn();

    await mw.use(
      { originalUrl: '/api/orders', headers: {}, ip: '5.5.5.5' } as any,
      makeRes(),
      next,
    );
    expect(next).toHaveBeenCalledTimes(1);

    const res2 = makeRes();
    await mw.use(
      { originalUrl: '/api/orders', headers: {}, ip: '5.5.5.5' } as any,
      res2,
      next,
    );
    expect(res2.status).toHaveBeenCalledWith(429);
  });

  it('skips health endpoints and GraphQL introspection', async () => {
    process.env.RATE_LIMIT_LIMIT = '1';
    const client = { incr: jest.fn() };
    const mw = new RateLimitMiddleware({ getClient: () => client } as any);
    const next = jest.fn();

    await mw.use({ originalUrl: '/health/ready', headers: {} } as any, makeRes(), next);
    await mw.use(
      { originalUrl: '/graphql', headers: {}, body: { query: '{ __schema { types { name } } }' } } as any,
      makeRes(),
      next,
    );

    expect(client.incr).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(2);
  });

  it('self-heals Redis keys missing a TTL (pttl === -1)', async () => {
    process.env.RATE_LIMIT_LIMIT = '5';
    process.env.RATE_LIMIT_WINDOW_MS = '60000';
    const client = {
      incr: jest.fn().mockResolvedValue(2),
      pexpire: jest.fn().mockResolvedValue(1),
      pttl: jest.fn().mockResolvedValue(-1),
    };
    const mw = new RateLimitMiddleware({ getClient: () => client } as any);
    const next = jest.fn();

    await mw.use(
      { originalUrl: '/graphql', headers: {}, ip: '9.9.9.9', body: { query: '{ ping }' } } as any,
      makeRes(),
      next,
    );

    expect(client.pexpire).toHaveBeenCalledWith('gateway:rl:ip:9.9.9.9', 60000);
    expect(next).toHaveBeenCalledTimes(1);
  });
});

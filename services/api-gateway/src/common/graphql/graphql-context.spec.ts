import {
  buildGraphQLContext,
  stripUntrustedIdentityHeaders,
} from './graphql-context';

describe('stripUntrustedIdentityHeaders', () => {
  it('is a no-op when req or req.headers is undefined', () => {
    expect(() => stripUntrustedIdentityHeaders(undefined)).not.toThrow();
    expect(() => stripUntrustedIdentityHeaders({})).not.toThrow();
  });

  it('strips all client-supplied identity headers', () => {
    const req: any = {
      headers: {
        'x-user-id': 'spoofed-id',
        'x-user-role': 'ADMIN',
        'x-user-session': 'spoofed-sess',
        'x-session-id': 'spoofed-sid',
        authorization: 'Bearer keep-me',
      },
    };

    stripUntrustedIdentityHeaders(req);

    expect(req.headers['x-user-id']).toBeUndefined();
    expect(req.headers['x-user-role']).toBeUndefined();
    expect(req.headers['x-user-session']).toBeUndefined();
    expect(req.headers['x-session-id']).toBeUndefined();
    expect(req.headers.authorization).toBe('Bearer keep-me');
  });
});

describe('buildGraphQLContext', () => {
  it('returns { req, res } and strips untrusted identity headers', () => {
    const req: any = {
      headers: {
        'x-user-id': 'spoofed',
        'x-user-role': 'ADMIN',
        'x-user-session': 'spoofed-sess',
        'x-session-id': 'spoofed-sid',
      },
    };
    const res: any = { append: jest.fn() };

    const ctx = buildGraphQLContext({ req, res });

    expect(ctx).toEqual({ req, res });
    expect(req.headers['x-user-id']).toBeUndefined();
    expect(req.headers['x-user-role']).toBeUndefined();
    expect(req.headers['x-user-session']).toBeUndefined();
    expect(req.headers['x-session-id']).toBeUndefined();
    expect(req.user).toBeUndefined();
  });

  it('preserves verified req.user attached by JwtAuthGuard', () => {
    const req: any = {
      user: { userId: 'verified-1', role: 'DRIVER', sessionId: 's-1' },
      headers: {},
    };

    const ctx = buildGraphQLContext({ req });

    expect(ctx.req.user).toEqual({
      userId: 'verified-1',
      role: 'DRIVER',
      sessionId: 's-1',
    });
  });

  it('handles a missing req gracefully', () => {
    const ctx = buildGraphQLContext({} as any);

    expect(ctx.req).toBeUndefined();
    expect(ctx.res).toBeUndefined();
  });
});

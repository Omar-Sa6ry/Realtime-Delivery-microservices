import { RemoteGraphQLDataSource } from '@apollo/gateway';
import {
  willSendRequest,
  didReceiveResponse,
  buildSubgraphService,
  buildService,
} from './subgraph-service';
import { CORRELATION_ID_HEADER } from '../middlewares/correlation-id.middleware';

function fakeToken(payload: Record<string, unknown>): string {
  const header = Buffer.from(
    JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
  ).toString('base64');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64');
  return `${header}.${body}.signature`;
}

/** A request double that records header writes. */
function makeRequest() {
  const store = new Map<string, string>();
  return {
    store,
    request: {
      http: {
        headers: {
          set: (k: string, v: string) => store.set(k, v),
        },
      },
    } as any,
  };
}

describe('willSendRequest', () => {
  it('forwards x-user-id / x-user-role / x-user-session from context.req.user', () => {
    const { request, store } = makeRequest();
    willSendRequest({
      request,
      context: {
        req: {
          user: { userId: 'u1', role: 'ADMIN', sessionId: 's1' },
          headers: {},
        },
      },
    });

    expect(store.get('x-user-id')).toBe('u1');
    expect(store.get('x-user-role')).toBe('ADMIN');
    expect(store.get('x-user-session')).toBe('s1');
    expect(store.get('x-session-id')).toBe('s1');
  });

  it('forwards cookie header and synthesizes authorization from access_token cookie without decoding unverified identity', () => {
    const { request, store } = makeRequest();
    const token = fakeToken({ sub: 'cookie-u', role: 'USER', sessionId: 'cs1' });
    willSendRequest({
      request,
      context: { req: { headers: { cookie: `access_token=${token}` } } },
    });

    expect(store.has('x-user-id')).toBe(false);
    expect(store.has('x-user-role')).toBe(false);
    expect(store.has('x-session-id')).toBe(false);
    expect(store.get('authorization')).toBe(`Bearer ${token}`);
    expect(store.get('cookie')).toBe(`access_token=${token}`);
  });

  it('omits x-user-session when the user has no sessionId', () => {
    const { request, store } = makeRequest();
    willSendRequest({
      request,
      context: { req: { user: { userId: 'u1', role: 'USER' }, headers: {} } },
    });

    expect(store.has('x-user-session')).toBe(false);
  });

  it('falls back to empty strings when userId/role are missing', () => {
    const { request, store } = makeRequest();
    willSendRequest({
      request,
      context: { req: { user: {}, headers: {} } },
    });

    expect(store.get('x-user-id')).toBe('');
    expect(store.get('x-user-role')).toBe('');
  });

  it('does NOT decode an unverified Bearer token when context.req.user is absent', () => {
    const { request, store } = makeRequest();
    const token = fakeToken({
      sub: 'decoded',
      role: 'ADMIN',
      sessionId: 'ds',
    });
    willSendRequest({
      request,
      context: { req: { headers: { authorization: `Bearer ${token}` } } },
    });

    expect(store.has('x-user-id')).toBe(false);
    expect(store.has('x-user-role')).toBe(false);
    expect(store.has('x-user-session')).toBe(false);
    expect(store.get('authorization')).toBe(`Bearer ${token}`);
  });

  it('ignores a malformed token without throwing', () => {
    const { request, store } = makeRequest();

    expect(() =>
      willSendRequest({
        request,
        context: { req: { headers: { authorization: 'Bearer junk' } } },
      }),
    ).not.toThrow();
    expect(store.has('x-user-id')).toBe(false);
  });

  it('forwards the correlation id header', () => {
    const { request, store } = makeRequest();
    willSendRequest({
      request,
      context: { req: { headers: { [CORRELATION_ID_HEADER]: 'corr-1' } } },
    });

    expect(store.get(CORRELATION_ID_HEADER)).toBe('corr-1');
  });

  it('forwards the authorization header', () => {
    const { request, store } = makeRequest();
    willSendRequest({
      request,
      context: { req: { headers: { authorization: 'Bearer abc' } } },
    });

    expect(store.get('authorization')).toBe('Bearer abc');
  });

  it('propagates x-lang to both x-lang and accept-language', () => {
    const { request, store } = makeRequest();
    willSendRequest({
      request,
      context: { req: { headers: { 'x-lang': 'ar-EG' } } },
    });

    expect(store.get('x-lang')).toBe('ar-EG');
    expect(store.get('accept-language')).toBe('ar-EG');
  });

  it('falls back to accept-language when x-lang is absent', () => {
    const { request, store } = makeRequest();
    willSendRequest({
      request,
      context: { req: { headers: { 'accept-language': 'fr-FR' } } },
    });

    expect(store.get('x-lang')).toBe('fr-FR');
    expect(store.get('accept-language')).toBe('fr-FR');
  });

  it('prefers x-lang over accept-language', () => {
    const { request, store } = makeRequest();
    willSendRequest({
      request,
      context: {
        req: { headers: { 'x-lang': 'de-DE', 'accept-language': 'fr-FR' } },
      },
    });

    expect(store.get('x-lang')).toBe('de-DE');
    expect(store.get('accept-language')).toBe('de-DE');
  });

  it('sets no lang headers when neither is present', () => {
    const { request, store } = makeRequest();
    willSendRequest({ request, context: { req: { headers: {} } } });

    expect(store.has('x-lang')).toBe(false);
    expect(store.has('accept-language')).toBe(false);
  });

  it('forwards x-forwarded-for and x-real-ip headers (including arrays and req.ip fallback)', () => {
    const { request: r1, store: s1 } = makeRequest();
    willSendRequest({
      request: r1,
      context: {
        req: {
          headers: {
            'x-forwarded-for': '203.0.113.1, 10.0.0.1',
            'x-real-ip': '203.0.113.1',
          },
        },
      },
    });
    expect(s1.get('x-forwarded-for')).toBe('203.0.113.1, 10.0.0.1');
    expect(s1.get('x-real-ip')).toBe('203.0.113.1');

    const { request: r2, store: s2 } = makeRequest();
    willSendRequest({
      request: r2,
      context: {
        req: {
          headers: {
            'x-forwarded-for': ['203.0.113.2', '10.0.0.2'],
            'x-real-ip': ['203.0.113.2', '10.0.0.2'],
          },
        },
      },
    });
    expect(s2.get('x-forwarded-for')).toBe('203.0.113.2, 10.0.0.2');
    expect(s2.get('x-real-ip')).toBe('203.0.113.2');

    const { request: r3, store: s3 } = makeRequest();
    willSendRequest({
      request: r3,
      context: { req: { ip: '198.51.100.5', headers: {} } },
    });
    expect(s3.get('x-forwarded-for')).toBe('198.51.100.5');
    expect(s3.has('x-real-ip')).toBe(false);
  });

  it('handles an empty context (no req) without throwing', () => {
    const { request } = makeRequest();

    expect(() => willSendRequest({ request, context: {} })).not.toThrow();
  });
});

describe('didReceiveResponse', () => {
  it('forwards set-cookie headers via getSetCookie() when available', () => {
    const append = jest.fn();
    const response = {
      http: {
        headers: {
          getSetCookie: () => ['access_token=a; HttpOnly', 'refresh_token=b; HttpOnly'],
        },
      },
    };
    const result = didReceiveResponse({
      response,
      context: { res: { append } },
    });

    expect(result).toBe(response);
    expect(append).toHaveBeenCalledTimes(2);
    expect(append).toHaveBeenCalledWith('Set-Cookie', 'access_token=a; HttpOnly');
    expect(append).toHaveBeenCalledWith('Set-Cookie', 'refresh_token=b; HttpOnly');
  });

  it('falls back to headers.get("set-cookie") and splits multiple cookies without breaking Expires commas', () => {
    const append = jest.fn();
    const combined =
      'access_token=x; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly, refresh_token=y; Path=/; Expires=Thu, 22 Oct 2026 07:28:00 GMT; HttpOnly';
    const response = {
      http: {
        headers: { get: (k: string) => (k === 'set-cookie' ? combined : null) },
      },
    };
    didReceiveResponse({ response, context: { req: { res: { append } } } });
    expect(append).toHaveBeenCalledTimes(2);
    expect(append).toHaveBeenCalledWith(
      'Set-Cookie',
      'access_token=x; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly',
    );
    expect(append).toHaveBeenCalledWith(
      'Set-Cookie',
      'refresh_token=y; Path=/; Expires=Thu, 22 Oct 2026 07:28:00 GMT; HttpOnly',
    );
  });

  it('is a no-op when res or set-cookie headers are absent', () => {
    const append = jest.fn();
    const response = { http: { headers: { get: () => null } } };
    expect(didReceiveResponse({ response, context: { res: { append } } })).toBe(response);
    expect(append).not.toHaveBeenCalled();
    expect(didReceiveResponse({ response: {}, context: {} })).toEqual({});
  });
});

describe('buildSubgraphService', () => {
  it('returns a RemoteGraphQLDataSource bound to the subgraph url', () => {
    const ds = buildSubgraphService({ url: 'http://user-srv:4001/graphql' });

    expect(ds).toBeInstanceOf(RemoteGraphQLDataSource);
  });

  it('wires willSendRequest onto the data source', () => {
    const ds: any = buildSubgraphService({ url: 'http://x' });

    expect(typeof ds.willSendRequest).toBe('function');
  });

  it('handles an undefined url without throwing', () => {
    expect(() => buildSubgraphService({})).not.toThrow();
  });

  it('is exported as buildService (the gateway config alias)', () => {
    expect(buildService).toBe(buildSubgraphService);
  });
});

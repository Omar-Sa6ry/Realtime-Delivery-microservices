import { RemoteGraphQLDataSource } from '@apollo/gateway';
import { CORRELATION_ID_HEADER } from '../middlewares/correlation-id.middleware';
import { extractAccessToken } from '../utils/token.util';

/**
 * `willSendRequest` for a subgraph data source — forwards identity, correlation,
 * cookie, and language headers from the incoming gateway request to the subgraph.
 */
export function willSendRequest({
  request,
  context,
}: {
  request: any;
  context: any;
}): void {
  // Only forward identity headers populated by JwtAuthGuard after signature verification.
  const user = context.req?.user;
  const accessToken = extractAccessToken(context.req);

  if (user) {
    request.http.headers.set('x-user-id', user.userId || '');
    request.http.headers.set('x-user-role', user.role || '');
    if (user.sessionId) {
      request.http.headers.set('x-user-session', user.sessionId);
      request.http.headers.set('x-session-id', user.sessionId);
    }
  }
  if (context.req?.headers?.[CORRELATION_ID_HEADER]) {
    request.http.headers.set(
      CORRELATION_ID_HEADER,
      context.req.headers[CORRELATION_ID_HEADER],
    );
  }
  if (context.req?.headers?.authorization) {
    request.http.headers.set(
      'authorization',
      context.req.headers.authorization,
    );
  } else if (accessToken) {
    request.http.headers.set('authorization', `Bearer ${accessToken}`);
  }
  if (context.req?.headers?.cookie) {
    request.http.headers.set('cookie', context.req.headers.cookie);
  }
  const lang =
    context.req?.headers?.['x-lang'] ||
    context.req?.headers?.['accept-language'];
  if (lang) {
    request.http.headers.set('x-lang', lang);
    request.http.headers.set('accept-language', lang);
  }
  const forwardedFor =
    context.req?.headers?.['x-forwarded-for'] || context.req?.ip;
  if (forwardedFor) {
    request.http.headers.set(
      'x-forwarded-for',
      Array.isArray(forwardedFor) ? forwardedFor.join(', ') : forwardedFor,
    );
  }
  const realIp = context.req?.headers?.['x-real-ip'];
  if (realIp) {
    request.http.headers.set(
      'x-real-ip',
      Array.isArray(realIp) ? realIp[0] : realIp,
    );
  }
}

/** Splits a combined `Set-Cookie` header without breaking commas inside `Expires=...`. */
export function splitSetCookieHeader(raw: string): string[] {
  return raw
    .split(/,(?=\s*[^;,=\s]+=)/)
    .map((cookie) => cookie.trim())
    .filter(Boolean);
}

/**
 * `didReceiveResponse` for a subgraph data source — forwards any `Set-Cookie`
 * headers emitted by subgraphs (such as `user-service` login/register/refresh/logout)
 * back onto the gateway HTTP response so browser HttpOnly cookies work end-to-end.
 */
export function didReceiveResponse({
  response,
  context,
}: {
  response: any;
  context: any;
}): any {
  const res = context?.res ?? context?.req?.res;
  const headers = response?.http?.headers;
  if (res && typeof res.append === 'function' && headers) {
    const rawSetCookie = headers.get?.('set-cookie');
    const setCookies: string[] =
      typeof headers.getSetCookie === 'function'
        ? headers.getSetCookie()
        : rawSetCookie
          ? splitSetCookieHeader(rawSetCookie)
          : [];
    for (const cookie of setCookies) {
      res.append('Set-Cookie', cookie);
    }
  }
  return response;
}

/**
 * `buildService` for the Apollo Gateway — returns a RemoteGraphQLDataSource for
 * a subgraph URL with header-forwarding and cookie propagation wired in.
 */
export function buildSubgraphService({ url }: { url?: string }) {
  return new RemoteGraphQLDataSource({
    url,
    willSendRequest,
    didReceiveResponse,
  });
}

/** The gateway's `buildService` implementation (delegates to the helper above). */
export const buildService = buildSubgraphService;

export const ACCESS_TOKEN_COOKIE = 'access_token';
export const REFRESH_TOKEN_COOKIE = 'refresh_token';

const DEFAULT_CORS_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://localhost:3000',
  'https://delivery.test',
];

/** Parses an HTTP `Cookie` header into a decoded key/value map without external deps. */
export function parseCookieHeader(
  cookieHeader?: string,
): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;

  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

/**
 * Extracts a JWT access token from either:
 * 1. `Authorization: Bearer <token>` header (backwards-compatible with CLI/Postman clients), or
 * 2. The `access_token` HttpOnly cookie (browser SPA sessions).
 */
export function extractAccessToken(req: any): string | undefined {
  const authHeader: string | undefined = req?.headers?.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }

  const cookies = req?.cookies ?? parseCookieHeader(req?.headers?.cookie);
  const cookieToken = cookies?.[ACCESS_TOKEN_COOKIE];
  return cookieToken || undefined;
}

/** Extracts the `refresh_token` HttpOnly cookie if present. */
export function extractRefreshToken(req: any): string | undefined {
  const cookies = req?.cookies ?? parseCookieHeader(req?.headers?.cookie);
  const cookieToken = cookies?.[REFRESH_TOKEN_COOKIE];
  return cookieToken || undefined;
}

/**
 * Builds the explicit CORS origin allowlist from `CORS_ORIGINS` (comma-separated).
 * Never uses `*` because browsers reject `*` combined with `credentials: true`.
 */
export function getAllowedCorsOrigins(
  envValue: string | undefined = process.env.CORS_ORIGINS,
): string[] {
  if (!envValue) return DEFAULT_CORS_ORIGINS;
  const parsed = envValue
    .split(',')
    .map((o) => o.trim())
    .filter((o) => Boolean(o) && o !== '*');
  return parsed.length > 0 ? parsed : DEFAULT_CORS_ORIGINS;
}

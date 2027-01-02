import {
  ACCESS_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE,
  extractAccessToken,
  extractRefreshToken,
  getAllowedCorsOrigins,
  parseCookieHeader,
} from './token.util';

describe('token.util', () => {
  describe('parseCookieHeader', () => {
    it('returns an empty object when header is undefined or empty', () => {
      expect(parseCookieHeader(undefined)).toEqual({});
      expect(parseCookieHeader('')).toEqual({});
    });

    it('parses valid cookies and skips malformed entries', () => {
      expect(
        parseCookieHeader(
          `${ACCESS_TOKEN_COOKIE}=tok%201; badentry; =novalue; ${REFRESH_TOKEN_COOKIE}=ref2`,
        ),
      ).toEqual({
        [ACCESS_TOKEN_COOKIE]: 'tok 1',
        [REFRESH_TOKEN_COOKIE]: 'ref2',
      });
    });

    it('falls back to raw value when decodeURIComponent throws', () => {
      expect(parseCookieHeader('k=%E0%A4%A')).toEqual({ k: '%E0%A4%A' });
    });

    it('skips entries with empty key after trimming', () => {
      expect(parseCookieHeader('  =val; a=1')).toEqual({ a: '1' });
    });
  });

  describe('extractAccessToken', () => {
    it('prefers Bearer Authorization header over cookies', () => {
      const req = {
        headers: {
          authorization: 'Bearer from-header',
          cookie: `${ACCESS_TOKEN_COOKIE}=from-cookie`,
        },
      };
      expect(extractAccessToken(req)).toBe('from-header');
    });

    it('falls back to access_token cookie when Bearer header is absent or empty', () => {
      expect(
        extractAccessToken({
          headers: { cookie: `${ACCESS_TOKEN_COOKIE}=from-cookie` },
        }),
      ).toBe('from-cookie');
      expect(
        extractAccessToken({
          headers: {
            authorization: 'Bearer   ',
            cookie: `${ACCESS_TOKEN_COOKIE}=from-cookie`,
          },
        }),
      ).toBe('from-cookie');
    });

    it('reads from req.cookies when populated by middleware', () => {
      expect(
        extractAccessToken({
          cookies: { [ACCESS_TOKEN_COOKIE]: 'parsed-cookie' },
          headers: {},
        }),
      ).toBe('parsed-cookie');
    });

    it('returns undefined when neither header nor cookie is present', () => {
      expect(extractAccessToken(undefined)).toBeUndefined();
      expect(extractAccessToken({ headers: {} })).toBeUndefined();
    });
  });

  describe('extractRefreshToken', () => {
    it('reads refresh_token from req.cookies or Cookie header', () => {
      expect(
        extractRefreshToken({
          cookies: { [REFRESH_TOKEN_COOKIE]: 'r1' },
          headers: {},
        }),
      ).toBe('r1');
      expect(
        extractRefreshToken({
          headers: { cookie: `${REFRESH_TOKEN_COOKIE}=r2` },
        }),
      ).toBe('r2');
      expect(extractRefreshToken({ headers: {} })).toBeUndefined();
    });
  });

  describe('getAllowedCorsOrigins', () => {
    it('returns default local/test origins when env var is missing or blank', () => {
      const defaults = getAllowedCorsOrigins(undefined);
      expect(defaults).toContain('http://localhost:5173');
      expect(defaults).toContain('http://localhost:4173');
      expect(defaults).not.toContain('*');
      expect(getAllowedCorsOrigins('   ,  ')).toEqual(defaults);
      expect(getAllowedCorsOrigins('*')).toEqual(defaults);
    });

    it('parses comma-separated CORS origins and strips wildcard entries', () => {
      expect(
        getAllowedCorsOrigins(
          'https://app.example.com, *, https://admin.example.com',
        ),
      ).toEqual(['https://app.example.com', 'https://admin.example.com']);
    });
  });
});

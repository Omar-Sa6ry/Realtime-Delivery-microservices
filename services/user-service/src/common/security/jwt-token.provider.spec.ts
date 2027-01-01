import { Test, TestingModule } from '@nestjs/testing';
import {
  JwtTokenProvider,
  DEFAULT_ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  parseJwtExpireSeconds,
} from './jwt-token.provider';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { TokenPayload, TokenResult } from './jwt-token.provider';

describe('JwtTokenProvider', () => {
  let service: JwtTokenProvider;
  let jwtService: jest.Mocked<JwtService>;
  let configService: jest.Mocked<ConfigService>;

  const mockPayload: TokenPayload = {
    userId: 'user-123',
    email: 'test@example.com',
    role: 'USER',
    permissions: ['read:users'],
    sessionId: 'session-123',
  };

  const mockTokens: TokenResult = {
    accessToken: 'access-token-123',
    refreshToken: 'refresh-token-123',
    expiresIn: DEFAULT_ACCESS_TOKEN_TTL_SECONDS,
  };

  beforeEach(async () => {
    jwtService = {
      signAsync: jest.fn(),
      verifyAsync: jest.fn(),
    } as unknown as jest.Mocked<JwtService>;

    configService = {
      get: jest.fn((key: string) =>
        key === 'JWT_SECRET' ? 'test-secret' : undefined,
      ),
    } as unknown as jest.Mocked<ConfigService>;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        JwtTokenProvider,
        { provide: JwtService, useValue: jwtService },
        { provide: ConfigService, useValue: configService },
      ],
    }).compile();

    service = module.get<JwtTokenProvider>(JwtTokenProvider);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('parseJwtExpireSeconds', () => {
    it('parses duration strings, numeric values, and falls back to 36000', () => {
      expect(parseJwtExpireSeconds('36000s')).toBe(36000);
      expect(parseJwtExpireSeconds('10h')).toBe(36000);
      expect(parseJwtExpireSeconds('24h')).toBe(86400);
      expect(parseJwtExpireSeconds('30m')).toBe(1800);
      expect(parseJwtExpireSeconds('2d')).toBe(172800);
      expect(parseJwtExpireSeconds('7200')).toBe(7200);
      expect(parseJwtExpireSeconds(1800)).toBe(1800);
      expect(parseJwtExpireSeconds('0s')).toBe(36000);
      expect(parseJwtExpireSeconds('invalid')).toBe(36000);
      expect(parseJwtExpireSeconds(undefined)).toBe(36000);
    });
  });

  describe('generateTokens', () => {
    it('should generate access and refresh tokens', async () => {
      jwtService.signAsync
        .mockResolvedValueOnce('access-token-123')
        .mockResolvedValueOnce('refresh-token-123');

      const result = await service.generateTokens(mockPayload);

      expect(result).toEqual(mockTokens);
      expect(jwtService.signAsync).toHaveBeenCalledTimes(2);
    });

    it('should use JWT_SECRET and JWT_EXPIRE from config', async () => {
      configService.get.mockImplementation((key: string) => {
        if (key === 'JWT_SECRET') return 'test-secret';
        if (key === 'JWT_EXPIRE') return '24h';
        return undefined;
      });
      jwtService.signAsync
        .mockResolvedValueOnce('access-token')
        .mockResolvedValueOnce('refresh-token');

      const result = await service.generateTokens(mockPayload);

      expect(result.expiresIn).toBe(86400);
      expect(jwtService.signAsync.mock.calls[0][1]).toEqual(
        expect.objectContaining({ secret: 'test-secret', expiresIn: 86400 }),
      );
      expect(jwtService.signAsync.mock.calls[1][1]).toEqual(
        expect.objectContaining({
          secret: 'test-secret',
          expiresIn: REFRESH_TOKEN_TTL_SECONDS,
        }),
      );
    });

    it('should throw if JWT_SECRET is not configured', async () => {
      configService.get.mockReturnValue(undefined);

      await expect(service.generateTokens(mockPayload)).rejects.toThrow(
        'JWT_SECRET environment variable must be set',
      );
    });

    it('should include correct payload in access token', async () => {
      jwtService.signAsync
        .mockResolvedValueOnce('access-token')
        .mockResolvedValueOnce('refresh-token');

      await service.generateTokens(mockPayload);

      const accessTokenCall = jwtService.signAsync.mock.calls[0];
      expect(accessTokenCall[0]).toEqual(
        expect.objectContaining({
          sub: 'user-123',
          userId: 'user-123',
          email: 'test@example.com',
          role: 'USER',
          permissions: ['read:users'],
          sessionId: 'session-123',
        }),
      );
      expect(accessTokenCall[1]).toEqual(
        expect.objectContaining({
          expiresIn: DEFAULT_ACCESS_TOKEN_TTL_SECONDS,
        }),
      );
    });

    it('should include correct payload and unique jti in refresh token', async () => {
      jwtService.signAsync
        .mockResolvedValueOnce('access-token')
        .mockResolvedValueOnce('refresh-token');

      await service.generateTokens(mockPayload);

      const refreshTokenCall = jwtService.signAsync.mock.calls[1];
      expect(refreshTokenCall[0]).toEqual(
        expect.objectContaining({
          sub: 'user-123',
          userId: 'user-123',
          sessionId: 'session-123',
          jti: expect.any(String),
          type: 'refresh',
        }),
      );
      expect(refreshTokenCall[1]).toEqual(
        expect.objectContaining({ expiresIn: REFRESH_TOKEN_TTL_SECONDS }),
      );
    });
  });

  describe('verifyAccessToken', () => {
    it('should return decoded payload for valid token', async () => {
      const decoded = {
        userId: 'user-123',
        email: 'test@example.com',
        role: 'USER',
        permissions: ['read:users'],
        sessionId: 'session-123',
      };
      jwtService.verifyAsync.mockResolvedValue(decoded);

      const result = await service.verifyAccessToken('valid-token');

      expect(result).toEqual({
        userId: 'user-123',
        email: 'test@example.com',
        role: 'USER',
        permissions: ['read:users'],
        sessionId: 'session-123',
      });
      expect(jwtService.verifyAsync).toHaveBeenCalledWith('valid-token', {
        secret: 'test-secret',
      });
    });

    it('should return null for invalid token', async () => {
      jwtService.verifyAsync.mockRejectedValue(new Error('Invalid token'));

      const result = await service.verifyAccessToken('invalid-token');

      expect(result).toBeNull();
    });

    it('should throw if JWT_SECRET is not configured', async () => {
      configService.get.mockReturnValue(undefined);

      await expect(service.verifyAccessToken('token')).rejects.toThrow(
        'JWT_SECRET environment variable must be set',
      );
    });

    it('should fallback to sub if userId not present', async () => {
      jwtService.verifyAsync.mockResolvedValue({
        sub: 'user-456',
        email: 'test@example.com',
      });

      const result = await service.verifyAccessToken('token');

      expect(result?.userId).toBe('user-456');
    });
  });

  describe('verifyRefreshToken', () => {
    it('should return decoded payload for valid refresh token', async () => {
      const decoded = {
        userId: 'user-123',
        sessionId: 'session-123',
        type: 'refresh',
      };
      jwtService.verifyAsync.mockResolvedValue(decoded);

      const result = await service.verifyRefreshToken('valid-refresh-token');

      expect(result).toEqual({
        userId: 'user-123',
        email: '',
        role: '',
        permissions: [],
        sessionId: 'session-123',
      });
    });

    it('should return null if token type is not refresh', async () => {
      jwtService.verifyAsync.mockResolvedValue({ type: 'access' });

      const result = await service.verifyRefreshToken('access-token');

      expect(result).toBeNull();
    });

    it('should return null for invalid token', async () => {
      jwtService.verifyAsync.mockRejectedValue(new Error('Invalid token'));

      const result = await service.verifyRefreshToken('invalid-token');

      expect(result).toBeNull();
    });

    it('should throw if JWT_SECRET is not configured', async () => {
      configService.get.mockReturnValue(undefined);

      await expect(service.verifyRefreshToken('token')).rejects.toThrow(
        'JWT_SECRET environment variable must be set',
      );
    });
  });
});

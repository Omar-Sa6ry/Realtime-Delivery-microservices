import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';

export const DEFAULT_ACCESS_TOKEN_TTL_SECONDS = 3600 * 10; // 10 hours
export const REFRESH_TOKEN_TTL_SECONDS = 3600 * 24 * 7; // 7 days

const EXPIRE_UNIT_MULTIPLIERS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
};

/** Parses `JWT_EXPIRE` values such as `36000s`, `10h`, `24h`, or numeric seconds. */
export function parseJwtExpireSeconds(raw?: string | number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  if (typeof raw === 'string') {
    const match = raw.trim().match(/^(\d+)\s*([smhd])?$/i);
    if (match) {
      const value = Number(match[1]);
      const unit = (match[2] || 's').toLowerCase();
      const seconds = value * EXPIRE_UNIT_MULTIPLIERS[unit];
      if (seconds > 0) return seconds;
    }
  }
  return DEFAULT_ACCESS_TOKEN_TTL_SECONDS;
}

export interface TokenPayload {
  userId: string;
  email: string;
  role: string;
  permissions: string[];
  sessionId?: string;
}

export interface TokenResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

@Injectable()
export class JwtTokenProvider {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  private getSecret(): string {
    const secret = this.configService.get<string>('JWT_SECRET');
    if (!secret) {
      throw new Error('JWT_SECRET environment variable must be set');
    }
    return secret;
  }

  async generateTokens(payload: TokenPayload): Promise<TokenResult> {
    const secret = this.getSecret();
    const expiresInSeconds = parseJwtExpireSeconds(
      this.configService.get<string | number>('JWT_EXPIRE'),
    );

    const accessToken = await this.jwtService.signAsync(
      {
        sub: payload.userId,
        userId: payload.userId,
        email: payload.email,
        role: payload.role,
        permissions: payload.permissions,
        sessionId: payload.sessionId,
      },
      { secret, expiresIn: expiresInSeconds },
    );

    const refreshToken = await this.jwtService.signAsync(
      {
        sub: payload.userId,
        userId: payload.userId,
        sessionId: payload.sessionId,
        jti: randomUUID(),
        type: 'refresh',
      },
      { secret, expiresIn: REFRESH_TOKEN_TTL_SECONDS },
    );

    return {
      accessToken,
      refreshToken,
      expiresIn: expiresInSeconds,
    };
  }

  async verifyAccessToken(token: string): Promise<TokenPayload | null> {
    const secret = this.getSecret();
    try {
      const decoded = await this.jwtService.verifyAsync(token, { secret });
      return {
        userId: decoded.userId || decoded.sub,
        email: decoded.email,
        role: decoded.role,
        permissions: decoded.permissions || [],
        sessionId: decoded.sessionId,
      };
    } catch {
      return null;
    }
  }

  async verifyRefreshToken(token: string): Promise<TokenPayload | null> {
    const secret = this.getSecret();
    try {
      const decoded = await this.jwtService.verifyAsync(token, { secret });
      if (decoded.type !== 'refresh') return null;
      return {
        userId: decoded.userId || decoded.sub,
        email: decoded.email || '',
        role: decoded.role || '',
        permissions: [],
        sessionId: decoded.sessionId,
      };
    } catch {
      return null;
    }
  }
}

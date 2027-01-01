import { Injectable } from '@nestjs/common';
import { RedisService } from '@bts-soft/core';

export interface UserSessionData {
  userId: string;
  email: string;
  role: string;
  sessionId: string;
  createdAt: Date;
  refreshTokenHash?: string;
}

@Injectable()
export class RedisSessionRepository {
  constructor(private readonly redisService: RedisService) {}

  private sessionKey(userId: string, sessionId: string): string {
    return `user:session:${userId}:${sessionId}`;
  }

  private userSessionsKey(userId: string): string {
    return `user:sessions:${userId}`;
  }

  private refreshKey(refreshTokenHash: string): string {
    return `user:refresh:${refreshTokenHash}`;
  }

  async createSession(
    userId: string,
    sessionId: string,
    data: UserSessionData,
    ttlSeconds: number,
  ): Promise<void> {
    const key = this.sessionKey(userId, sessionId);
    const indexKey = this.userSessionsKey(userId);
    await this.redisService.set(key, data, ttlSeconds);
    await this.redisService.sAdd(indexKey, sessionId);
    await this.redisService.expire(indexKey, ttlSeconds);
  }

  async getSession(
    userId: string,
    sessionId: string,
  ): Promise<UserSessionData | null> {
    const key = this.sessionKey(userId, sessionId);
    const data = await this.redisService.get(key);
    return data ? (data as UserSessionData) : null;
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const key = this.sessionKey(userId, sessionId);
    const indexKey = this.userSessionsKey(userId);
    await this.redisService.del(key);
    await this.redisService.sRem(indexKey, sessionId);
  }

  async revokeAllUserSessions(userId: string): Promise<void> {
    const indexKey = this.userSessionsKey(userId);
    const sessionIds = await this.redisService.sMembers(indexKey);
    if (sessionIds && sessionIds.length > 0) {
      for (const sessionId of sessionIds) {
        await this.redisService.del(this.sessionKey(userId, sessionId));
      }
    }
    await this.redisService.del(indexKey);
  }

  async storeRefreshToken(
    refreshTokenHash: string,
    userId: string,
    ttlSeconds: number,
  ): Promise<void> {
    const key = this.refreshKey(refreshTokenHash);
    await this.redisService.set(key, { userId }, ttlSeconds);
  }

  async getUserIdByRefreshToken(
    refreshTokenHash: string,
  ): Promise<string | null> {
    const key = this.refreshKey(refreshTokenHash);
    const data: any = await this.redisService.get(key);
    return data?.userId || null;
  }

  async revokeRefreshToken(refreshTokenHash: string): Promise<void> {
    const key = this.refreshKey(refreshTokenHash);
    await this.redisService.del(key);
  }
}

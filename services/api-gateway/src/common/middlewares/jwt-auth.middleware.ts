import { Injectable, NestMiddleware, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Request, Response, NextFunction } from 'express';
import { extractAccessToken } from '../utils/token.util';

@Injectable()
export class JwtAuthMiddleware implements NestMiddleware {
  constructor(
    private readonly jwtService: JwtService,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  async use(req: Request, _res: Response, next: NextFunction): Promise<void> {
    const token = extractAccessToken(req);

    if (token) {
      const secret =
        this.configService?.get<string>('JWT_SECRET') ?? process.env.JWT_SECRET;
      if (!secret) {
        (req as Request & { user?: any }).user = undefined;
        next();
        return;
      }

      try {
        const payload = await this.jwtService.verifyAsync(token, { secret });

        (req as Request & { user?: any }).user = {
          userId: payload.sub || payload.userId || payload.id,
          role: payload.role || 'user',
          sessionId: payload.sessionId,
        };
      } catch {
        // Invalid/expired token: treat the request as anonymous and let the
        // downstream subgraph enforce authentication (public ops like
        // register/login must keep working even if a stale token is attached).
        (req as Request & { user?: any }).user = undefined;
      }
    }

    next();
  }
}

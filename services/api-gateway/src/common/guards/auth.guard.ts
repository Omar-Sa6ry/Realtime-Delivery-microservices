import {
  Injectable,
  CanActivate,
  ExecutionContext,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { GqlExecutionContext } from '@nestjs/graphql';
import { extractAccessToken } from '../utils/token.util';

export interface AuthenticatedUser {
  userId: string;
  role: string;
  sessionId?: string;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwtService: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = this.getRequest(context);
    const token = extractAccessToken(req);

    if (!token) {
      // Allow unauthenticated requests to pass through (e.g., login/register mutations),
      // req.user will remain undefined and won't be passed to headers.
      return true;
    }

    try {
      const secret = process.env.JWT_SECRET;
      if (!secret) {
        req.user = undefined;
        return true;
      }
      const payload = await this.jwtService.verifyAsync(token, { secret });

      req.user = {
        userId: payload.sub || payload.userId || payload.id,
        role: payload.role || 'user',
        sessionId: payload.sessionId,
      } as AuthenticatedUser;

      return true;
    } catch {
      // Treat expired/invalid tokens as anonymous so public ops (login, register,
      // refreshToken, health/ping) are not blocked by a stale access_token cookie.
      req.user = undefined;
      return true;
    }
  }

  private getRequest(context: ExecutionContext): any {
    if (context.getType().toString() === 'graphql') {
      const gqlContext = GqlExecutionContext.create(context);
      return gqlContext.getContext().req;
    }
    return context.switchToHttp().getRequest();
  }
}

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  Inject,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GqlExecutionContext } from '@nestjs/graphql';
import { JwtService } from '@nestjs/jwt';
import { I18nService } from 'nestjs-i18n';
import { Request } from 'express';
import { rolePermissionsMap } from '../constants/rolePermissionsMap.constant';
import { Permission, Role } from '../constants/enum.constant';
import { IJwtPayload, IUser } from '../interfaces/user.interface';

export interface IUserService {
  findById(id: string): Promise<IUser>;
}

@Injectable()
export class RoleGuard implements CanActivate {
  constructor(
    private readonly i18n: I18nService,
    private readonly jwtService: JwtService,
    private readonly reflector: Reflector,
    @Optional()
    @Inject('USER_SERVICE')
    private readonly userService?: IUserService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const ctx = GqlExecutionContext.create(context);
    const request = ctx.getContext().req;

    const token = await this.extractTokenFromHeader(request);

    if (!token) {
      throw new UnauthorizedException(await this.i18n.t('user.NO_TOKEN'));
    }

    const requiredRoles = this.getRequiredRoles(context);
    const requiredPermissions = this.getRequiredPermissions(context);

    const payload = (await this.verifyToken(token)) as IJwtPayload;
    const userId = payload.userId || payload.sub || payload.id;

    if (!userId) {
      throw new UnauthorizedException(await this.i18n.t('user.INVALID_TOKEN'));
    }

    let userRole = this.normalizeRole(payload.role);
    
    if (!userRole && this.userService) {
      try {
        const userResponse = await this.userService.findById(userId);
        const user = (userResponse as any).data || userResponse;
        userRole = this.normalizeRole(user?.role);
      } catch (err) {
        // ignore
      }
    }

    const hasRole = this.validateRole(userRole, requiredRoles);
    const userPermissions = userRole ? rolePermissionsMap[userRole] ?? [] : [];
    const hasPermissions = this.validatePermissions(
      userPermissions,
      requiredPermissions,
    );

    if (!hasRole || !hasPermissions)
      throw new ForbiddenException(
        await this.i18n.t('user.INSUFFICIENT_PERMISSIONS'),
      );

    request['user'] = {
      id: userId,
      email: payload.email,
      role: userRole,
      permissions: userPermissions,
      sessionId: payload.sessionId,
    };

    return true;
  }

  private extractTokenFromHeader(request: Request): string | null {
    const [type, token] = request.headers['authorization']?.split(' ') ?? [];
    if (type === 'Bearer' && token) return token;

    const cookieHeader = request.headers['cookie'];
    if (typeof cookieHeader === 'string' && cookieHeader) {
      for (const part of cookieHeader.split(';')) {
        const idx = part.indexOf('=');
        if (idx <= 0) continue;
        const key = part.slice(0, idx).trim();
        if (key !== 'access_token') continue;
        const rawVal = part.slice(idx + 1).trim();
        if (!rawVal) continue;
        try {
          return decodeURIComponent(rawVal);
        } catch {
          return rawVal;
        }
      }
    }
    return null;
  }

  private normalizeRole(role?: unknown): Role | undefined {
    if (typeof role !== 'string' || !role.trim()) return undefined;
    const normalized = role.trim().toLowerCase();
    return Object.values(Role).includes(normalized as Role)
      ? (normalized as Role)
      : undefined;
  }

  private async verifyToken(token: string): Promise<IJwtPayload> {
    const secret = process.env.JWT_SECRET;
    if (!secret) {
      throw new UnauthorizedException(await this.i18n.t('user.INVALID_TOKEN'));
    }
    try {
      return await this.jwtService.verifyAsync(token, { secret });
    } catch {
      throw new UnauthorizedException(await this.i18n.t('user.INVALID_TOKEN'));
    }
  }

  private getRequiredRoles(context: ExecutionContext): Role[] {
    return (
      this.reflector.getAllAndOverride<Role[]>('roles', [
        context.getHandler(),
        context.getClass(),
      ]) ?? []
    );
  }

  private getRequiredPermissions(context: ExecutionContext): Permission[] {
    return (
      this.reflector.getAllAndOverride<Permission[]>('permissions', [
        context.getHandler(),
        context.getClass(),
      ]) ?? []
    );
  }

  private validateRole(userRole: Role | undefined, requiredRoles: Role[]): boolean {
    if (requiredRoles.length === 0) return true;
    if (!userRole) return false;
    return requiredRoles.some((r) => String(r).toLowerCase() === userRole);
  }

  private validatePermissions(
    userPermissions: Permission[],
    required: Permission[],
  ): boolean {
    return (
      required.length === 0 ||
      required.every((p) => userPermissions.includes(p))
    );
  }
}

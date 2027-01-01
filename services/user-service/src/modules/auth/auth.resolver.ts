import { Resolver, Mutation, Args, Context } from '@nestjs/graphql';
import { BadRequestException, UnauthorizedException, UseGuards } from '@nestjs/common';
import { I18nService } from 'nestjs-i18n';
import {
  AuthResponse,
  RegisterInput,
  LoginInput,
  ForgetPasswordInput,
  ResetPasswordInput,
  RefreshTokenInput,
} from './dto/auth.types';
import { BooleanResponse } from '@delivery-micro/shard';
import { AuthService } from './auth.service';
import {
  RoleGuard,
  RedisRateLimit,
  RateLimiterAlgorithm,
} from '@delivery-micro/shard';

const ACCESS_TOKEN_COOKIE = 'access_token';
const REFRESH_TOKEN_COOKIE = 'refresh_token';

function readCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      const value = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return undefined;
}

function setAuthCookies(res: any, accessToken: string, refreshToken: string): void {
  if (!res || typeof res.cookie !== 'function') return;
  const isProd = process.env.NODE_ENV === 'production';
  const baseOptions = {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax' as const,
    path: '/',
  };
  res.cookie(ACCESS_TOKEN_COOKIE, accessToken, {
    ...baseOptions,
    maxAge: 10 * 60 * 60 * 1000, // 10h
  });
  res.cookie(REFRESH_TOKEN_COOKIE, refreshToken, {
    ...baseOptions,
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7d
  });
}

function clearAuthCookies(res: any): void {
  if (!res || typeof res.clearCookie !== 'function') return;
  const isProd = process.env.NODE_ENV === 'production';
  const baseOptions = {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax' as const,
    path: '/',
  };
  res.clearCookie(ACCESS_TOKEN_COOKIE, baseOptions);
  res.clearCookie(REFRESH_TOKEN_COOKIE, baseOptions);
}

@Resolver()
export class AuthResolver {
  constructor(
    private readonly authService: AuthService,
    private readonly i18n: I18nService,
  ) {}

  @Mutation(() => AuthResponse)
  @RedisRateLimit({
    algorithm: RateLimiterAlgorithm.FIXED_WINDOW_COUNTER,
    limit: 3,
    windowMs: 60000,
  })
  async register(
    @Args('input') input: RegisterInput,
    @Context() ctx?: any,
  ): Promise<AuthResponse> {
    const data = await this.authService.register(input);
    setAuthCookies(ctx?.res ?? ctx?.req?.res, data.accessToken, data.refreshToken);
    return {
      success: true,
      statusCode: 201,
      message: await this.i18n.t('user.REGISTER_SUCCESS'),
      data,
    };
  }

  @Mutation(() => AuthResponse)
  @RedisRateLimit({
    algorithm: RateLimiterAlgorithm.FIXED_WINDOW_COUNTER,
    limit: 5,
    windowMs: 60000,
  })
  async login(
    @Args('input') input: LoginInput,
    @Context() ctx?: any,
  ): Promise<AuthResponse> {
    const data = await this.authService.login(input);
    setAuthCookies(ctx?.res ?? ctx?.req?.res, data.accessToken, data.refreshToken);
    return {
      success: true,
      statusCode: 200,
      message: await this.i18n.t('user.LOGIN_SUCCESS'),
      data,
    };
  }

  @Mutation(() => BooleanResponse)
  @RedisRateLimit({
    algorithm: RateLimiterAlgorithm.FIXED_WINDOW_COUNTER,
    limit: 3,
    windowMs: 60000,
  })
  async forgetPassword(
    @Args('input') input: ForgetPasswordInput,
  ): Promise<BooleanResponse> {
    await this.authService.forgetPassword(input);
    return {
      success: true,
      statusCode: 200,
      message: await this.i18n.t('user.FORGET_PASSWORD_SUCCESS'),
      data: true,
    };
  }

  @Mutation(() => BooleanResponse)
  @RedisRateLimit({
    algorithm: RateLimiterAlgorithm.FIXED_WINDOW_COUNTER,
    limit: 3,
    windowMs: 60000,
  })
  async resetPassword(
    @Args('input') input: ResetPasswordInput,
  ): Promise<BooleanResponse> {
    await this.authService.resetPassword(input);
    return {
      success: true,
      statusCode: 200,
      message: await this.i18n.t('user.RESET_PASSWORD_SUCCESS'),
      data: true,
    };
  }

  @Mutation(() => BooleanResponse)
  @UseGuards(RoleGuard)
  async logout(@Context() ctx: any): Promise<BooleanResponse> {
    const userId =
      ctx.req.user?.id ||
      ctx.req.user?.userId ||
      ctx.req.headers['x-user-id'];
    const sessionId =
      ctx.req.user?.sessionId ||
      ctx.req.headers['x-session-id'] ||
      ctx.req.headers['x-user-session'];
    await this.authService.logout(userId, sessionId);
    clearAuthCookies(ctx?.res ?? ctx?.req?.res);
    return {
      success: true,
      statusCode: 200,
      message: await this.i18n.t('user.LOGOUT_SUCCESS'),
      data: true,
    };
  }

  @Mutation(() => AuthResponse)
  async refreshToken(
    @Args({ name: 'input', type: () => RefreshTokenInput, nullable: true })
    input?: unknown,
    @Context() ctx?: any,
  ): Promise<AuthResponse> {
    const inputToken = (input as { refreshToken?: unknown } | null | undefined)
      ?.refreshToken;
    if (inputToken !== undefined) {
      if (
        typeof inputToken !== 'string' ||
        inputToken.length < 10 ||
        inputToken.length > 1000
      ) {
        throw new BadRequestException(await this.i18n.t('user.INVALID_TOKEN'));
      }
    }
    const token =
      (inputToken as string | undefined) ||
      ctx?.req?.cookies?.[REFRESH_TOKEN_COOKIE] ||
      readCookie(ctx?.req?.headers?.cookie, REFRESH_TOKEN_COOKIE);
    if (!token) {
      throw new UnauthorizedException(await this.i18n.t('user.INVALID_TOKEN'));
    }
    const data = await this.authService.refreshToken({ refreshToken: token });
    setAuthCookies(ctx?.res ?? ctx?.req?.res, data.accessToken, data.refreshToken);
    return {
      success: true,
      statusCode: 200,
      message: await this.i18n.t('user.REFRESH_TOKEN_SUCCESS'),
      data,
    };
  }
}

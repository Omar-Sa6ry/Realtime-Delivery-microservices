import { join } from 'path';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { GraphQLModule } from '@nestjs/graphql';
import {
  ApolloFederationDriver,
  ApolloFederationDriverConfig,
} from '@nestjs/apollo';
import { JwtModule } from '@nestjs/jwt';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { RedisModule, NotificationModule } from '@bts-soft/core';
import { TranslationModule } from './common/translation/translation.module';
import { CommonModule } from './common/common.module';
import { AuthModule } from './modules/auth/auth.module';
import { UserModule } from './modules/user/user.module';
import { MediaModule } from './modules/media/media.module';
import { User } from './common/database/entities/user.entity';
import { Address } from './common/database/entities/address.entity';
import { Outbox } from './common/database/entities/outbox.entity';
import {
  LoggingModule,
  MetricsModule,
  AutomationModule,
  MetricsInterceptor,
  GraphQLExceptionFilter,
  GraphQLResponseInterceptor,
} from '@delivery-micro/shard';
import { BullModule } from '@nestjs/bullmq';
import { UserRabbitMQModule } from './modules/rabbitmq/rabbitmq.module';
import { AppResolver } from './app.resolver';
import { parseJwtExpireSeconds } from './common/security/jwt-token.provider';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [
        join(
          process.cwd(),
          '../../config/env/.env.' +
            (process.env.APP_ENV || process.env.NODE_ENV || 'development'),
        ),
      ],
    }),

    TranslationModule,
    RedisModule,
    NotificationModule,

    JwtModule.registerAsync({
      global: true,
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const secret = config.get<string>('JWT_SECRET');
        if (!secret) {
          throw new Error('JWT_SECRET environment variable must be set');
        }
        return {
          secret,
          signOptions: {
            expiresIn: parseJwtExpireSeconds(
              config.get<string | number>('JWT_EXPIRE'),
            ),
          },
        };
      },
    }),

    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get<string>('DB_HOST', 'localhost'),
        port: Number(config.get<number>('DB_PORT', 5432)) || 5432,
        username:
          config.get<string>('POSTGRES_USER') ||
          config.get<string>('DB_USERNAME', 'postgres'),
        password: config.get<string>('POSTGRES_PASSWORD'),
        database: config.get<string>('DB_NAME', 'delivery_user_db'),
        entities: [User, Address, Outbox],
        synchronize: config.get<string>('NODE_ENV') !== 'production',
        // Survive concurrent boot: retry for ~3 minutes before giving up.
        retryAttempts: 60,
        retryDelay: 3000,
      }),
    }),

    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: {
          host: config.get<string>('REDIS_HOST', 'localhost'),
          port: Number(config.get<number>('REDIS_PORT', 6379)) || 6379,
        },
      }),
    }),

    GraphQLModule.forRootAsync<ApolloFederationDriverConfig>({
      driver: ApolloFederationDriver,
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const isDev = config.get<string>('NODE_ENV') !== 'production';
        return {
          path: '/user/graphql',
          autoSchemaFile: {
            federation: 2,
          },
          // `res` is part of the context so the Redis rate-limiter guard can set
          // the X-RateLimit-* / Retry-After headers on GraphQL responses too.
          context: ({ req, res }) => ({
            req,
            res,
            user: req.user,
            language: req.headers['accept-language'] || 'en',
          }),
          playground: isDev,
          introspection: isDev,
          debug: false,
        };
      },
    }),

    CommonModule,
    AuthModule,
    UserModule,
    MediaModule,
    UserRabbitMQModule,
    LoggingModule,
    MetricsModule,
    AutomationModule,
  ],
  providers: [
    AppResolver,
    {
      provide: APP_FILTER,
      useClass: GraphQLExceptionFilter,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: GraphQLResponseInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: MetricsInterceptor,
    },
  ],
})
export class AppModule {}

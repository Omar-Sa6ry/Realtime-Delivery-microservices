import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bullmq';
import { GraphQLModule } from '@nestjs/graphql';
import {
  ApolloFederationDriver,
  ApolloFederationDriverConfig,
} from '@nestjs/apollo';
import { JwtModule } from '@nestjs/jwt';
import { RedisModule } from '@bts-soft/cache';
import { StringValue } from 'ms';
import { join } from 'path';
import { NotificationModule as BtsNotificationModule } from '@bts-soft/notifications';
import { AppResolver } from './app.resolver';
import { CommonModule } from './common/common.module';
import { TranslationModule } from './common/translation/translation.module';
import { KafkaConsumerModule } from './modules/kafka/kafka.module';
import { RabbitMQNotificationModule } from './modules/rabbitmq/rabbitmq.module';
import { NotificationModule } from './modules/notification/notification.module';
import { WorkersModule } from './modules/workers/workers.module';
import { OutboxModule } from './modules/outbox/outbox.module';
import { GrpcModule } from './modules/grpc/grpc.module';
import { AuthModule } from './modules/auth/auth.module';
import {
  LoggingModule,
  MetricsModule,
  AutomationModule,
  MetricsInterceptor,
  GraphQLExceptionFilter,
  GraphQLResponseInterceptor,
} from '@delivery-micro/shard';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [
        '../../config/env/.env.' +
          (process.env.APP_ENV || process.env.NODE_ENV || 'development'),
      ],
    }),

    TranslationModule,

    RedisModule,

    JwtModule.registerAsync({
      global: true,
      imports: [ConfigModule],
      useFactory: (config: ConfigService) => {
        const secret = config.get<string>('JWT_SECRET');
        if (!secret) {
          throw new Error('JWT_SECRET environment variable must be configured');
        }
        return {
          secret,
          signOptions: {
            expiresIn: config.get<string>('JWT_EXPIRE', '1d') as StringValue,
          },
        };
      },
      inject: [ConfigService],
    }),

    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get<string>('DB_HOST', 'localhost'),
        port: config.get<number>('DB_PORT', 5432),
        username:
          config.get<string>('DB_USERNAME') ||
          config.get<string>('POSTGRES_USER') ||
          'postgres',
        password: config.get<string>('POSTGRES_PASSWORD'),
        database:
          config.get<string>('NOTIFICATION_DB_NAME') ||
          config.get<string>('DB_NAME') ||
          'delivery_notification_db',
        entities: [__dirname + '/**/*.entity{.ts,.js}'],
        synchronize: config.get<string>('NODE_ENV') !== 'production',
        retryAttempts: 60,
        retryDelay: 3000,
      }),
      inject: [ConfigService],
    }),

    BullModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (config: ConfigService) => ({
        connection: {
          host: config.get('REDIS_HOST', 'localhost'),
          port: config.get('REDIS_PORT', 6379),
          db: config.get('REDIS_DB', 0),
        },
      }),
      inject: [ConfigService],
    }),

    BtsNotificationModule,

    GraphQLModule.forRootAsync<ApolloFederationDriverConfig>({
      driver: ApolloFederationDriver,
      imports: [ConfigModule],
      useFactory: (config: ConfigService) => {
        const isProd = config.get<string>('NODE_ENV') === 'production';
        return {
          path: '/notification/graphql',
          autoSchemaFile: {
            federation: 2,
          },
          context: ({ req }) => ({
            req,
            user: req.user,
            language: req.headers['accept-language'] || 'en',
          }),
          playground: !isProd,
          introspection: !isProd,
          debug: false,
        };
      },
      inject: [ConfigService],
    }),

    LoggingModule,
    MetricsModule,
    AutomationModule,

    AuthModule,
    CommonModule,
    KafkaConsumerModule,
    RabbitMQNotificationModule,
    NotificationModule,
    WorkersModule,
    OutboxModule,
    GrpcModule,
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

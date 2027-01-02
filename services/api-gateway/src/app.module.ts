import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { join } from 'path';
import { JwtModule } from '@nestjs/jwt';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriverConfig } from '@nestjs/apollo';
import { RedisModule } from '@bts-soft/cache';
import { AppController } from './app.controller';
import { JwtAuthGuard } from './common/guards/auth.guard';
import { HealthController } from './health/health.controller';
import { MetricsController } from './health/metrics.controller';
import {
  LoggingModule,
  MetricsModule,
  AutomationModule,
  MetricsInterceptor,
} from '@delivery-micro/shard';
import depthLimit from 'graphql-depth-limit';
import { CorrelationIdMiddleware } from './common/middlewares/correlation-id.middleware';
import { JwtAuthMiddleware } from './common/middlewares/jwt-auth.middleware';
import { RateLimitMiddleware } from './common/middlewares/rate-limit.middleware';
import { ApolloGatewayDriver, ApolloGatewayDriverConfig } from '@nestjs/apollo';
import { IntrospectAndCompose } from '@apollo/gateway';
import { buildGraphQLContext } from './common/graphql/graphql-context';
import { formatGatewayError } from './common/graphql/format-error';
import { buildSubgraphService } from './common/graphql/subgraph-service';
import { getConfiguredSubgraphs } from './common/utils/subgraphs.util';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [
        join(process.cwd(), '.env'),
        join(
          process.cwd(),
          `../../config/env/.env.${process.env.APP_ENV || process.env.NODE_ENV || 'development'}`,
        ),
      ],
    }),

    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const secret = config.get<string>('JWT_SECRET');
        if (!secret) {
          throw new Error('JWT_SECRET environment variable must be set');
        }
        return { secret };
      },
    }),

    RedisModule,

    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloGatewayDriver,
      server: {
        context: buildGraphQLContext,
        validationRules: [depthLimit(7)],
        playground: process.env.NODE_ENV !== 'production',
        introspection: process.env.NODE_ENV !== 'production',
        formatError: formatGatewayError,
      },
      gateway: {
        supergraphSdl: new IntrospectAndCompose({
          subgraphs: getConfiguredSubgraphs(),
          pollIntervalInMs: 5000,
        }),
        buildService: buildSubgraphService,
      },
    } as ApolloGatewayDriverConfig),
    LoggingModule,
    MetricsModule,
    AutomationModule,
  ],
  controllers: [HealthController, MetricsController, AppController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: MetricsInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(CorrelationIdMiddleware, JwtAuthMiddleware, RateLimitMiddleware)
      .forRoutes('*');
  }
}

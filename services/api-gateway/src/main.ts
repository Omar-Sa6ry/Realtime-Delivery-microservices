import * as http from 'http';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { StructuredLogger } from '@delivery-micro/shard';
import { waitForRedis, waitForService } from './utils/waitService.util';
import { getAllowedCorsOrigins } from './common/utils/token.util';
import { getConfiguredSubgraphs } from './common/utils/subgraphs.util';

const LIVENESS_PORT = Number(process.env.PORT_LIVENESS ?? 4099);

const logger = new StructuredLogger();

/** Resolves a CommonJS module to its default export when one is present. */
export function interopDefault(mod: any): any {
  return mod?.default ?? mod;
}

export function startLivenessServer(): http.Server {
  const server = http.createServer((req, res) => {
    if (
      req.url === '/health' ||
      req.url === '/health/ready' ||
      req.url === '/health/live' ||
      req.url === '/'
    ) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'alive', service: 'api-gateway' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'alive', service: 'api-gateway' }));
  });

  server.on('error', (err) => {
    logger.error(
      `[liveness] Server error: ${(err as NodeJS.ErrnoException).message}`,
      err.stack,
      'Liveness',
    );
  });

  server.listen(LIVENESS_PORT, '0.0.0.0', () => {
    logger.log(
      `[liveness] Health server listening on port ${LIVENESS_PORT}`,
      'Liveness',
    );
  });

  return server;
}

export async function waitForDependencies(): Promise<void> {
  await waitForRedis();

  const subgraphs = getConfiguredSubgraphs();

  logger.log(
    `[startup] Waiting for ${subgraphs.length} subgraph(s) (${subgraphs.map((s) => s.name).join(', ')})...`,
    'Startup',
  );
  await Promise.all(subgraphs.map((s) => waitForService(s.url)));
  logger.log('All configured subgraphs are reachable.', 'Startup');
}

function handleProxyError(context: string) {
  return (err: Error, _req: any, res: any): void => {
    logger.error(`Proxy error (${context}): ${err.message}`, err.stack, context);
    if (res && typeof res.writeHead === 'function' && !res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Bad Gateway' }));
      return;
    }
    if (res && typeof res.destroy === 'function' && !res.destroyed) {
      res.destroy();
    }
  };
}

export async function setupProxies(app: NestExpressApplication): Promise<{
  wsProxy: any;
}> {
  const { createProxyMiddleware } = require('http-proxy-middleware');

  const realtimeTarget =
    process.env.REALTIME_SERVICE_WS_URL ||
    (process.env.REALTIME_SERVICE_URL
      ? new URL(process.env.REALTIME_SERVICE_URL).origin
      : 'http://realtime-srv:4006');

  // Keep ws: false on the Express middleware to avoid http-proxy-middleware v4.2.0
  // auto-attaching a second unvalidated server 'upgrade' listener; upgrades are
  // routed explicitly via wsProxy.upgrade() after Origin validation in bootstrap().
  const wsProxy = createProxyMiddleware({
    target: realtimeTarget,
    ws: false,
    changeOrigin: true,
    pathFilter: (pathname: string) => {
      const cleanPath = pathname.split('?')[0];
      return (
        cleanPath === '/ws' ||
        cleanPath.startsWith('/ws/') ||
        cleanPath === '/realtime'
      );
    },
    pathRewrite: { '^/realtime': '/ws' },
    on: {
      error: handleProxyError('RealtimeProxy'),
    },
  });
  app.use(wsProxy);

  const localstackTarget =
    process.env.LOCALSTACK_URL ||
    process.env.AWS_ENDPOINT ||
    'http://localstack-srv:4566';

  // HTTP Proxy for Localstack (S3)
  const s3Proxy = createProxyMiddleware({
    target: localstackTarget,
    changeOrigin: true,
    pathFilter: '/localstack',
    pathRewrite: { '^/localstack': '' },
    on: {
      error: handleProxyError('S3Proxy'),
    },
  });
  app.use(s3Proxy);

  return { wsProxy };
}

export async function bootstrap(): Promise<void> {
  await waitForDependencies();

  // Lazy-load AppModule and NestJS
  const { AppModule } = require('./app.module');
  const { NestFactory } = require('@nestjs/core');

  // `require` returns `any`, so the generic is applied to the variable instead
  // of the call: TypeScript rejects type arguments on untyped calls (TS2347).
  const app: NestExpressApplication = await NestFactory.create(AppModule, {
    logger,
  });

  app.set('trust proxy', 1);
  app.enableShutdownHooks();

  const helmet = interopDefault(require('helmet'));
  app.use(
    helmet({
      contentSecurityPolicy:
        process.env.NODE_ENV === 'production' ? undefined : false,
      crossOriginEmbedderPolicy: false,
    }),
  );

  app.enableCors({
    origin: getAllowedCorsOrigins(),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-CSRF-Token',
      'X-Correlation-Id',
      'X-Lang',
      'Accept-Language',
    ],
    exposedHeaders: [
      'Retry-After',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-RateLimit-Reset',
      'X-Correlation-Id',
    ],
  });

  const { wsProxy } = await setupProxies(app);

  const port = process.env.PORT_GATEWAY ?? 4000;
  await app.listen(port, '0.0.0.0');

  // Attach proxy upgrade handler with CSWSH Origin validation
  const allowedOrigins = new Set(getAllowedCorsOrigins());
  const httpServer = app.getHttpServer();
  httpServer.on('upgrade', (req: any, socket: any, head: any) => {
    const cleanUrl = (req.url ?? '').split('?')[0];
    if (
      cleanUrl === '/ws' ||
      cleanUrl.startsWith('/ws/') ||
      cleanUrl === '/realtime'
    ) {
      const origin = req.headers?.origin;
      if (origin && !allowedOrigins.has(origin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      wsProxy.upgrade(req, socket, head);
    }
  });

  logger.log(
    `API Gateway is running on: https://delivery.test/graphql or http://localhost:${port}/graphql`,
    'Startup',
  );
}

export function runBootstrap(): void {
  bootstrap().catch((err) => {
    logger.error(
      'Bootstrap failed, retrying in 10s...',
      err?.stack || err?.message || String(err),
      'Startup',
    );
    setTimeout(() => runBootstrap(), 10000);
  });
}

// ─── Process-level error guards ─────────────────────────────────────────────
export function registerProcessHandlers(): void {
  process.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    logger.error('Unhandled promise rejection', err.stack, 'Process');
  });

  process.on('uncaughtException', (err) => {
    logger.error(`Uncaught exception: ${err.message}`, err.stack, 'Process');
    process.exit(1);
  });
}

/** The startup actions `runIfEntryPoint` triggers when this file is the entry point. */
export interface EntryPointActions {
  registerProcessHandlers: () => void;
  startLivenessServer: () => void;
  runBootstrap: () => void;
}

/**
 * Kick off the gateway only when this file is the process entry point
 * (`node dist/main`). When imported by the unit tests, we skip the side effects
 * so the module can be exercised without binding ports or hitting the network.
 *
 * The predicate and actions are injectable (defaulting to the real behaviour)
 * purely so tests can exercise the entry-point branch without side effects.
 */
export function runIfEntryPoint(
  isEntryPoint: boolean = typeof require !== 'undefined' &&
    require.main === module,
  actions: EntryPointActions = {
    registerProcessHandlers,
    startLivenessServer,
    runBootstrap,
  },
): void {
  if (isEntryPoint) {
    actions.registerProcessHandlers();
    actions.startLivenessServer();
    actions.runBootstrap();
  }
}

runIfEntryPoint();

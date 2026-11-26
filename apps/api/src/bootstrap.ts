import 'reflect-metadata';
import { metricsMiddleware } from './common/metrics';
import { type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import type { AppConfig } from './common/config';

/** Shared by main.ts and the integration tests, so tests exercise the real HTTP pipeline. */
export async function createApp(config: AppConfig): Promise<INestApplication> {
  // rawBody: needed to verify webhook signatures over the exact bytes received.
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), { bufferLogs: true, rawBody: true });
  app.useLogger(app.get(Logger));
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cookieParser());
  app.use(metricsMiddleware);
  app.useBodyParser('json', { limit: '256kb' });
  // Voice uploads only: raw audio, in memory, size-capped. Never persisted.
  app.useBodyParser('raw', { type: ['audio/*'], limit: '2mb' });
  // Attachments: raw file bodies, size-capped. The real type is checked from the bytes.
  app.useBodyParser('raw', { type: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/octet-stream'], limit: '5mb' });
  app.enableCors({
    origin: config.WEB_ORIGIN,
    credentials: true,
    allowedHeaders: ['Content-Type', 'X-Requested-With', 'Idempotency-Key', 'Authorization'],
  });
  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();
  return app;
}

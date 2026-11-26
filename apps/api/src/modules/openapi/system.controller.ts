import { Controller, Get, Header, Headers, Inject } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { APP_CONFIG, type AppConfig } from '../../common/config';
import { AppError } from '../../common/errors';
import { renderMetrics } from '../../common/metrics';
import { sql } from 'drizzle-orm';
import { DbService } from '../../common/db';
import { Public } from '../../common/request-context';
import { buildOpenApi } from './openapi';

@Controller()
export class SystemController {
  private readonly doc = buildOpenApi();

  constructor(
    private readonly db: DbService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Prometheus scrape endpoint. Needs `Authorization: Bearer <METRICS_TOKEN>`; disabled when no token is set. */
  @Public()
  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4')
  @Header('Cache-Control', 'no-store')
  metrics(@Headers('authorization') auth: string | undefined) {
    const expected = this.config.METRICS_TOKEN;
    const given = auth?.match(/^Bearer (.+)$/)?.[1] ?? '';
    if (!expected || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
      throw new AppError('NOT_FOUND', 404, 'Not found');
    }
    return renderMetrics();
  }

  @Public()
  @Get('health')
  async health() {
    await this.db.db.execute(sql`select 1`);
    return { status: 'ok', time: new Date().toISOString() };
  }

  @Public()
  @Get('openapi.json')
  openapi() {
    return this.doc;
  }

  /** Swagger UI, loaded from a pinned CDN version. */
  @Public()
  @Get('docs')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; img-src 'self' data:")
  docs() {
    return `<!doctype html><html><head><meta charset="utf-8"><title>FlowLedger API</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14/swagger-ui.css"></head>
<body><div id="ui"></div><script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({ url: '/api/v1/openapi.json', dom_id: '#ui' });</script></body></html>`;
  }
}

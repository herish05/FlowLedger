import type { NextFunction, Request, Response } from 'express';

/** Minimal Prometheus metrics (no extra dependency). Routes are labelled by pattern, never by raw URL. */
const BUCKETS = [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];
const requests = new Map<string, number>();
const durations = new Map<string, { buckets: number[]; sum: number; count: number }>();
const started = Date.now();

function routeOf(req: Request): string {
  const r = (req as Request & { route?: { path?: string } }).route?.path;
  const base = req.baseUrl ?? '';
  // Unmatched routes collapse into one label so scanners cannot blow up cardinality.
  return r ? `${base}${r}` : 'unmatched';
}

export function metricsMiddleware(req: Request, res: Response, next: NextFunction) {
  const t0 = process.hrtime.bigint();
  res.on('finish', () => {
    const route = routeOf(req);
    const key = `${req.method}|${route}|${res.statusCode}`;
    requests.set(key, (requests.get(key) ?? 0) + 1);
    const secs = Number(process.hrtime.bigint() - t0) / 1e9;
    const dk = `${req.method}|${route}`;
    const d = durations.get(dk) ?? { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
    BUCKETS.forEach((b, i) => {
      if (secs <= b) d.buckets[i]! += 1;
    });
    d.sum += secs;
    d.count += 1;
    durations.set(dk, d);
  });
  next();
}

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

export function renderMetrics(): string {
  const lines: string[] = [];
  lines.push('# HELP flowledger_http_requests_total HTTP requests by method, route and status.', '# TYPE flowledger_http_requests_total counter');
  for (const [k, v] of requests) {
    const [m, r, s] = k.split('|');
    lines.push(`flowledger_http_requests_total{method="${m}",route="${esc(r!)}",status="${s}"} ${v}`);
  }
  lines.push('# HELP flowledger_http_request_duration_seconds Request duration.', '# TYPE flowledger_http_request_duration_seconds histogram');
  for (const [k, d] of durations) {
    const [m, r] = k.split('|');
    const l = `method="${m}",route="${esc(r!)}"`;
    BUCKETS.forEach((b, i) => lines.push(`flowledger_http_request_duration_seconds_bucket{${l},le="${b}"} ${d.buckets[i]}`));
    lines.push(`flowledger_http_request_duration_seconds_bucket{${l},le="+Inf"} ${d.count}`);
    lines.push(`flowledger_http_request_duration_seconds_sum{${l}} ${d.sum.toFixed(6)}`, `flowledger_http_request_duration_seconds_count{${l}} ${d.count}`);
  }
  const mem = process.memoryUsage();
  lines.push('# TYPE flowledger_process_resident_memory_bytes gauge', `flowledger_process_resident_memory_bytes ${mem.rss}`);
  lines.push('# TYPE flowledger_process_heap_used_bytes gauge', `flowledger_process_heap_used_bytes ${mem.heapUsed}`);
  lines.push('# TYPE flowledger_process_uptime_seconds gauge', `flowledger_process_uptime_seconds ${Math.round((Date.now() - started) / 1000)}`);
  return `${lines.join('\n')}\n`;
}

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, registerOwner, type TestContext } from './helpers';

let t: TestContext;
beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.close());

describe('Metrics', () => {
  it('is hidden without the token and labels routes by pattern, never by ids', async () => {
    const http = request(t.app.getHttpServer());
    expect((await http.get('/api/v1/metrics')).status).toBe(404);
    expect((await http.get('/api/v1/metrics').set('Authorization', 'Bearer wrong-token-wrong-token-xxxxx')).status).toBe(404);
    const owner = await registerOwner(t.app, 'Metrics');
    await owner.get('customers').expect(200);
    await http.get('/api/v1/no-such-route/123');
    const m = await http.get('/api/v1/metrics').set('Authorization', 'Bearer metrics-token-for-tests-0123456789').expect(200);
    expect(m.text).toMatch(/flowledger_http_requests_total\{method="GET",route="\/api\/v1\/orgs\/:orgId\/customers",status="200"\} \d+/);
    expect(m.text).toContain('route="/api/v1/{*path}",status="404"');
    expect(m.text).not.toContain('no-such-route');
    expect(m.text).not.toContain(owner.orgId);
    expect(m.text).toMatch(/flowledger_http_request_duration_seconds_bucket\{method="GET",route="\/api\/v1\/orgs\/:orgId\/customers",le="\+Inf"\} \d+/);
    expect(m.text).toMatch(/flowledger_process_resident_memory_bytes \d+/);
  });
});

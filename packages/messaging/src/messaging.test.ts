import { describe, expect, it } from 'vitest';
import { createMessagingProvider, MockMessagingProvider } from './index';

const msg = { channel: 'sms' as const, to: '+919876543210', body: 'hi', templateKey: 't', idempotencyKey: 'k1' };

describe('MockMessagingProvider', () => {
  it('de-duplicates by idempotency key', async () => {
    const p = new MockMessagingProvider();
    const a = await p.send(msg);
    const b = await p.send(msg);
    expect(a).toEqual(b);
    expect(p.outbox).toHaveLength(1);
  });
  it('simulates outages as retryable failures', async () => {
    const p = new MockMessagingProvider();
    p.simulateOutage();
    expect(await p.send(msg)).toMatchObject({ ok: false, retryable: true });
    p.restore();
    expect(await p.send(msg)).toMatchObject({ ok: true });
  });
  it('refuses unknown providers instead of pretending to send', () => {
    expect(() => createMessagingProvider('twilio')).toThrow(/not configured/);
  });
});

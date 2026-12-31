import net from 'node:net';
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
});

describe('choosing a provider', () => {
  it('sends nothing and says so when nothing is connected', async () => {
    const p = createMessagingProvider({ MESSAGING_PROVIDER: 'none' });
    expect([p.supports('sms'), p.supports('whatsapp'), p.supports('email')]).toEqual([false, false, false]);
    expect(await p.send(msg)).toMatchObject({ ok: false, retryable: false });
  });
  it('never uses the pretend provider in production', () => {
    expect(() => createMessagingProvider({ MESSAGING_PROVIDER: 'mock', NODE_ENV: 'production' })).toThrow(/pretends/);
  });
  it('needs a sender address with SMTP', () => {
    expect(() => createMessagingProvider({ MESSAGING_PROVIDER: 'none', SMTP_URL: 'smtp://localhost:25' })).toThrow(/EMAIL_FROM/);
  });
});

/** A tiny mail server: enough SMTP to receive one message, or refuse the address. */
async function mailServer(refuse = false) {
  const received: string[] = [];
  const server = net.createServer((s) => {
    let data = false;
    let buffer = '';
    s.write('220 test\r\n');
    s.on('data', (d) => {
      buffer += d.toString();
      if (data) {
        if (!buffer.includes('\r\n.\r\n')) return;
        received.push(buffer);
        buffer = '';
        data = false;
        s.write('250 queued\r\n');
        return;
      }
      for (let i = buffer.indexOf('\r\n'); i >= 0; i = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (/^RCPT/i.test(line) && refuse) s.write('550 no such user\r\n');
        else if (/^DATA/i.test(line)) {
          data = true;
          s.write('354 go\r\n');
        } else if (/^QUIT/i.test(line)) s.end('221 bye\r\n');
        else s.write('250 ok\r\n');
      }
    });
    s.on('error', () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as net.AddressInfo;
  return { received, url: `smtp://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) };
}

describe('email over SMTP', () => {
  const email = { channel: 'email' as const, to: 'owner@example.test', body: 'Open this link', templateKey: 'auth.password_reset', idempotencyKey: 'password-reset:1' };
  it('delivers the message with its subject, and only handles email', async () => {
    const mail = await mailServer();
    const p = createMessagingProvider({ MESSAGING_PROVIDER: 'none', SMTP_URL: mail.url, EMAIL_FROM: 'FlowLedger <no-reply@example.test>' });
    expect([p.supports('email'), p.supports('sms')]).toEqual([true, false]);
    expect(await p.send(email)).toMatchObject({ ok: true });
    expect(mail.received[0]).toContain('Subject: Reset your FlowLedger password');
    expect(mail.received[0]).toContain('Open this link');
    expect(await p.send(msg)).toMatchObject({ ok: false, retryable: false });
    await mail.close();
  });
  it('knows a refused address from a server that is down', async () => {
    const mail = await mailServer(true);
    const from = 'no-reply@example.test';
    expect(await createMessagingProvider({ MESSAGING_PROVIDER: 'none', SMTP_URL: mail.url, EMAIL_FROM: from }).send(email)).toMatchObject({ ok: false, retryable: false });
    await mail.close();
    expect(await createMessagingProvider({ MESSAGING_PROVIDER: 'none', SMTP_URL: mail.url, EMAIL_FROM: from }).send(email)).toMatchObject({ ok: false, retryable: true });
  });
});

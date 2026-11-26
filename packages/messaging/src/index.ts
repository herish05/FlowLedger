/**
 * Messaging provider abstraction. Real providers (WhatsApp Business Platform via a BSP,
 * DLT-registered SMS, email) implement `MessagingProvider` and require credentials,
 * approved templates and recipient consent. Only the mock provider exists today.
 */
export type Channel = 'sms' | 'whatsapp' | 'email';

export interface OutboundMessage {
  channel: Channel;
  to: string;
  body: string;
  /** Provider-side template id (DLT / WhatsApp approved template). */
  templateKey: string;
  /** Passed to providers that support idempotent sends. */
  idempotencyKey: string;
}

export type SendResult =
  | { ok: true; providerMessageId: string }
  | { ok: false; retryable: boolean; error: string };

export interface MessagingProvider {
  readonly name: string;
  send(message: OutboundMessage): Promise<SendResult>;
}

/**
 * Development/test provider. Never contacts anyone. Keeps an in-memory outbox and can be
 * told to fail, to exercise outage handling. Sends with the same idempotency key are de-duplicated.
 */
export class MockMessagingProvider implements MessagingProvider {
  readonly name = 'mock';
  readonly outbox: (OutboundMessage & { providerMessageId: string; at: Date })[] = [];
  private failure: { retryable: boolean; error: string } | null = null;
  private seq = 0;

  constructor(private readonly log: (line: string) => void = () => undefined) {}

  /** Simulate a provider outage until `restore()` is called. */
  simulateOutage(error = 'Provider unavailable (simulated)', retryable = true): void {
    this.failure = { retryable, error };
  }

  restore(): void {
    this.failure = null;
  }

  async send(message: OutboundMessage): Promise<SendResult> {
    if (this.failure) return { ok: false, ...this.failure };
    const existing = this.outbox.find((m) => m.idempotencyKey === message.idempotencyKey);
    if (existing) return { ok: true, providerMessageId: existing.providerMessageId };
    const providerMessageId = `mock-${++this.seq}`;
    this.outbox.push({ ...message, providerMessageId, at: new Date() });
    this.log(`[mock-messaging] ${message.channel} to ${message.to}: ${message.body}`);
    return { ok: true, providerMessageId };
  }
}

export function createMessagingProvider(kind: string, log?: (line: string) => void): MessagingProvider {
  switch (kind) {
    case 'mock':
      return new MockMessagingProvider(log);
    default:
      throw new Error(`Messaging provider "${kind}" is not configured. Only "mock" is available without credentials.`);
  }
}

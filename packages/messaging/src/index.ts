import { createTransport, type Transporter } from 'nodemailer';

/**
 * Messaging provider abstraction. Email goes out over SMTP. WhatsApp Business Platform and DLT-registered
 * SMS need an account, approved templates and recipient consent; until one is connected, `supports()` is
 * false for that channel and the apps must not offer it, queue for it or claim that anything was sent.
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
  /** False: nothing can be delivered on this channel. Ask before offering it to a person. */
  supports(channel: Channel): boolean;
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

  supports(): boolean {
    return true;
  }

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

const NOT_CONNECTED: Record<Channel, string> = {
  sms: 'SMS is not connected',
  whatsapp: 'Automatic WhatsApp messages are not connected',
  email: 'Email is not connected',
};

/** Sends email over SMTP. */
export class SmtpEmailProvider implements MessagingProvider {
  readonly name = 'smtp';
  private readonly transport: Transporter;

  constructor(
    url: string,
    private readonly from: string,
  ) {
    this.transport = createTransport({ url, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });
  }

  supports(channel: Channel): boolean {
    return channel === 'email';
  }

  async send(message: OutboundMessage): Promise<SendResult> {
    if (message.channel !== 'email') return { ok: false, retryable: false, error: NOT_CONNECTED[message.channel] };
    try {
      const info = await this.transport.sendMail({
        from: this.from,
        to: message.to,
        subject: SUBJECTS[message.templateKey] ?? 'FlowLedger',
        text: message.body,
        // The same key gives the same Message-ID, so a retried send is recognised as the same email.
        messageId: `<${message.idempotencyKey.replace(/[^\w.-]/g, '-')}@flowledger>`,
      });
      return { ok: true, providerMessageId: info.messageId };
    } catch (e) {
      const code = (e as { responseCode?: number }).responseCode;
      // 5xx: the mail server refused this address or message for good. Everything else may work later.
      return { ok: false, retryable: !(code !== undefined && code >= 500), error: code !== undefined && code >= 500 ? 'The email address was refused' : 'The email could not be sent' };
    }
  }
}

const SUBJECTS: Record<string, string> = {
  'auth.verify_email': 'Confirm your email address',
  'auth.password_reset': 'Reset your FlowLedger password',
  'statement.share': 'Your account statement',
  'reminder.before_due': 'Payment reminder',
  'reminder.on_due': 'Payment due today',
  'reminder.overdue': 'Payment reminder',
};

/** Nothing is connected. Never pretends that a message went out. */
export class NoMessagingProvider implements MessagingProvider {
  readonly name = 'none';
  supports(): boolean {
    return false;
  }
  async send(message: OutboundMessage): Promise<SendResult> {
    return { ok: false, retryable: false, error: NOT_CONNECTED[message.channel] };
  }
}

export interface MessagingConfig {
  MESSAGING_PROVIDER: 'none' | 'mock';
  SMTP_URL?: string;
  EMAIL_FROM?: string;
  NODE_ENV?: string;
}

/** Shared by the API and the worker, so both always agree on what can be sent. */
export function createMessagingProvider(config: MessagingConfig, log?: (line: string) => void): MessagingProvider {
  if (config.MESSAGING_PROVIDER === 'mock') {
    if (config.NODE_ENV === 'production') throw new Error('MESSAGING_PROVIDER=mock only pretends to send. It is not allowed in production.');
    return new MockMessagingProvider(log);
  }
  if (config.SMTP_URL) {
    if (!config.EMAIL_FROM) throw new Error('EMAIL_FROM is required when SMTP_URL is set');
    return new SmtpEmailProvider(config.SMTP_URL, config.EMAIL_FROM);
  }
  return new NoMessagingProvider();
}

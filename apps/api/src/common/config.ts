import { z } from 'zod';

const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().url(),
  API_PORT: z.coerce.number().int().default(4000),
  WEB_ORIGIN: z.string().url().default('http://localhost:3000'),
  PUBLIC_APP_URL: z.string().url().default('http://localhost:3000'),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  COOKIE_SECURE: bool,
  /** SMS/WhatsApp: "none" (nothing is sent, the apps say so) or "mock" (development only; writes messages to the log). */
  MESSAGING_PROVIDER: z.enum(['none', 'mock']).default('none'),
  /** Email, e.g. smtps://user:password@smtp.example.com:465. Password resets and email confirmation need it. */
  SMTP_URL: z.string().url().optional(),
  /** Sender of emails, e.g. "FlowLedger <no-reply@example.com>". */
  EMAIL_FROM: z.string().min(3).optional(),
  /** Shared secret for signed delivery webhooks. Unset = webhook endpoint disabled. */
  MESSAGING_WEBHOOK_SECRET: z.string().min(32).optional(),
  /** Server-side speech-to-text. "none" = not configured (device speech recognition can still be used). */
  SPEECH_PROVIDER: z.enum(['none', 'mock']).default('none'),
  /**
   * Financial assistant wording. "none" = deterministic answers only (default). "anthropic" = Claude words the
   * answer from the same read-only tools; credentials come from ANTHROPIC_API_KEY (or an ant profile), never code.
   */
  ASSISTANT_PROVIDER: z.enum(['none', 'anthropic']).default('none'),
  ASSISTANT_MODEL: z.string().default('claude-opus-5-5'),
  /** Reading supplier bills from attachments: "none" (off) or "anthropic" (Claude vision; key from ANTHROPIC_API_KEY). */
  OCR_PROVIDER: z.enum(['none', 'anthropic']).default('none'),
  OCR_MODEL: z.string().default('claude-opus-5-5'),
  /** Bearer token for GET /api/v1/metrics (Prometheus). Unset = endpoint disabled. */
  METRICS_TOKEN: z.string().min(24).optional(),
  /** Online payments in the customer portal: "none" (off) or "mock" (development provider; never moves money). */
  PAYMENT_PROVIDER: z.enum(['none', 'mock']).default('none'),
  /** Webhook signing secret for the payment provider (mock falls back to a key derived from JWT_ACCESS_SECRET). */
  PAYMENT_WEBHOOK_SECRET: z.string().min(32).optional(),
  /** Where uploaded attachments are stored (a backed-up volume in production). */
  STORAGE_DIR: z.string().default('./var/uploads'),
  /** Malware scanning for uploads: "clamav" (clamd over TCP) or "none" (files marked not scanned). */
  MALWARE_SCANNER: z.enum(['none', 'clamav']).default('none'),
  CLAMAV_HOST: z.string().default('127.0.0.1'),
  CLAMAV_PORT: z.coerce.number().int().default(3310),
  /** 32 random bytes, base64. Encrypts TOTP secrets at rest. Required in production. */
  MFA_ENCRYPTION_KEY: z.string().optional(),
  /** Disable rate limiting only in automated tests. */
  RATE_LIMIT_DISABLED: bool,
});

export type AppConfig = z.infer<typeof envSchema>;

export const APP_CONFIG = Symbol('APP_CONFIG');

/** Validate environment at boot; refuse to start on misconfiguration. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // Deployment files pass unset options as empty strings: treat them as not set.
  const parsed = envSchema.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== '')));
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  if (parsed.data.NODE_ENV === 'production' && !parsed.data.MFA_ENCRYPTION_KEY) {
    throw new Error('MFA_ENCRYPTION_KEY must be set in production (32 random bytes, base64)');
  }
  if (parsed.data.MFA_ENCRYPTION_KEY && Buffer.from(parsed.data.MFA_ENCRYPTION_KEY, 'base64').length !== 32) {
    throw new Error('MFA_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.MESSAGING_PROVIDER === 'mock') {
    throw new Error('MESSAGING_PROVIDER=mock only pretends to send. Use "none" in production.');
  }
  if (parsed.data.NODE_ENV === 'production' && (!parsed.data.SMTP_URL || !parsed.data.EMAIL_FROM)) {
    throw new Error('SMTP_URL and EMAIL_FROM must be set in production: without email nobody can reset a password');
  }
  if (parsed.data.NODE_ENV === 'production' && !parsed.data.COOKIE_SECURE) {
    throw new Error('COOKIE_SECURE must be true in production');
  }
  return parsed.data;
}

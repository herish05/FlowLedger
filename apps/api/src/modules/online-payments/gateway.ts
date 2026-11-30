import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export interface GatewayEvent {
  orderId: string;
  status: 'paid' | 'failed';
  providerPaymentId: string | null;
  amountPaise: number;
  failureReason: string | null;
}

/**
 * Payment provider boundary. Real providers (e.g. Razorpay, Cashfree, PayU) need a merchant account and
 * credentials; they implement this interface. The UPI PIN is entered only inside the provider's / UPI app's
 * own screens — FlowLedger never sees or collects it.
 */
export interface PaymentGateway {
  readonly name: string;
  createOrder(input: { intentId: string; amountPaise: number; description: string }): Promise<{ orderId: string; checkoutUrl: string }>;
  /** Throws unless the webhook is authentic (signature over the raw body) and fresh. */
  verifyWebhook(rawBody: Buffer, headers: { signature?: string; timestamp?: string }): GatewayEvent;
}

const TOLERANCE_MS = 5 * 60 * 1000;

/**
 * Development/test provider. Behaves like a real gateway: an order id, a hosted "checkout" page, and a
 * signed server-to-server webhook. Never moves money.
 */
export class MockGateway implements PaymentGateway {
  readonly name = 'mock';
  constructor(
    private readonly secret: string,
    private readonly publicUrl: string,
  ) {}

  async createOrder(input: { intentId: string; amountPaise: number }) {
    const orderId = `mock_order_${randomBytes(9).toString('hex')}`;
    return { orderId, checkoutUrl: `${this.publicUrl}/portal/pay/mock/${input.intentId}` };
  }

  sign(body: string, timestamp: string) {
    return createHmac('sha256', this.secret).update(`${timestamp}.${body}`).digest('hex');
  }

  verifyWebhook(rawBody: Buffer, headers: { signature?: string; timestamp?: string }): GatewayEvent {
    const ts = Number(headers.timestamp);
    if (!headers.signature || !Number.isFinite(ts) || Math.abs(Date.now() - ts) > TOLERANCE_MS) throw new Error('Stale or unsigned webhook');
    const expected = Buffer.from(this.sign(rawBody.toString('utf8'), String(headers.timestamp)), 'hex');
    const given = Buffer.from(headers.signature, 'hex');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw new Error('Bad signature');
    const b = JSON.parse(rawBody.toString('utf8')) as Partial<GatewayEvent>;
    if (typeof b.orderId !== 'string' || (b.status !== 'paid' && b.status !== 'failed') || !Number.isSafeInteger(b.amountPaise)) throw new Error('Malformed webhook');
    return { orderId: b.orderId, status: b.status, providerPaymentId: b.providerPaymentId ?? null, amountPaise: b.amountPaise!, failureReason: b.failureReason ?? null };
  }
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');

import crypto from 'node:crypto' ;

// Payment provider abstraction.
// Implementations must:
//  - initiate({ reference, amount, currency, description, callbackUrl, returnUrl, customer })
//      -> { externalId, checkoutUrl?, instructions? }
//  - confirm(externalId) -> 'SUCCESS' | 'PENDING' | 'FAILED'
//  - verifyCallback(req) -> externalId | null   (extract + authenticate the provider callback)

export class PaymentError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}



// ---------------------------------------------------------------------------
// PayDunya — Cameroon aggregator supporting MTN Mobile Money and Orange Money.
// Docs: https://developers.paydunya.com
// ---------------------------------------------------------------------------
export class PayDunyaProvider {
  constructor(env = process.env) {
    this.masterKey = env.PAYDUNYA_MASTER_KEY;
    this.privateKey = env.PAYDUNYA_PRIVATE_KEY;
    this.publicKey = env.PAYDUNYA_PUBLIC_KEY;
    this.token = env.PAYDUNYA_TOKEN || null;
    this.apiBase = 'https://app.paydunya.com/api/v1';
    this.checkoutBase = 'https://app.paydunya.com/invoice';
    if (!this.masterKey || !this.privateKey || !this.publicKey) {
      throw new PaymentError('PayDunya credentials are not configured', 500);
    }
  }

  headers() {
    const h = {
      'PAYDUNYA-MASTER-KEY': this.masterKey,
      'PAYDUNYA-PRIVATE-KEY': this.privateKey,
      'PAYDUNYA-PUBLIC-KEY': this.publicKey,
      'Content-Type': 'application/json',
    };
    if (this.token) h['PAYDUNYA-TOKEN'] = this.token;
    return h;
  }

  async initiate({ reference, amount, currency, description, callbackUrl, returnUrl, customer }) {
    const body = {
      invoice: {
        total_amount: amount,
        description,
        items: [
          {
            name: 'CTaDI SoftSkill Bootcamp Registration',
            quantity: 1,
            unit_price: amount,
            total_price: amount,
            description: '6-week bootcamp registration fee',
          },
        ],
        taxes: [],
        currency,
        custom_data: { reference },
        cancel_url: returnUrl,
        return_url: returnUrl,
        callback_url: callbackUrl,
      },
    };
    const res = await fetch(`${this.apiBase}/checkout-invoice/create`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.response_code !== '00' || !data.invoice?.token) {
      throw new PaymentError(`PayDunya invoice creation failed: ${data.response_text || res.status}`, 502);
    }
    const token = data.invoice.token;
    return {
      externalId: token,
      checkoutUrl: `${this.checkoutBase}/${token}`,
      instructions: 'Complete the payment on the PayDunya checkout page with MTN or Orange Money.',
    };
  }

  async confirm(externalId) {
    const res = await fetch(`${this.apiBase}/checkout-invoice/confirm/${encodeURIComponent(externalId)}`, {
      method: 'GET',
      headers: this.headers(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new PaymentError(`PayDunya confirm failed: ${res.status}`, 502);
    const status = String(data?.invoice?.status || '').toLowerCase();
    const amount = Number(data?.invoice?.total_amount);
    return { status: mapPayDunyaStatus(status), amount, raw: data };
  }

  // PayDunya IPN posts the invoice token; we always re-verify server-side.
  verifyCallback(req) {
    const token =
      req.body?.data?.token ||
      req.body?.token ||
      req.query?.token;
    return typeof token === 'string' && token.length > 0 ? token : null;
  }
}

function mapPayDunyaStatus(status) {
  if (status === 'completed') return 'SUCCESS';
  if (status === 'pending') return 'PENDING';
  return 'FAILED'; // failed, canceled, expired, ...
}

// ---------------------------------------------------------------------------
// Fapshi — Cameroon gateway, direct USSD push to MTN MoMo / Orange Money.
// Docs: https://docs.fapshi.com
// Sandbox: https://sandbox.fapshi.com · Live: https://live.fapshi.com
// Auth: `apiuser` + `apikey` headers on every request.
// ---------------------------------------------------------------------------
export class FapshiProvider {
  constructor(env = process.env) {
    this.apiUser = env.FAPSHI_API_USER;
    this.apiKey = env.FAPSHI_API_KEY;
    this.baseUrl = (env.FAPSHI_BASE_URL || 'https://sandbox.fapshi.com').replace(/\/$/, '');
    this.webhookSecret = env.FAPSHI_WEBHOOK_SECRET || null;
    if (!this.apiUser || !this.apiKey) {
      throw new PaymentError('Fapshi credentials are not configured', 500);
    }
  }

  headers() {
    return { apiuser: this.apiUser, apikey: this.apiKey, 'Content-Type': 'application/json' };
  }

  /** Normalize to Fapshi's expected local format, e.g. 67XXXXXXX. */
  static normalizePhone(phone) {
    let digits = String(phone || '').replace(/\D/g, '');
    if (digits.startsWith('237')) digits = digits.slice(3);
    return digits;
  }

  /** Best-effort operator detection from Cameroon prefixes. */
  static detectMedium(phone) {
    const d = FapshiProvider.normalizePhone(phone);
    // MTN: 67x, 650-654, 680-684 · Orange: 69x, 655-659, 685-689
    if (/^(67|65[0-4]|68[0-4])/.test(d)) return 'mobile money';
    if (/^(69|65[5-9]|68[5-9])/.test(d)) return 'orange money';
    return undefined; // let Fapshi auto-detect
  }

  async initiate({ reference, amount, description, customer }) {
    const phone = FapshiProvider.normalizePhone(customer.phone);
    if (phone.length < 8) throw new PaymentError('A valid phone number is required for mobile money payment', 400);

    const body = {
      amount,
      phone,
      medium: FapshiProvider.detectMedium(phone),
      name: customer.name,
      email: customer.email,
      userId: reference.replace(/[^a-zA-Z0-9\-_]/g, '-').slice(0, 100),
      externalId: reference.replace(/[^a-zA-Z0-9\-_]/g, '-').slice(0, 100),
      message: description,
    };

    const res = await fetch(`${this.baseUrl}/direct-pay`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.transId) {
      throw new PaymentError(`Fapshi direct-pay failed: ${data.message || res.status}`, 502);
    }
    return {
      externalId: data.transId,
      checkoutUrl: null,
      instructions:
        'A payment prompt has been sent to your phone. Check your mobile money app and approve the 3,100 FCFA payment.',
    };
  }

  async confirm(externalId) {
    const res = await fetch(`${this.baseUrl}/payment-status/${encodeURIComponent(externalId)}`, {
      method: 'GET',
      headers: this.headers(),
    });
    if (res.status === 400 || res.status === 404) {
      // Malformed or unknown transId — treat as failed, not retryable.
      return { status: 'FAILED', amount: null, raw: {} };
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new PaymentError(`Fapshi payment-status failed: ${res.status}`, 502);
    return { status: mapFapshiStatus(data?.status), amount: Number(data?.amount ?? data?.totalAmount) || null, raw: data };
  }

  // Webhook payload = payment-status body; verify shared secret, extract transId.
  verifyCallback(req) {
    if (this.webhookSecret && req.headers['x-wh-secret'] !== this.webhookSecret) return null;
    const body = req.body || {};
    const transId = body.transId || body.transactionId || body.id;
    return typeof transId === 'string' && transId.length > 0 ? transId : null;
  }
}

function mapFapshiStatus(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'SUCCESSFUL') return 'SUCCESS';
  if (s === 'FAILED' || s === 'EXPIRED') return 'FAILED';
  return 'PENDING'; // CREATED, PENDING
}

// ---------------------------------------------------------------------------
// FlowPay — aggregator with hosted checkout (MTN MoMo / Orange Money).
// The externalId we store is "<transactionId>:<sessionToken>" because
// confirm() needs both.
// ---------------------------------------------------------------------------
export class FlowPayProvider {
  constructor(env = process.env) {
    this.baseUrl = (env.FLOWPAY_API_BASE_URL || '').replace(/\/$/, '');
    this.publicKey = env.FLOWPAY_PUBLIC_KEY;
    this.secretKey = env.FLOWPAY_SECRET_KEY;
    this.webhookSecret = env.FLOWPAY_WEBHOOK_SECRET || null;
    if (!this.baseUrl || !this.publicKey || !this.secretKey) {
      throw new PaymentError('FlowPay credentials are not configured', 500);
    }
  }

  headers(extra = {}) {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-flowpay-public-key': this.publicKey,
      'x-flowpay-secret-key': this.secretKey,
      ...extra,
    };
  }

  async initiate({ reference, amount, currency, description, customer }) {
    const phone = FapshiProvider.normalizePhone(customer?.phone);
    const body = {
      externalReference: reference,
      amount,
      currency,
      paymentMethod: FapshiProvider.detectMedium(phone) === 'orange money' ? 'ORANGE_MONEY' : 'MTN_MOMO',
      customerName: customer?.name,
      customerEmail: customer?.email,
      metadata: { checkoutDescription: description },
    };
    if (phone.length === 9) body.customerPhone = phone;

    const res = await fetch(`${this.baseUrl}/api/v1/payments/initialize`, {
      method: 'POST',
      headers: this.headers({ 'Idempotency-Key': `pay-${reference}` }),
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.id || !data.checkout?.url) {
      throw new PaymentError(`FlowPay initialize failed: ${data.message || res.status}`, 502);
    }
    return {
      externalId: `${data.id}:${data.checkout.sessionToken}`,
      checkoutUrl: data.checkout.url,
      instructions: 'Complete the payment on the FlowPay checkout with MTN or Orange Money.',
    };
  }

  async confirm(externalId) {
    const [id, token] = String(externalId).split(':');
    if (!id || !token) return { status: 'FAILED', amount: null, raw: {} };

    const url = `${this.baseUrl}/api/v1/checkout/session/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`;
    const res = await fetch(url, { headers: this.headers() });
    if (res.status === 404) return { status: 'FAILED', amount: null, raw: {} };
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new PaymentError(`FlowPay session check failed: ${res.status}`, 502);
    return { status: mapFlowPayStatus(data.status), amount: Number(data.amount) || null, raw: data };
  }

  // Verifies the HMAC signature on the raw body, returns FlowPay's transaction id.
  verifyCallback(req) {
    if (!this.webhookSecret || !req.rawBody) return null;
    const received = String(req.headers['x-flowpay-signature'] || '').trim().replace(/^sha256=/i, '');
    const expected = crypto.createHmac('sha256', this.webhookSecret).update(req.rawBody).digest('hex');
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(received, 'hex');
    if (a.length === 0 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const id = req.body?.data?.transaction?.id;
    return typeof id === 'string' && id.length > 0 ? id : null;
  }
}

function mapFlowPayStatus(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'SUCCEEDED') return 'SUCCESS';
  if (s === 'FAILED' || s === 'CANCELLED' || s === 'EXPIRED') return 'FAILED';
  return 'PENDING'; // PENDING, PROCESSING, REQUIRES_ACTION, UNDER_REVIEW
}







// ---------------------------------------------------------------------------
// Mock provider — simulates a successful mobile-money payment for development.
// Selected with PAYMENT_PROVIDER=mock. Never enable in production.
// ---------------------------------------------------------------------------
export class MockProvider {
  constructor() {
    this.pending = new Map(); // externalId -> {reference, amount}
  }

  async initiate({ reference, amount }) {
    const externalId = `mock_${reference}`;
    this.pending.set(externalId, { reference, amount });
    return {
      externalId,
      checkoutUrl: null,
      instructions: 'DEV MODE: approve the payment via POST /api/payments/dev-confirm with the reference.',
    };
  }

  async confirm(externalId) {
    // Dev-only manual confirmation endpoint flips this.
    const entry = this.pending.get(externalId);
    if (!entry) return { status: 'FAILED', amount: null, raw: {} };
    if (entry.approved) return { status: 'SUCCESS', amount: entry.amount, raw: {} };
    return { status: 'PENDING', amount: entry.amount, raw: {} };
  }

  verifyCallback() {
    return null;
  }

  approve(externalId) {
    const entry = this.pending.get(externalId);
    if (entry) entry.approved = true;
  }
}

export function createProvider() {
  const kind = (process.env.PAYMENT_PROVIDER || 'mock').toLowerCase();
  if (kind === 'paydunya') return new PayDunyaProvider();
  if (kind === 'fapshi') return new FapshiProvider();
  if (kind === 'flowpay') return new FlowPayProvider();
  if (kind === 'mock') return new MockProvider();
  throw new PaymentError(`Unknown PAYMENT_PROVIDER: ${kind}`, 500);
}


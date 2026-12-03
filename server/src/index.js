import express from 'express';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { query, pool, REGISTRATION_FEE, CURRENCY, VALID_TRACKS } from './db.js';
import { createProvider, PaymentError } from './payments.js';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JWT_SECRET = process.env.JWT_SECRET || 'dev-only-secret-change-me';
const PROVIDER_NAME = (process.env.PAYMENT_PROVIDER || 'mock').toLowerCase();

// Supabase Storage for flyer photos — used when SUPABASE_URL + SERVICE_ROLE_KEY
// are set. Without them, photos fall back to local server/uploads/ (dev only).
const supabase =
  process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
    : null;
const FLYER_BUCKET = process.env.SUPABASE_BUCKET || 'flyers';

const app = express();
app.disable('x-powered-by');
app.use(cors({ origin: (process.env.CORS_ORIGIN || 'http://localhost:4200').split(',') }));
app.use(
  express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  }),
);
app.use(express.urlencoded({ extended: true }));
if (!supabase) app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads')));

const provider = createProvider();

// ---- auth ----
function signToken(participantId) {
  return jwt.sign({ sub: participantId }, JWT_SECRET, { expiresIn: '7d' });
}

function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    req.participantId = jwt.verify(token, JWT_SECRET).sub;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired session' });
  }
}

async function loadContext(participantId) {
  const { rows } = await query(
    `SELECT p.id, p.full_name, p.username, p.email, p.phone,
            r.id AS registration_id, r.track, r.status AS registration_status, r.completed_at,
            pay.id AS payment_id, pay.reference, pay.amount, pay.status AS payment_status,
            pay.provider_tx_id, pay.created_at AS payment_created_at, pay.confirmed_at
       FROM participants p
       LEFT JOIN registrations r ON r.participant_id = p.id
       LEFT JOIN LATERAL (
         SELECT * FROM payments WHERE registration_id = r.id
         ORDER BY created_at DESC LIMIT 1
       ) pay ON true
      WHERE p.id = $1`,
    [participantId],
  );
  return rows[0] || null;
}

function publicContext(row) {
  if (!row) return null;
  return {
    id: row.id,
    fullName: row.full_name,
    username: row.username,
    email: row.email,
    phone: row.phone,
    registration: row.registration_id
      ? {
          id: row.registration_id,
          track: row.track,
          status: row.registration_status,
          completedAt: row.completed_at,
        }
      : null,
    payment: row.payment_id
      ? {
          id: row.payment_id,
          reference: row.reference,
          amount: row.amount,
          currency: CURRENCY,
          status: row.payment_status,
          providerTxId: row.provider_tx_id,
          createdAt: row.payment_created_at,
          confirmedAt: row.confirmed_at,
        }
      : null,
    verified: row.registration_status === 'COMPLETED',
  };
}

// ------------------------------------------------------------ register ----
app.post('/api/auth/register', async (req, res) => {
  try {
    const { fullName, username, email, phone } = req.body || {};
    const name = String(fullName || '').trim();
    const user = String(username || '').trim();
    const mail = String(email || '').trim().toLowerCase();
    const tel = String(phone || '').trim();

    if (!name || name.length > 120) return res.status(400).json({ error: 'A valid full name is required' });
    if (!/^[a-zA-Z0-9_.-]{3,30}$/.test(user))
      return res.status(400).json({ error: 'Username must be 3-30 characters (letters, numbers, _ . -)' });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail))
      return res.status(400).json({ error: 'A valid email address is required' });
    if (!/^[+0-9][0-9\s().-]{6,19}$/.test(tel))
      return res.status(400).json({ error: 'A valid phone number is required' });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const p = await client.query(
        'INSERT INTO participants (full_name, username, email, phone) VALUES ($1,$2,$3,$4) RETURNING id',
        [name, user, mail, tel],
      );
      const participantId = p.rows[0].id;
      await client.query(
        "INSERT INTO registrations (participant_id, track, status) VALUES ($1, 'C/C++', 'PENDING')",
        [participantId],
      );
      await client.query('COMMIT');
      res
        .status(201)
        .json({ token: signToken(participantId), participant: publicContext(await loadContext(participantId)) });
    } catch (err) {
      await client.query('ROLLBACK');
      if (err.code === '23505') {
        const field = err.constraint?.includes('email')
          ? 'email'
          : err.constraint?.includes('username')
            ? 'username'
            : 'account';
        return res.status(409).json({ error: `An account with this ${field} already exists` });
      }
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('register error', err);
    res.status(500).json({ error: 'Registration failed' });
  }
});

// ----------------------------------------------------------------- me -----
app.get('/api/me', auth, async (req, res) => {
  try {
    res.json({ participant: publicContext(await loadContext(req.participantId)) });
  } catch (err) {
    console.error('me error', err);
    res.status(500).json({ error: 'Failed to load participant' });
  }
});

app.put('/api/me/track', auth, async (req, res) => {
  try {
    const track = String(req.body?.track || '');
    if (!VALID_TRACKS.includes(track)) {
      return res.status(400).json({ error: `Track must be one of: ${VALID_TRACKS.join(', ')}` });
    }
    await query(
      `UPDATE registrations SET track = $1
        WHERE participant_id = $2 AND status = 'PENDING'`,
      [track, req.participantId],
    );
    res.json({ participant: publicContext(await loadContext(req.participantId)) });
  } catch (err) {
    console.error('track error', err);
    res.status(500).json({ error: 'Failed to update track' });
  }
});

// ------------------------------------------------------------- payments ---
app.post('/api/payments/initiate', auth, async (req, res) => {
  try {
    const ctx = await loadContext(req.participantId);
    if (!ctx?.registration_id) return res.status(409).json({ error: 'Registration not found' });
    if (ctx.registration_status === 'COMPLETED') {
      return res.status(409).json({ error: 'Registration is already paid and completed' });
    }

    let { rows } = await query(
      `SELECT * FROM payments WHERE registration_id = $1 AND status = 'PENDING'
        ORDER BY created_at DESC LIMIT 1`,
      [ctx.registration_id],
    );
    let payment = rows[0];

    if (!payment) {
      await query(
        `UPDATE payments SET status = 'FAILED'
          WHERE registration_id = $1 AND status = 'PENDING' AND created_at < now() - interval '30 minutes'`,
        [ctx.registration_id],
      );
      const reference = `CTADI-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      const ins = await query(
        `INSERT INTO payments (registration_id, provider, reference, amount, currency, phone_number, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'PENDING') RETURNING *`,
        [ctx.registration_id, PROVIDER_NAME, reference, REGISTRATION_FEE, CURRENCY, ctx.phone],
      );
      payment = ins.rows[0];
    }

    if (payment.provider_tx_id) {
      return res.json({
        reference: payment.reference,
        amount: REGISTRATION_FEE,
        currency: CURRENCY,
        status: 'PENDING',
        checkoutUrl: payment.checkout_url,
        instructions:
          'A payment prompt was already sent to your phone. Check your mobile money app and approve the payment.',
      });
    }

    const callbackUrl =
      process.env.PAYDUNYA_CALLBACK_URL ||
      `${req.protocol}://${req.get('host')}/api/payments/webhook/${PROVIDER_NAME}`;
    const returnUrl =
      process.env.PAYDUNYA_RETURN_URL || process.env.CORS_ORIGIN?.split(',')[0] || 'http://localhost:4200';

    const init = await provider.initiate({
      reference: payment.reference,
      amount: REGISTRATION_FEE,
      currency: CURRENCY,
      description: `CTaDI SoftSkill Bootcamp registration — ${ctx.full_name} (@${ctx.username})`,
      callbackUrl,
      returnUrl,
      customer: { name: ctx.full_name, email: ctx.email, phone: ctx.phone },
    });

    await query(
      'UPDATE payments SET provider_tx_id = $1, checkout_url = $2 WHERE id = $3',
      [init.externalId, init.checkoutUrl, payment.id],
    );

    res.json({
      reference: payment.reference,
      amount: REGISTRATION_FEE,
      currency: CURRENCY,
      status: 'PENDING',
      checkoutUrl: init.checkoutUrl,
      instructions: init.instructions,
    });
  } catch (err) {
    console.error('payment initiate error', err);
    res
      .status(err instanceof PaymentError ? err.status : 500)
      .json({ error: err.message || 'Payment initiation failed' });
  }
});

async function settlePayment(paymentId) {
  const { rows } = await query(
    `SELECT pay.*, r.participant_id, r.status AS registration_status
       FROM payments pay JOIN registrations r ON r.id = pay.registration_id
      WHERE pay.id = $1`,
    [paymentId],
  );
  const payment = rows[0];
  if (!payment || payment.status === 'SUCCESS') return payment;

  const result = await provider.confirm(payment.provider_tx_id || payment.reference);

  if (result.status === 'SUCCESS') {
    if (result.amount != null && result.amount !== REGISTRATION_FEE) {
      await query(`UPDATE payments SET status = 'FAILED' WHERE id = $1`, [payment.id]);
      return { ...payment, status: 'FAILED' };
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE payments SET status = 'SUCCESS', confirmed_at = now() WHERE id = $1`,
        [payment.id],
      );
      await client.query(
        `UPDATE registrations SET status = 'COMPLETED', completed_at = now()
          WHERE id = $1 AND status = 'PENDING'`,
        [payment.registration_id],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      if (err.code !== '23505') throw err;
    } finally {
      client.release();
    }
  } else if (result.status === 'FAILED') {
    await query(`UPDATE payments SET status = 'FAILED' WHERE id = $1 AND status = 'PENDING'`, [payment.id]);
  }

  const { rows: after } = await query('SELECT * FROM payments WHERE id = $1', [payment.id]);
  return after[0];
}

app.post('/api/payments/webhook/:provider', async (req, res) => {
  res.status(200).json({ received: true });
  try {
    if (req.params.provider !== PROVIDER_NAME) return;
    const externalId = provider.verifyCallback(req);
    if (!externalId) return;
    const { rows } = await query(
      `SELECT id FROM payments WHERE split_part(provider_tx_id, ':', 1) = $1`,
      [externalId],
    );
    if (rows[0]) await settlePayment(rows[0].id);
  } catch (err) {
    console.error('webhook error', err);
  }
});

app.get('/api/payments/:reference', auth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT pay.id FROM payments pay
         JOIN registrations r ON r.id = pay.registration_id
        WHERE pay.reference = $1 AND r.participant_id = $2`,
      [req.params.reference, req.participantId],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Payment not found' });
    const settled = await settlePayment(rows[0].id);
    res.json({
      reference: settled.reference,
      status: settled.status,
      amount: settled.amount,
      currency: settled.currency,
    });
  } catch (err) {
    console.error('payment status error', err);
    res.status(500).json({ error: 'Failed to check payment status' });
  }
});

// Dev-only helper for PAYMENT_PROVIDER=mock
if (PROVIDER_NAME === 'mock') {
  app.post('/api/payments/dev-confirm', auth, async (req, res) => {
    try {
      const { rows } = await query(
        `SELECT pay.id FROM payments pay
           JOIN registrations r ON r.id = pay.registration_id
          WHERE r.participant_id = $1 AND pay.status = 'PENDING'
          ORDER BY pay.created_at DESC LIMIT 1`,
        [req.participantId],
      );
      if (!rows[0]) return res.status(404).json({ error: 'No pending payment' });
      const { rows: p } = await query('SELECT provider_tx_id FROM payments WHERE id = $1', [rows[0].id]);
      if (!p[0]?.provider_tx_id) return res.status(400).json({ error: 'Payment not initiated yet' });
      provider.approve(p[0].provider_tx_id);
      const settled = await settlePayment(rows[0].id);
      res.json({ status: settled.status });
    } catch (err) {
      console.error('dev-confirm error', err);
      res.status(500).json({ error: 'Failed' });
    }
  });
}

// --------------------------------------------------------------- flyers ---
const upload = multer({
  storage: supabase
    ? multer.memoryStorage()
    : multer.diskStorage({
        destination: path.join(__dirname, '..', 'uploads'),
        filename: (_req, file, cb) => {
          const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
          cb(null, `${crypto.randomUUID()}${ext}`);
        },
      }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    cb(null, /^image\/(jpeg|png|webp|gif)$/.test(file.mimetype));
  },
});

// Matches ApiService.uploadFlyerPhoto() -> POST /api/flyers/upload
app.post('/api/flyers/upload', auth, upload.single('photo'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'A photo image is required' });
    }

    const ctx = await loadContext(req.participantId);

    if (!ctx || ctx.registration_status !== 'COMPLETED') {
      return res.status(403).json({
        error: 'Flyer requires a completed registration'
      });
    }

    let photoUrl;

    if (supabase) {
      // 1. Compress and convert the image to WebP
      let compressedImage;

      try {
        compressedImage = await sharp(req.file.buffer)
          .rotate()
          .resize(1200, 1200, {
            fit: 'inside',
            withoutEnlargement: true
          })
          .webp({ quality: 75, effort: 4 })
          .toBuffer();
      } catch {
        return res.status(400).json({
          error: 'Invalid or unsupported image'
        });
      }

      // 2. Generate a unique storage path
      const objectPath =
        `${req.participantId}/${crypto.randomUUID()}.webp`;

      // 3. Upload compressed image to Supabase
      const { error: upErr } = await supabase.storage
        .from(FLYER_BUCKET)
        .upload(objectPath, compressedImage, {
          contentType: 'image/webp',
          upsert: false,
          cacheControl: '3600'
        });

      if (upErr) throw upErr;

      // 4. Generate public image URL
      photoUrl = supabase.storage
        .from(FLYER_BUCKET)
        .getPublicUrl(objectPath)
        .data.publicUrl;

    } else {
      // Local storage fallback
      photoUrl = `/uploads/${req.file.filename}`;
    }

    // 5. Save image URL in PostgreSQL
    await query(
      'DELETE FROM participant_flyers WHERE participant_id = $1',
      [req.participantId]
    );

    await query(
      `INSERT INTO participant_flyers
       (participant_id, photo_path)
       VALUES ($1, $2)`,
      [req.participantId, photoUrl]
    );

    return res.status(201).json({ photoUrl });

  } catch (err) {
    console.error('flyer upload error', err);

    return res.status(500).json({
      error: 'Failed to save photo'
    });
  }
});

app.get('/api/flyers/mine', auth, async (req, res) => {
  const { rows } = await query(
    'SELECT photo_path, created_at FROM participant_flyers WHERE participant_id = $1 ORDER BY created_at DESC LIMIT 1',
    [req.participantId],
  );
  res.json({ photoUrl: rows[0]?.photo_path || null });
});

app.get('/api/config', (_req, res) => {
  res.json({ provider: PROVIDER_NAME, isMock: PROVIDER_NAME === 'mock' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    return res
      .status(400)
      .json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Photo must be under 5 MB' : 'Invalid upload' });
  }
  console.error('unhandled error', err);
  res.status(500).json({ error: 'Internal server error' });
});

try {
  await query('SELECT 1 FROM participants LIMIT 1');
} catch {
  console.warn('Database not ready — run `npm run migrate` in server/ after configuring DATABASE_URL.');
}

/*const port = Number(process.env.PORT || 4000);
app.listen(port, () => console.log(`CTaDI API listening on http://localhost:${port}`));*/

//Export Express app for vercel
export default app;

//Run normally during local developement
if (process.env.NODE_ENV !== 'production'){
  const port = Number(process.env.PORT || 4000);
  app.listen(port, () => {
    console.log(`CTaDI API listening on http://localhost:${port}`);
});
}


# CTaDI — SoftSkill Bootcamp Registration Platform

Angular frontend + Node/Express + PostgreSQL backend for CTaDI SoftSkill Bootcamp registration, learning-track selection, mobile-money payment (3,100 XAF via PayDunya — MTN & Orange), verified status, and personalized attendance flyer generation.

## Quick start

```bash
# 1. Database — PostgreSQL running locally (or set DATABASE_URL to a hosted instance)
#    Create the database, e.g.: createdb ctadi

# 2. Backend
cd server
cp .env.example .env        # then edit .env (DATABASE_URL, JWT_SECRET, payment keys)
npm install
npm run migrate             # applies schema.sql
npm run dev                 # API on http://localhost:4000

# 3. Frontend (separate terminal, repo root)
npm install
npm start                   # app on http://localhost:4200
```

## Payments

- `PAYMENT_PROVIDER=fapshi` — real MTN + Orange Mobile Money via Fapshi Direct Pay
  (USSD prompt sent straight to the participant's phone). Set `FAPSHI_API_USER`,
  `FAPSHI_API_KEY`, `FAPSHI_BASE_URL` (`https://sandbox.fapshi.com` for testing,
  `https://live.fapshi.com` for production), and optionally `FAPSHI_WEBHOOK_SECRET`.
  Configure the webhook on the Fapshi dashboard to
  `https://<your-backend>/api/payments/webhook/fapshi`. Direct Pay must be activated
  on the live Fapshi account before going live.
- `PAYMENT_PROVIDER=paydunya` — PayDunya hosted checkout covering MTN & Orange.
  Set `PAYDUNYA_MASTER_KEY`, `PAYDUNYA_PRIVATE_KEY`, `PAYDUNYA_PUBLIC_KEY`,
  `PAYDUNYA_TOKEN`, and `PAYDUNYA_CALLBACK_URL` (public backend URL for IPN webhooks).
- `PAYMENT_PROVIDER=mock` (default) — dev mode. Payments stay PENDING until
  `POST /api/payments/dev-confirm` is called (the UI shows a "Dev: simulate payment" button).

The backend enforces the exact 3,100 XAF amount, verifies provider status server-side,
and blocks duplicate successful payments (unique index + transaction).

## Deployment

Recommended stack: **Supabase** (Postgres + Storage) + **Railway/Render** (API) + **Vercel** (frontend).

### 1. Database & photo storage — Supabase

1. Create a project at https://supabase.com.
2. **Database**: Project Settings → Database → Connection string → copy the
   pooler "Transaction" URL into `DATABASE_URL`.
3. **Storage**: Dashboard → Storage → create a bucket named `flyers` and set it
   to **Public**. Flyer photos upload there when `SUPABASE_URL` +
   `SUPABASE_SERVICE_ROLE_KEY` are set (Project Settings → API); without them the
   API falls back to local `server/uploads/` (dev only).
4. Run migrations once: `cd server && DATABASE_URL=<url> npm run migrate`.

### 2. Backend — Railway or Render

- Root directory: `server/`
- Build: `npm install`
- Start: `npm start` (already `node src/index.js`)
- Env vars to set on the host:

```env
DATABASE_URL=postgresql://...supabase pooler...
SUPABASE_URL=https://<project>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
SUPABASE_BUCKET=flyers
JWT_SECRET=<long random string>
CORS_ORIGIN=https://<your-frontend-domain>
PAYMENT_PROVIDER=fapshi
FAPSHI_API_USER=...
FAPSHI_API_KEY=...
FAPSHI_BASE_URL=https://live.fapshi.com
FAPSHI_WEBHOOK_SECRET=...
PORT=<provided by host>
```

### 3. Frontend — Vercel / Cloudflare Pages / Netlify

- Build command: `npm run build`
- Output dir: `dist/CTaDI/browser` (Angular 22 application builder)
- Before deploying, set the real API URL in `src/environments/environment.prod.ts`
  (`apiUrl: 'https://<your-backend>/api'`), then rebuild.
  Dev builds keep using `environment.ts` (`http://localhost:4000/api`).

### 4. Fapshi dashboard

- Webhook URL: `https://<your-backend>/api/payments/webhook/fapshi`
- Set the same value as `FAPSHI_WEBHOOK_SECRET` (sent as `x-wh-secret` header).
- Activate Direct Pay for the live environment.

---

<details><summary>Angular CLI boilerplate</summary>

This project was generated using [Angular CLI](https://github.com/angular/angular-cli) version 22.2.7.

## Development server

To start a local development server, run:

```bash
ng serve
```

Once the server is running, open your browser and navigate to `http://localhost:4200/`. The application will automatically reload whenever you modify any of the source files.

## Code scaffolding

Angular CLI includes powerful code scaffolding tools. To generate a new component, run:

```bash
ng generate component component-name
```

For a complete list of available schematics (such as `components`, `directives`, or `pipes`), run:

```bash
ng generate --help
```

## Building

To build the project run:

```bash
ng build
```

This will compile your project and store the build artifacts in the `dist/` directory. By default, the production build optimizes your application for performance and speed.

## Running unit tests

To execute unit tests with the [Vitest](https://vitest.dev/) test runner, use the following command:

```bash
ng test
```

## Running end-to-end tests

For end-to-end (e2e) testing, run:

```bash
ng e2e
```

Angular CLI does not come with an end-to-end testing framework by default. You can choose one that suits your needs.

## Additional Resources

For more information on using the Angular CLI, including detailed command references, visit the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli) page.

</details>

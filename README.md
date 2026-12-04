# Kogler Order Bridge

A small private web app that turns **Kogler Inc's purchase orders** (QuickBooks
Online) into **confirmed sales orders in Kogler Industries' Odoo**. It runs
every hour. What it does and why is in [`SPEC.md`](SPEC.md); how to set it up is
in [`DEPLOY.md`](DEPLOY.md).

## Stack

Next.js 15 (App Router, TypeScript) · Tailwind CSS 4 · Prisma 7 with Postgres ·
Auth.js (Microsoft Entra ID) · Vitest · Playwright. Every dependency is pinned
to an exact version. CI (`.github/workflows/ci.yml`) runs the audit, lint, type
check, tests, build and a browser smoke test on every push.

## Run it locally

Needs Node.js 22+, **npm 11** (`npm install -g npm@11`) and Postgres 16+.

```bash
npm install
psql -U postgres -c "CREATE ROLE bridge WITH LOGIN PASSWORD 'bridge' CREATEDB;" \
  -c "CREATE DATABASE bridge_dev OWNER bridge;" -c "CREATE DATABASE bridge_test OWNER bridge;" -c "CREATE DATABASE bridge_e2e OWNER bridge;"
cp .env.example .env   # set DATABASE_URL, TEST_DATABASE_URL, E2E_DATABASE_URL, AUTH_SECRET, TOKEN_ENC_KEY
npx prisma migrate deploy && ADMIN_EMAIL=you@example.com npm run db:seed
AUTH_DEV_LOGIN=true npm run dev   # http://localhost:3000, "Dev login" with your email
```

Point `ODOO_URL` / `ODOO_API_KEY` at a test Odoo database and the QuickBooks
keys at a sandbox company before pressing **Run now** locally.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server |
| `npm run build` | Generate the Prisma client and build |
| `npm run lint` / `npm run typecheck` | ESLint / TypeScript |
| `npm test` | Vitest against `TEST_DATABASE_URL` (migrations applied first) |
| `npm run test:e2e` | Playwright smoke test against `E2E_DATABASE_URL` |
| `npm run db:seed` | First admin from `ADMIN_EMAIL`, default settings |

## Where things are

| Path | What |
| --- | --- |
| `lib/bridge/run.ts` | One run: read POs, match products, enter and confirm orders, flag problems |
| `lib/bridge/plan.ts` | Pure rules: PO → order lines, issues, fingerprint |
| `lib/odoo/client.ts` | Odoo External JSON-2 API client |
| `lib/qbo/` | QuickBooks OAuth, token storage (encrypted), API client, PO shapes |
| `app/(app)/page.tsx` | The order log |
| `app/(app)/admin/` | Settings, Odoo and QuickBooks connections, who can sign in |
| `app/api/run/route.ts` | Hourly cron entry point (`vercel.json`) |
| `tests/helpers/fake-qbo.ts`, `fake-odoo.ts` | In-memory QuickBooks and Odoo for tests |

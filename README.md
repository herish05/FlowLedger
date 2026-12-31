# FlowLedger

**Trust people. Protect your money. Grow your business.**

FlowLedger is a digital udhaar (customer credit) ledger and financial operating system for Indian small businesses. A shopkeeper can record credit in seconds. The customer can optionally acknowledge or dispute it through a secure link. Payments, promises and polite reminders keep collections on track, and every rupee is recorded in an auditable, double-entry ledger.

> Status: feature-complete for a pilot but not launched. Built: udhaar, payments and corrections, sales and GST invoices, supplier dues, expenses, cash flow, reports, reminders, customer portal, TrustScore, assistant and admin. Still needed before real shops use it: see [the plan](docs/product/STRATEGY.md). What exists in detail: [docs/ROADMAP.md](docs/ROADMAP.md).

## Quick start

Requirements: Node 22+, pnpm 10+, Docker.

```bash
cp .env.example .env
pnpm install
pnpm db:up                      # Postgres on :55432, Redis on :56379
pnpm build:packages
pnpm db:migrate                 # applies migrations as the owner role
pnpm --filter @flowledger/api build && pnpm --filter @flowledger/api seed   # demo business
pnpm dev:api                    # http://localhost:4000/api/v1  (Swagger UI: /api/v1/docs)
pnpm dev:web                    # http://localhost:3000
pnpm dev:worker                 # reminders + promise evaluation (needs Redis)
```

Demo sign-in after seeding: `demo@flowledger.local` / `flowledger-demo-2026` (development only; the seed refuses to run in production).

## Tests

```bash
pnpm test                               # domain, contracts, API integration (real Postgres + RLS), worker
pnpm typecheck
scripts/backup-restore-check.sh         # backup → restore → verify drill
```

All 18 required scenarios map to tests. See [docs/testing/TESTING.md](docs/testing/TESTING.md).

## Deployment

Production images (all run as a non-root user):

```bash
docker build -f infrastructure/docker/Dockerfile --target api -t flowledger-api .
docker build -f infrastructure/docker/Dockerfile --target worker -t flowledger-worker .
docker build -f infrastructure/docker/Dockerfile --target migrate -t flowledger-migrate .
docker build -f infrastructure/docker/Dockerfile.web -t flowledger-web .
```

To run everything on a single server with automatic HTTPS (Postgres, Redis, migrations, API, worker, web and Caddy):

```bash
cp infrastructure/deployment/.env.production.example infrastructure/deployment/.env.production   # fill in every secret
docker compose -f infrastructure/deployment/docker-compose.prod.yml --env-file infrastructure/deployment/.env.production up -d --build
```

Platform admins are granted only from the command line, and need two-step verification before the admin panel works:

```bash
DATABASE_OWNER_URL=postgres://flowledger_owner:...@host/flowledger pnpm --filter @flowledger/api admin:grant you@example.com superadmin
```

## Repository layout

```
apps/
  api/        NestJS 11 REST API — auth, tenancy, udhaar engine, acknowledgements, payments, disputes, promises
  web/        Next.js 15 business app + public acknowledgement page
  worker/     BullMQ jobs — reminders (idempotent, live-balance checked), promise evaluation
packages/
  domain/     Pure financial logic (integer paise, IST dates, statement, FIFO allocation, credit policy, promises, reminders)
  contracts/  Zod schemas, API types, roles & permissions — shared by API and web
  database/   Drizzle schema, SQL migrations (RLS, immutability, integrity triggers), shared ledger queries
  messaging/  Messaging: SMTP email, a development mock, and "nothing connected"
docs/         PRD, architecture & ADRs, database/ER, security, testing, OpenAPI, roadmap
scripts/      ledger-integrity.sql, backup-restore-check.sh
```

## Key design decisions

- **Money is integer paise** end to end (`BIGINT` in Postgres, guarded safe integers in TS). No floats.
- **Two ledgers, one transaction.** The udhaar sub-ledger (entries, payments, allocations) and a double-entry general ledger are written atomically. Deferred DB triggers reject unbalanced journals, over-allocation and unreconciled payments.
- **Nothing is deleted or edited.** Corrections are reversals plus a replacement, with payments re-allocated automatically. The database itself refuses UPDATE/DELETE on posted financial data.
- **Isolation twice:** org-scoped authorization in the API, plus Postgres row-level security on a restricted role.
- **Honest trust signals.** Unacknowledged entries are always shown as pending. Phone OTP proves the customer controls the number, not who they are. Behaviour indicators are private to each business, explainable, and never a credit score.

## What needs real credentials

- **Email** (`SMTP_URL`, `EMAIL_FROM`): required in production for password resets.
- **SMS and automatic WhatsApp:** no real provider yet. Until then the shop sends reminders from its own WhatsApp ("Send today" on the Reminders page).
- **Online payments:** only a development mock. A real gateway needs a merchant account.

After an update, run `pnpm db:migrate` before starting the API.

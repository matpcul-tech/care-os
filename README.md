# CareCircle: Family Care Coordination

A care coordination app for families. Shared medications, appointments, care tasks, a document vault, and an AI assistant. CareCircle is the family companion to CareIQ for community health centers.

**Live app:** [carecircleos.vercel.app](https://carecircleos.vercel.app)

## Features in this repo

- Shared medications, with a taken log
- Shared appointments and care tasks
- Document vault encrypted at rest with AES-256-GCM (server key), stored in Neon Postgres
- Care circle invites. Only the patient or an admin can add members
- Sign-in with email and password, optional MFA, and password reset
- AI chat that redacts common identifiers and blocks Social Security numbers, dates of birth, and tribal IDs before a model call
- Access log. Every view and change of a patient's records through the app is stored with who, which patient, and when. If a view cannot be logged, the family is not shown it (alerts and the patient's own screens still open)
- Circle roles enforced on the server: viewers read, caregivers add and edit, the patient and admins delete
- Signed alert intake from CareIQ (`/api/alerts`)
- Optional SMS and email alerts when those providers are configured

Not in this repo: on-device encryption, community-held keys, an electronic health record connection, remote patient monitoring time tracking, billing, or browser push notifications.

## Data and auth

CareCircle runs on **Neon Postgres** through `@neondatabase/serverless` (`src/lib/neon-compat.ts`). Sign-in verifies bcrypt password hashes and issues signed HMAC-SHA256 access and refresh tokens (`AUTH_SECRET`). Browser queries go through authenticated `/api/db/[...path]` routes that check circle membership on the server.

## Quick start

```bash
git clone https://github.com/matpcul-tech/care-os.git
cd care-os
npm install
cp .env.example .env.local   # set DATABASE_URL, AUTH_SECRET, VAULT_KEY_HEX
npm run dev
```

Open http://localhost:3000.

Providers for AI, email, and SMS are swappable by env (`LLM_PROVIDER`, `EMAIL_PROVIDER`, `SMS_PROVIDER`), including a self-hosted local model via `LLM_PROVIDER=openai`.

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm run build` | Production build |
| `npm run typecheck` | TypeScript check |
| `npm test` | Node test suite |

## Docker

The app ships a `Dockerfile` (standalone Next.js output):

```bash
docker build -t carecircle .
docker run -p 3000:3000 --env-file .env.local carecircle
```

The `self-host/` folder holds an older Docker Compose stack written for the previous Supabase data layer. It is kept for reference and is not the current Neon setup.

## Project structure

```
src/app/                  Next.js routes (landing, login, signup, dashboard, API)
src/components/           Family monitor and dashboard screens
src/lib/                  Neon client, auth, audit, vault crypto, model provider
supabase/migrations/      Postgres schema (SQL migrations)
test/                     Node test suite
```

## Routes

| Path | Description |
|---|---|
| `/` | Marketing page |
| `/login` | Family member sign in |
| `/signup` | Join a circle with an invite |
| `/app` | Family page |
| `/dashboard` | Family monitor (readings, tasks, chat, vault) |

## Tech stack

- Next.js 14 and React 18
- Neon Postgres
- bcryptjs and signed session tokens
- Lucide React icons
- Model calls through the provider layer in `src/lib` (Anthropic by default, or an OpenAI-compatible endpoint)
- Deployed on Vercel

## Pricing

The marketing page says CareCircle is free for families. There is no billing code in this repo. Paid tiers are not implemented.

## License

MIT

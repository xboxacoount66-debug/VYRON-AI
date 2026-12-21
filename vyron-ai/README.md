# VYRON AI 1.0 — Intelligence redefined.

## Architecture
Browser (plain HTML/CSS/JS) → Cloudflare Worker `/api/*` → AI provider, with D1 for storage.
The browser never talks to the AI provider and never holds an API key.

| File | Job |
|---|---|
| `src/index.js` | Routes: config, chat, conversations, memories |
| `src/chat.js` | Context, streaming, saving, regenerate |
| `src/ai.js` | Provider adapters (Workers AI, Anthropic, OpenAI-compatible) |
| `src/prompts.js` | VYRON personality and tool instructions |
| `src/security.js`, `src/files.js` | Access code, validation, rate limits, upload checks |
| `public/` | Interface (`js/thread.js` is the streaming chat thread) |
| `schema.sql` | D1 tables |

**How AI works:** the Worker saves your message, builds the system prompt + saved memories + up to 30
recent messages, calls the provider, and streams the reply back as server-sent events.

## Setup and deploy
Needs Node 22+ and a free Cloudflare account. Run inside this folder.

1. `npm install`
2. `npx wrangler login`
3. The VYRON D1 database has already been created and its schema applied for this deployment. The database ID is already configured in `wrangler.toml`. If deploying to a different Cloudflare account, create a new D1 database and replace the ID.
4. `npm run db:remote` only if you are deploying to a different/new database; the existing VYRON database already has the schema.
5. `npm run deploy`
6. `npx wrangler secret put ACCESS_CODE` (set a long, unique access code; you type it to unlock the app). This creates/updates the Worker secret.

Open the URL that deploy printed.

**Local:** copy `.dev.vars.example` to `.dev.vars`, set `ACCESS_CODE`, then `npm run db:local` and `npm run dev`.
Workers AI calls still go to Cloudflare, so log in first.

## API configuration
**Default: Cloudflare Workers AI.** No API key; uses your account's free daily allowance. Text only.

**Anthropic** (reads images and PDFs): in `wrangler.toml` set `AI_PROVIDER = "anthropic"` and
`AI_MODEL = "claude-sonnet-5-5"`, run `npx wrangler secret put ANTHROPIC_API_KEY`, then deploy.

**OpenAI or compatible:** `AI_PROVIDER = "openai"`, `AI_MODEL` = a model id from your provider,
`npx wrangler secret put OPENAI_API_KEY`, and `OPENAI_BASE_URL` for non-OpenAI services.
PDF and image support depends on the model.

**Several models in Settings:** `AI_MODELS = "anthropic:claude-sonnet-5-5,openai:your-model-id"`.

Other variables: `SYSTEM_PROMPT`, `MAX_TOKENS`, `RATE_LIMIT_PER_MINUTE` (default 20).
Paid providers charge per use; set a spending limit with them.

## Limits of version 1.0
- Single owner: one access code, no user accounts.
- Memories are added by you (Settings, or "Remember" on a message); nothing is extracted automatically.
- Uploads: 3 files per message; TXT 200 KB, PDF and images 1 MB; stored in D1.
- Adding a provider: one entry in `src/ai.js`. Adding a tool: `public/js/tools.js` and `src/prompts.js`.

## Tests
`npm test` covers the backend with a fake provider and an in-memory database. Run it before and after updates.

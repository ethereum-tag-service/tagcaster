# Tagcaster

Tagcaster is hashtags on Farcaster.

Tagcaster is a Farcaster app built on the [Ethereum Tag Service (ETS)](https://github.com/ethereum-tag-service/ets). It writes each hashtagged cast to ETS as a tagging record credited to its author, and pays the fees through its own ETSChannel.

Viewer: [tagcaster.app](https://tagcaster.app) · Farcaster: [@tagcaster](https://farcaster.xyz/tagcaster)

## How it writes

One write path, no ETS service in between:

1. The hub listener enqueues each cast with hashtags (cast hash, fid, tags, the first 101 or 102 characters of the text, the cast timestamp) in `tag_jobs`. It resumes from the last handled hub event id (`hub_cursor`).
2. The direct submitter checks that the Farcaster app shows the cast (see [Hidden casts](#hidden-casts)), then resolves each fid to the cast author's address and username (Neynar, cached).
3. It builds one `AuthorizedTagRequest` per author, with target data on each record (see below), signs it as the channel's authorized signer (ASSERTED attribution), and stores it in `signed_requests` before broadcasting.
4. It sends `ETSChannel.applyTags` from Tagcaster's own wallet (SPONSORED funding: fees come from the channel's ETH balance) and confirms by receipt.

The idempotency rules are in the header of [`src/submitter/submitter.ts`](./src/submitter/submitter.ts).

## Hidden casts

The Farcaster app does not show casts from some accounts: the cast is on the network, but `farcaster.xyz` answers "Cast 0x… is not available". Tagcaster writes no record for such a cast (`src/submitter/castVisibility.ts`).

- Before signing, the submitter asks the Farcaster app API for each cast: `GET {FARCASTER_APP_API_URL}/v2/thread-casts?castHash=0x…` (no key; undocumented). The answer is `visible` (the cast is in the response), `hidden` (the "is not available" error, HTTP 404) or `unknown` (timeout after 5 s, network error, HTTP 429 or 5xx, an empty result, any other response).
- `visible`: the record is written.
- `hidden` or `unknown`, job younger than `TAGCASTER_HIDDEN_CAST_GRACE_SECONDS` (default 600): the job waits and is checked again. It waits as long as it is old, at least 5 and at most 60 seconds, and never past the end of the grace period: a job first checked when queued is checked again at about 5, 10, 20, 40 and 80 seconds, then every 60 seconds. The age counts from when the job was queued.
- `hidden`, job at or past the grace period: the job ends with status `SKIPPED` and `last_error` `skipped: cast is not shown in the Farcaster app`. No record is written. `ets_tc_jobs_skipped_hidden_total` counts these; they are not failures.
- `unknown`, job at or past the grace period: the record is written. An API outage delays records by the grace period and does not stop them. `ets_tc_cast_visibility_fail_open_total` counts these.
- A job already in a signed request is not checked. A job that passed the check (visible, or written after an `unknown`) is not checked again. A skipped cast is not queued again.
- A waiting job is `PENDING`, so `ets_tc_jobs_oldest_pending_age_seconds` can read up to about the grace period when the queue is healthy.
- `TAGCASTER_SKIP_HIDDEN_CASTS=false` turns the check off: no API calls, every hashtagged cast is written.

## Target data

Each new record carries [ETS Target Metadata v0](https://github.com/ethereum-tag-service/ets/blob/main/docs/architecture/ADR-002-AUTONOMOUS-TARGET-METADATA.md) for its cast (`src/submitter/targetData.ts`):

| Field | Value |
|-------|-------|
| `title` | `@username: <excerpt>`. The excerpt is the cast text on one line, at most 100 characters, cut at a word boundary with a trailing `…`. The title is at most 256 UTF-8 bytes. Without cast text: `Cast by @username` |
| `publishedAt` | The cast's timestamp, UTC (`YYYY-MM-DDTHH:mm:ssZ`) |
| `contentType` | `application/vnd.farcaster.cast` |
| `semanticType` | `https://schema.org/SocialMediaPosting` |

- `description`, `image` and `language` are not written.
- The excerpt is stored onchain and stays there if the cast is deleted. Farcaster keeps @mentions outside the cast text, so the excerpt does not show them.
- A record whose author has no username is sent with empty target data (`targetDataVersion: 0`, `0x`). So is a record whose metadata fails the vendored v0 validator. A job queued before this feature has no stored text or timestamp: its title is `Cast by @username` and it has no `publishedAt`. A job whose author was resolved before this feature has no stored username and is sent with empty target data. Records already onchain are not backfilled.
- The username is stored with the job when the author is resolved and is not looked up again. Target data is built once, before signing; a rebroadcast sends the stored bytes.
- Cost: ETS charges a flat `targetDataFee` per record with target data (0.0001 ETH on Base Sepolia) on top of the tagging fee (0.0001 ETH per tag). A one-tag cast costs 0.0002 ETH instead of 0.0001 ETH. Both come from the channel's ETH balance.
- Request planning reads `taggingFee` and `targetDataFee` from ETS and `maxFeePerRequestWei` from the channel policy, and keeps each request's estimated fee within the lower of `TAGCASTER_MAX_TOTAL_FEE_WEI` and `maxFeePerRequestWei`, and its target data within 16,384 bytes. A record that does not fit starts the next request. The estimate covers ETS protocol fees only (`taggingFee`, `targetDataFee`), not channel plugin fees; the channel's onchain quote decides, and a request it rejects for the fee ceiling pauses the submitter.
- A record that alone is over the fee ceiling with target data, and within it without, is sent with empty target data (logged as a warning).

## Quick Start

```bash
fnm use 22            # Node 22 (.nvmrc)
corepack pnpm install
corepack pnpm typecheck
corepack pnpm test
```

Run the processor (needs Postgres, an RPC, `TAGCASTER_SIGNER_KEY`, `TAGCASTER_CHANNEL_ADDRESS`, `NEYNAR_API_KEY`):

```bash
corepack pnpm db:migrate
corepack pnpm dev
```

`TAGCASTER_SIGNER_KEY` is required in every mode, including listener-only (`FARCASTER_BATCHING_ENABLED=false`): config loading fails without it.

`corepack pnpm db:migrate` applies `drizzle/migrations` (the schema); run it against an empty database.
On Fly, migrations run before each release, and a failed migration keeps the running version.

## Deploy

The processor is a Node 22 service with a `Dockerfile` and needs a Postgres database, so it runs anywhere that can run a container. Run `node dist/migrate-cli.js` before starting a new version.

The Tagcaster staging instance runs on Fly.io (`fly.toml`, `scripts/deploy-flyio.sh staging`). The script's secret handling is described in [CLAUDE.md](./CLAUDE.md#cloud-deploy-note).

## Prerequisites

- Node.js 22, pnpm via corepack (`packageManager` in package.json)
- PostgreSQL (default port 5434)
- An RPC for Base Sepolia, or a local Anvil fork
- Farcaster Hub access (`FARCASTER_HUB_URL`) and a Neynar API key
- An ETSChannel whose policy authorizes the signer, with SPONSORED funding and ASSERTED attribution on

## Configuration

All settings are environment variables. [`.env.example`](./.env.example) lists them.

| Variable | Required | Description |
|----------|----------|-------------|
| `TAGCASTER_SIGNER_KEY` | Yes, in every mode | The channel's authorized signer key. Signs every request. Required even listener-only |
| `TAGCASTER_SUBMITTER_KEY` | No | Wallet that sends `applyTags` and pays gas. Default: the signer key |
| `TAGCASTER_CHANNEL_ADDRESS` | Yes | The Tagcaster ETSChannel |
| `NEYNAR_API_KEY` | Yes | Neynar API for fid to address and username resolution |
| `FARCASTER_HUB_URL` | Yes | Farcaster hub endpoint |
| `ENVIRONMENT` | No | `local`, `baseSepolia`, `staging`, `production`. Contract addresses ship for `baseSepolia` and `staging` |
| `ETS_CORE_ADDRESS`, `ETS_TOKEN_ADDRESS`, `ETS_TARGET_ADDRESS` | No | Override the vendored addresses |
| `TAGCASTER_ENABLED` | No | Run the Farcaster listener |
| `FARCASTER_BATCHING_ENABLED` | No | Run the direct submitter. `false`: casts are queued only |
| `TAGCASTER_DRY_RUN` | No | Sign and simulate each request; never broadcast |
| `TAGCASTER_MAX_TOTAL_FEE_WEI` | No | Fee ceiling signed into each request (default 1e16). Covers tagging fees and target-data fees |
| `TAGCASTER_REQUEST_DEADLINE_SECONDS` | No | Request deadline (default 600) |
| `TAGCASTER_SKIP_HIDDEN_CASTS` | No | Write no record for a cast the Farcaster app does not show (default `true`). `false`: no check, no API calls |
| `TAGCASTER_HIDDEN_CAST_GRACE_SECONDS` | No | Job age from which the check is final: hidden is skipped, unknown is written (default 600) |
| `FARCASTER_APP_API_URL` | No | Farcaster app API for the check (default `https://api.farcaster.xyz`) |
| `BATCH_MAX_CASTS`, `BATCH_POLL_MS` | No | Jobs claimed per cycle (20), idle poll (1000 ms) |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | No | Postgres (defaults `localhost`, `5434`, `tagcaster`) |

## Commands

| Command | Purpose |
|---------|---------|
| `pnpm dev` | Start the processor (tsx) |
| `pnpm build` | Compile to `dist/` |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm test` | `vitest run` |
| `pnpm test:dist` | Build, then import every `dist/` module under plain node (CI runs it) |
| `pnpm db:migrate` | Apply migrations (`src/migrate-cli.ts`; `node dist/migrate-cli.js` in the image) |
| `scripts/fork-test.sh` | Fork and Postgres integration tests (opt-in) |
| `scripts/deploy-flyio.sh staging [--unset-obsolete-secrets]` | Stage secrets and deploy to Fly.io; optionally unset obsolete secrets |
| `node scripts/setup-v2-channel.mjs [--execute]` | Plan, and with `--execute` send, the v2 channel setup and the move of the 2026-11-25 channel's balance (`docs/RUNBOOK.md`, Cutover to ETS Base Sepolia v2). Owner key from `TAGCASTER_OWNER_KEY` |

## Monitoring

Metrics server on port 9092: `GET /metrics` (Prometheus, `ets_tc_*`), `GET /health` (submitter running).

- `scripts/monitoring/tc-metrics.sh` — live metrics, with an optional filter
- `scripts/monitoring/tc-queue-depth.sh` — `tag_jobs` and `signed_requests` counts by status
- `node scripts/daily-check.mjs` — balances, health, queue and last confirmed transaction of the live instance; exit 1 when something needs attention. `--json` carries one summary, `health.status` (`ok`, `degraded`, `down`)
- `node scripts/health-watch.mjs` — runs the daily check and posts to Discord when the status changes (`docs/RUNBOOK.md`, Alerts)

Operating the live instance (start/stop, balances, failed jobs, signer rotation): [docs/RUNBOOK.md](./docs/RUNBOOK.md).

## Vendored ETS code

`src/vendor/` holds copies of the ETS code Tagcaster imports. Each file names its source path and ETS commit in a header comment.

| Directory | ETS source | ETS commit |
|-----------|-----------|-----------|
| `src/vendor/channel-api-types/` | `packages/channel-api-types/src` (request types, hashing, target data, hash fixtures) | `7ae6315d5cf16a8b726775044c89d9f58db539ad` |
| `src/vendor/config/` | `packages/config/src` (`ETSConfig` only) | `b713845e208a56a45bc5f79c54fc5969001032a6` |
| `src/vendor/contracts/` | `packages/contracts/src/deployments.public.ts` (Base Sepolia v2 addresses) and `abis.ts` with the JSON ABIs in `abi-data/` | `7ae6315d5cf16a8b726775044c89d9f58db539ad` |

## web/

`web/` is the Tagcaster viewer: a read-only Next.js app that shows Farcaster casts Tagcaster tagged onchain. It is a separate package with its own `package.json` and `pnpm-lock.yaml`, not a workspace member, and is not part of the processor image (`.dockerignore` excludes it). It deploys on Vercel with project root directory `web/`. A merge to `main` builds a production deployment but does not put it live: tagcaster.app is released by promoting a deployment by SHA, with owner approval ([runbook](./docs/RUNBOOK.md#release-the-viewer-tagcasterapp)). Environment variable names are in `web/.env.example`. It reads tagging records from the ETS subgraph, server-side only.

- `SUBGRAPH_URL` is the GraphQL endpoint and never carries an API key. Testnet uses The Graph gateway deployment URL in `web/.env.example`; Graph Studio is a key-free fallback.
- `SUBGRAPH_API_KEY` is required when `SUBGRAPH_URL` is `https://gateway.thegraph.com/…`. It is sent as `Authorization: Bearer <key>` to that host only, over https on the default port, and ignored for any other URL. A `SUBGRAPH_URL` on any host with a key-shaped path segment or userinfo fails config, as does a gateway URL over http or on another port.
- Site pages are in `web/app/(site)` (a route group: URLs unchanged), with the site header. The Farcaster mini app's slim pages are in `web/app/mini`: `/mini` (every tag, most used first, 20 at a time with "Show more tags"), `/mini/tag/<name>` and `/mini/about`, with no site header or search and no app header (Farcaster's bar shows the name). Every slim screen but `/mini/about` has an info button (circled i, "About Tagcaster") at the right of its first row (`web/app/mini/MiniShell.tsx`); the mini app's 16 px type scale is set on its pages' `<main>` only. Hashtag and about links stay on `/mini`; tagger links open the site. Slim pages are `noindex`, with a canonical link to the site page. Both show the testnet notice. `/mini` pages send no page views and nothing to GA4. Each page load sends Vercel Web Analytics one `miniapp_open` event with two fields: `surface` (`farcaster` or `web`) and `entry` (the client's `location.type`, `other`, or `web`). No other context field and no query string is sent (`web/lib/mini/analytics.ts`). Production only.
- Subgraph requests refuse redirects. A refused key or a reached spending cap (the gateway answers HTTP 200 with `errors`, or 401/402/403) fails with code `upstream_auth` and is never cached; its message is fixed text naming `API key` or `billing`, with no upstream text. Error messages never contain the URL path or the key.

## Not wired yet

- **Deploy from CI.** There is no deploy workflow. Processor deploys run `scripts/deploy-flyio.sh` by hand, and viewer releases are promoted by hand (see `docs/RUNBOOK.md`).
- **Dashboards and alerts.** None ship with this repo (`ets-ipxu`).

## Related Documentation

- [CLAUDE.md](./CLAUDE.md) — development context
- [SPEC.md](./SPEC.md) — public interface

## License

[MIT](./LICENSE)

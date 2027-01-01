<!-- last-reviewed: 2026-11-27 -->
# Tagcaster - Claude Context

Agent rules for this repo are in [AGENTS.md](./AGENTS.md).

## Overview

Tagcaster is a Farcaster app built on [ETS](https://github.com/ethereum-tag-service/ets). It writes each hashtagged cast to ETS as a tagging record credited to its author, and pays the fees through its own ETSChannel, calling `ETSChannel.applyTags` directly. It has no protocol role, and no ETS service is in the write path.

> **Target data**: each new record carries ETS Target Metadata v0 for its cast (`title`, `publishedAt`, `contentType`, `semanticType`), built and validated before signing (`tagcaster-u4g`). See [Target data](#target-data).

This repo was split out of the ETS monorepo (`apps/tagcaster-processor`) at ETS commit `b713845e208a56a45bc5f79c54fc5969001032a6`. ETS code it needs is vendored under `src/vendor/` (see README). The contracts and channel-api-types copies are from ETS `7ae6315d5cf16a8b726775044c89d9f58db539ad`, ETS Base Sepolia v2 (`tagcaster-qg3`).

> **ETS v2** (deployed 2026-12-17): `applyTags` takes AuthorizedTagRequest version 2, whose last signed field is `requestSigner` (the signer key's address), under EIP-712 domain version `2`. Replay protection is `ETSChannel.requestHashConsumed(bytes32)`; the policy plugin no longer has `isRequestHashConsumed`. The cutover steps are in [docs/RUNBOOK.md](./docs/RUNBOOK.md#cutover-to-ets-base-sepolia-v2).

## Quick Reference

| Command | Purpose |
|---------|---------|
| `corepack pnpm install` | Install (Node 22, `fnm use 22`) |
| `corepack pnpm typecheck` | `tsc --noEmit` |
| `corepack pnpm test` | `vitest run` |
| `corepack pnpm test:dist` | Build, then import every `dist/` module under plain node (`scripts/dist-smoke.mjs`; CI runs it) |
| `corepack pnpm dev` | Start the processor |
| `corepack pnpm db:migrate` | Apply `drizzle/migrations` (`src/migrate-cli.ts`; `node dist/migrate-cli.js` in the image) |
| `./scripts/fork-test.sh` | Fork + Postgres integration tests (Anvil fork of Base Sepolia, throwaway Postgres; opt-in) |
| `./scripts/deploy-flyio.sh staging` | Stage Fly.io secrets and deploy |
| `node scripts/daily-check.mjs` | Read-only check of the live instance: balances, health, queue, last confirmed tx (runbook: `docs/RUNBOOK.md`) |
| `node scripts/health-watch.mjs --dry-run` | Run the check and show what the Discord alert would say; sends nothing |
| `node scripts/bot-replies.mjs --room` | Run the bot's hard casts through the model; posts nothing (runbook: [Bot replies](./docs/RUNBOOK.md#bot-replies)) |
| `with-secrets ets -- node scripts/setup-v2-channel.mjs` | Plan the v2 channel setup (txs 1–7) and the move of the 2026-11-25 channel's balance (8–9); sends nothing. `--execute` sends, with owner approval |
| `cd web && corepack pnpm install --frozen-lockfile && corepack pnpm typecheck && corepack pnpm lint && corepack pnpm test && corepack pnpm build` | Viewer app gate (`web/`, own lockfile; CI job `web`) |

## Architecture

```
[Farcaster Hub] → [FarcasterListener] → [CastProcessor] → tag_jobs (raw cast: castHash, fid, tags, clipped text, timestamp)
   (resume: hub_cursor fromId)                                  ↓
                                                     [DirectSubmitter loop]
                         cast shown in the Farcaster app? hidden → SKIPPED (no record)
                         fid → tagger + username (Neynar, cached) · target data per record
                         one AuthorizedTagRequest per tagger, within the size limits and fee ceiling
                         signed by the channel's authorized signer (ASSERTED) → signed_requests
                                                                ↓
                         ETSChannel.applyTags from Tagcaster's wallet (SPONSORED) → receipt → CONFIRMED
```

The write path is `src/submitter/`. The header of `src/submitter/submitter.ts` states the idempotency rules.

### Components

| Component | Purpose |
|-----------|---------|
| `FarcasterListener` | Wires the hub connection, health monitor and cast processor |
| `FarcasterConnection` | Hub subscription with reconnect; resumes from `hub_cursor` |
| `CastProcessor` | Extracts hashtags, enqueues the raw cast in `tag_jobs` with its clipped text and timestamp |
| `DirectSubmitter` | Drops casts the Farcaster app hides, resolves taggers and usernames, builds target data, builds and signs requests, broadcasts, confirms |
| `runSubmitterLoop` | Supervised loop: poll, pause backoff, graceful stop |

## Project Structure

```
.
├── src/
│   ├── submitter/      # Direct write path: request building, chain gateway, store, loop
│   ├── handlers/       # Farcaster listener, connection, cast processor, stream health
│   ├── stores/         # TagJobStore (ingest + queue counts), HubCursorStore
│   ├── db/             # Drizzle schema + connection
│   ├── config/         # Configuration (env → Config)
│   ├── utils/          # Logger, metrics, RPC transport, hashtag extraction
│   ├── vendor/         # Vendored ETS code (do not edit; re-vendor)
│   ├── server.ts       # Metrics + health server
│   ├── migrate.ts      # Migration library (runMigrations, push guard, error chain)
│   ├── migrate-cli.ts  # Migration entry (Fly release_command: node dist/migrate-cli.js)
│   └── index.ts        # Main entry point
├── web/                # Viewer app (Next.js, Vercel); own package.json + lockfile, not in the Docker image
├── drizzle/migrations/ # Schema migrations (the schema of record)
└── scripts/
    ├── monitoring/     # tc-metrics.sh, tc-queue-depth.sh
    ├── db-push.ts      # Legacy schema push (writes no migration journal); not used
    ├── dist-smoke.mjs  # Load the built dist/ graph under plain node (pnpm test:dist)
    ├── fork-test.sh    # Fork + Postgres integration tests
    ├── topup-channel.mjs     # Channel top-up (VPS timer)
    ├── daily-check.mjs       # Read-only check of the live instance
    ├── health-watch.mjs      # Daily check → Discord on status change
    ├── bot-replies.mjs       # @tagcaster replies to tagged casts; drafts unless --live
    ├── bot/                  # The bot's rules (logic.mjs), voice (voice.md) and hard casts
    ├── setup-v2-channel.mjs  # v2 channel setup, plan then --execute (tagcaster-qg3)
    └── deploy-flyio.sh # Fly.io deploy
```

## Configuration

Key environment variables (full list: `.env.example`):

| Variable | Purpose |
|----------|---------|
| `TAGCASTER_SIGNER_KEY` | **Required in every mode**, including listener-only (`FARCASTER_BATCHING_ENABLED=false`): config loading fails without it. The channel's authorized signer key; signs every request |
| `TAGCASTER_SUBMITTER_KEY` | Wallet that sends `applyTags` and pays gas. MVP default: the signer key |
| `TAGCASTER_CHANNEL_ADDRESS` | The Tagcaster ETSChannel |
| `TAGCASTER_MAX_TOTAL_FEE_WEI` | Fee ceiling signed into each request (default 1e16 = the channel's maxFeePerRequest). Covers tagging fees and target-data fees |
| `TAGCASTER_REQUEST_DEADLINE_SECONDS` | Request deadline (default 600) |
| `ENVIRONMENT` | `local` / `baseSepolia` / `staging` / `production` |
| `ETS_CORE_ADDRESS`, `ETS_TOKEN_ADDRESS`, `ETS_TARGET_ADDRESS` | Override vendored Base Sepolia addresses |
| `TAGCASTER_ENABLED` | Run the Farcaster listener |
| `FARCASTER_BATCHING_ENABLED` | Run the direct submitter (`false`: casts are queued only) |
| `TAGCASTER_DRY_RUN` | Sign and simulate each request; never broadcast |
| `NEYNAR_API_KEY` | Neynar API for fid → address and username |
| `FARCASTER_HUB_URL` | Farcaster hub endpoint |
| `BATCH_MAX_CASTS` | Jobs claimed per submitter cycle (default: 20) |
| `BATCH_POLL_MS` | Idle poll interval (default: 1000ms) |
| `TAGCASTER_SKIP_HIDDEN_CASTS` | Write no record for a cast the Farcaster app does not show (default `true`; `false`: no check, no API calls) |
| `TAGCASTER_HIDDEN_CAST_GRACE_SECONDS` | Job age from which the visibility check is final (default 600) |
| `FARCASTER_APP_API_URL` | Farcaster app API for the visibility check (default `https://api.farcaster.xyz`) |

### Viewer (web/) subgraph

`SUBGRAPH_URL` is key-free. `SUBGRAPH_API_KEY` is required for, and sent only to, `https://gateway.thegraph.com` (as `Authorization: Bearer`); it is ignored for Studio or any other URL. Redirects are refused. See the README `web/` section and `web/.env.example`.

### Viewer database

`web/` has its own Postgres (Neon via the Vercel Marketplace), separate from the processor's. Two stores, no branching: `tagcaster-web` (Production) and `tagcaster-web-preview` (Preview: every preview deployment and dev.tagcaster.app share it; no production data). Schema `web/db/schema.ts`, migrations `web/drizzle/` (additive only), client `web/lib/db` (server-only, created on first use from `DATABASE_URL`), follow storage `web/lib/db/follows.ts`, sign-in sessions `web/lib/db/sessions.ts`. `cd web && corepack pnpm db:migrate` applies migrations with `DATABASE_URL_UNPOOLED`. Steps for production and previews: [docs/RUNBOOK.md](./docs/RUNBOOK.md#website-database-migrations). Tests run the migrations on PGlite (in-process, no network).

### Viewer follow API

`GET /api/follows`, `POST /api/follows {"tag"}`, `DELETE /api/follows/<tag>` (`web/lib/follows/api.ts`; shapes and error codes in its header). The fid comes only from `verifyPersonAuth` (`web/lib/auth/session.ts`: a session token or a Quick Auth JWT, see [Viewer sign-in sessions](#viewer-sign-in-sessions)). Tags pass the strict check `hashtagProblem` in `web/lib/hashtags.ts` (32 bytes including the `#`); the key is `normalizeMachineName` from `web/lib/subgraph` (ASCII case folded only, as ETS does). Every response is `Cache-Control: private, no-store`.

- Limit: 100 follows per person (`MAX_FOLLOWS`), enforced by `follow_counts` and its CHECK constraint, updated in the same statement as the follow row (`web/lib/db/follows.ts`). Changing the limit needs a migration. `web/lib/db/__tests__/follows.postgres.test.ts` races follows on a real Postgres; opt-in with `TEST_POSTGRES_URL` (local throwaway database).
- Rate limit: 60 requests per minute per fid, fixed window in the Upstash Redis (`KV_*`, `web/lib/rate-limit.ts`). Fails open: with Redis unset or failing, requests are allowed and the failure is logged by error name.

### Viewer Following timeline

`GET /api/following[?cursor=…][&tag=…]` (`web/lib/following/api.ts`; shapes in its header): one page of records carrying any of the signed-in person's followed tags, newest first, each card with the followed tags it carries (`matched`). The fid comes only from `verifyPersonAuth`; the tag list is read from the database on every request, never from the client. `Cache-Control: private, no-store`; its own rate limit (`following`, 60 per minute per fid).

- Subgraph filter: `tags_: { machineName_in: [...] }` (`getTagsFeed`, `feedWhere` kind `tags`); `tags_machineName_in` is refused by graph-node. Up to 100 names (`MAX_FEED_TAGS`); a record with several followed tags comes back once (checked 2026-12-29, `tagcaster-88r.11`).
- Paging uses the feed's timestamp + id cursor, which does not depend on the tag set: after a follow or unfollow the next page continues from the same position with the new set.
- The slim home (`web/app/mini/FollowingHome.tsx`) opens on Following inside Farcaster with at least one follow; otherwise (no follows, outside Farcaster, list unavailable) it shows the top tags, under the title "Follow a tag" when signed in with no follows (no line under it since `tagcaster-88r.49`). Tabs Following / Top tags. The row of followed tags (one line, scrolls sideways) filters the timeline (page state, not a URL) and links to the chosen tag's slim page; the chosen chip's × unfollows (optimistic, put back with "Couldn't unfollow #X. Try again soon." on failure). Copy and layout: bead `tagcaster-88r.41` notes. Signed in, every Top tags row has a Follow / Unfollow button (`web/app/mini/TopTagFollow.tsx`, on the no-follows home and the Top tags tab; none outside Farcaster or when the list can't be read); rows and chips share one follow state (`HomeFollowsContext`), and only a tap follows. Answers read before a follow or unfollow made on the page are corrected by what the page last confirmed for that tag.
- Mini tag list (`tagcaster-88r.45`): the Top tags list is every tag, all-time counts ("318 casts", "1 cast": one record per cast), most used first, from `getAllTags` (the same cached read as the site's `/tags`), under a count line ("673 tags"). `web/app/mini/TopTags.tsx` (server) passes only `display`, `machineName` and `recordCount` per tag to `TopTagList.tsx` (client), which shows 20 rows, then 50 more per "Show more tags" (the button goes away at the end). Rows are added below, keyed by machine name: nothing already shown moves or remounts; focus goes to the first new row's link (no scroll); the count survives tab switches (the panel stays mounted). Failure and "No tags yet." states as before (no search field). Search (`tagcaster-88r.49`, `web/lib/mini/tag-search.ts`): a "Search tags" field (48 px, 16 px text, magnifier, × "Clear search" that keeps focus in the field) above the list wherever it shows, filtering the tags already in the page (no request per keystroke): a leading `#` and surrounding spaces ignored, case ignored (`toLowerCase`, looser than the follow key), names starting with the text first, then names containing it, each in list order; 20 rows, then "Show more tags"; a changed search starts at 20 again. The count line is a polite live region: "673 tags", "7 tags match", "1 tag matches", "No tags match “surfboard”.". With no match, inside Farcaster with the follow list read, and text that passes `hashtagProblem`, "Follow #surfboard" (`TopTagFollow` with `named`) follows through the home's follow state: POST with the text as typed, key `followKey` from `web/lib/mini/follows.ts` (ASCII case folded only, as `normalizeMachineName`; server-only code stays out of the bundle). Following from the search keeps the search, the field and the list mounted. A first follow on a page too short to scroll (few or no results) adds blank height below the list so the tapped row stays put (`tail` in `FollowingHome`, cleared on a tab change). Back after "Show more tags" or with a search (`tagcaster-88r.47`, `.49`): the search (`query`, at most 100 characters), the rows shown, the tab (also after a first follow) and the scroll, measured from the top of the list (what sat above it, such as the title kept after a first follow, is gone after Back), are kept in the history entry (`history.state`, key `tcMiniHome`, `web/lib/mini/home-place.ts`; read and bounded with every access guarded, so blocked history keeps nothing and breaks nothing). The search is written when the page is left (a link, `pagehide`) and by "Show more tags", not per keystroke. The server and hydration render 20 rows and an empty search; the kept search and count come in right after (`useSyncExternalStore`), and the kept scroll once those rows are on screen, unless the person taps, types or scrolls first (or 10 s pass). "← Home" and a fresh open are new entries: empty search, 20 rows at the top. Page weight with 673 tags: about 13 KB gzip for the `/mini` document (5 KB before). No link out to the site's feed. `getTopTags` is still used by the site home.
- Mini app shell (`tagcaster-88r.42`): no app header (`web/app/mini/layout.tsx`); the testnet notice is on top. Every mini screen but the info page has the info button (`InfoLink`, "About Tagcaster", 48 px) at the right of its first row (`MiniHead` in `web/app/mini/MiniShell.tsx`, 48 px tall with or without the button, flush under the notice like the home's tabs row). The home has one info element for all its states (positioned over its first row), so it neither moves nor loses focus when the row changes. After a first follow the kept "Follow a tag" title sits flush under the new tabs (the Top tags panel drops its top padding while `keepIntro` holds), so the page adds only the tabs row's 49 px above the tapped row. "See top tags" and "Find a tag to follow" open `/mini?tab=top` (`MINI_LINKS.topTags`): the home reads it once in the browser (`homeTabParam`), drops it from the URL (`history.replaceState`) and opens on Top tags when the person has follows; the server page ignores the query and the canonical stays `/mini`. The tab the person chooses is kept in the history entry (`web/lib/mini/home-place.ts`), so Back to the home opens it again, not what the query asked for (`tagcaster-88r.44` F). "← Home" is plain `/mini`. The mini type scale (body 16 px, meta 14 px, buttons 48 px) is set on the mini pages' `<main>` (`web/app/mini/mini.module.css`); the shared cast card and feed read `--tc-card-font-size`, `--tc-card-meta-size` and `--tc-button-height` with the site's sizes as fallbacks, so the site does not change. Feed's page buttons and the home's timeline buttons get Inter 16 px / 600 from the mini class `.feedButton` (Feed's `buttonClassName`), never from Feed's defaults.
- Sign-in on Farcaster web (`tagcaster-88r.51`): on Farcaster web nothing asks for sign-in until the person taps; mobile clients sign in on open as before. Web is `context.client.platformType` "web", or, without it, an iframe without a React Native webview (`hostIsWeb` in `web/lib/mini/bridge.ts`; the context is untrusted and only chooses this, never who the person is). The seam is `web/lib/mini/api-client.ts`: a request without `tap: true` uses the token Quick Auth already holds (`MiniAuth.token`) or, on web without one, returns `sign_in_needed` without calling `getToken`. Taps (Follow / Unfollow, the sign-in buttons, delete my data) may ask: one sign-in at a time per client, 2 minutes on web (`WEB_SIGN_IN_TIMEOUT_MS`), 30 s on mobile; a timeout or decline is `sign_in_failed`, shown by the control tapped. Quick Auth keeps the token in memory only, so without a stored session (next section, `tagcaster-88r.52`) every page load on web starts signed out. Signed-out web home: "Follow a tag", the "Sign in to see your tags" button, then the search and every row with Follow (no tabs or chips). The button signs in and opens Following if the person has follows, otherwise the no-follows home. A Follow tap signs in, then follows once (POST is idempotent: a followed tag stays followed); the page then becomes the signed-in home as after a first follow (Top tags, the row in place), whichever of the list and the follow answers first, and also when the follow fails after the sign-in (the list loads with the token now held; the message stays by the row). A token that ends mid-visit shows "Sign in to see your tags" in the timeline or in place of "Load older casts" instead of asking; that button stays (aria-busy) with its live region while its sign-in is out, and on success focus goes to the Following tab (paging: the same button becomes "Load older casts"). The tag page shows Follow until a tap. The tag not-found (a valid tag name, no records) shows the tag and "Sign in to see your tags" instead of "Page not found." (`tagcaster-88r.52`); the tap reads the follow list, then shows "No casts yet" with Unfollow (followed) or the plain not-found; any failure after the tap (the sign-in, or the list: 503, 429, timeout, network) keeps the button with its message, and the next tap retries without a second prompt. `sdk.context` is a comlink proxy: await it in a try, never `.catch` it (that is a call to the host).

### Viewer sign-in sessions

On Farcaster web one sign-in lasts 30 days on that browser (`tagcaster-88r.52`, owner-approved 2026-12-30): a reload, a tag page, a reopened app or a quit browser opens signed in, with no phone prompt. Mobile clients are unchanged and store nothing.

- Token: `tcs_` + 32 random bytes (crypto RNG), base64url (`web/lib/session-token.ts`, shape only; `web/lib/auth/session.ts` makes and hashes it). Never a JWT shape, so it cannot be confused with Quick Auth's.
- Table `sessions` (migration `0002`): `token_hash` (SHA-256 hex, primary key), `fid`, `created_at`, `expires_at`; indexes on fid and expires_at (`web/lib/db/sessions.ts`). The token itself is never stored, and neither it nor its hash is ever logged. The migration must be applied to the production store before promoting a deployment that has it.
- `POST /api/session` (`web/lib/session/api.ts`) → 201 `{ token, fid, expiresAt }`. Only a verified Quick Auth JWT issued at most 5 minutes ago (`iat`, `SIGN_IN_MAX_AGE_SECONDS`; 60 s of clock skew ahead) creates one, so an older token (one left in a browser's memory after "delete my data") cannot bring a session back; a session token never creates or extends one. Expiry is fixed at 30 days from sign-in, set and checked with the database's clock (`now()`). Creating one also deletes everyone's expired sessions and keeps the newest 10 per fid. Own rate limit (`session`, 10 per minute per fid); same error shapes as the other APIs; `private, no-store`.
- Every personal API (`/api/follows`, `/api/following`, `/api/me/data`) verifies with `verifyPersonAuth` (`web/lib/auth/session.ts`): `Authorization: Bearer` with a session token (shape checked before any database call; unknown, expired or deleted: 401; database down: 503, never 401) or a Quick Auth JWT (`verifyFarcasterAuth`).
- Browser: localStorage key `tcSession` (token, fid, expiry; `web/lib/mini/session-store.ts`), sent only as `Authorization: Bearer`; requests keep `credentials: "omit"`, no cookies. localStorage because the owner's storage test (2026-12-30) found cookies, partitioned or not, gone after the browser quits; localStorage survives both. Every access is guarded: blocked or full storage behaves as before sessions.
- Client order on web (`web/lib/mini/api-client.ts`): the stored session, only when its fid equals the fid the client reports (`context.user.fid`, `contextFid` in `web/lib/mini/bridge.ts`; untrusted, only a mismatch check, never sent); then the JWT in memory; then, on a tap only, sign-in. After a tapped sign-in a session is created and stored in the background; a failure there never fails or delays the tap. Another account reported: the stored session is forgotten and nothing personal is requested. A 401 for the stored session forgets it (only if it is still the stored one) and the request goes once more as signed out; 503, network errors and timeouts keep it.
- "Delete my data" (`endsSessions`): the server deletes every session of the fid (`deletePersonData`); the client waits for a session still being created (so it is deleted too), creates none from a sign-in that started before the delete ended (its own included), and forgets the stored session once the delete succeeded.
- No sign-out button yet.

### Viewer personal data and deletion

`DELETE /api/me/data` (`web/lib/person/api.ts`; 10 per minute per fid) deletes everything the viewer database holds for the signed-in fid (follows, events, the follow count and every sign-in session), through `deletePersonData` in `web/lib/db/person.ts`, the one place that does. The mini app's info page (`/mini/about`) has the "Unfollow all and delete my data" button (`web/app/mini/DeleteMyData.tsx`). The about page (`web/components/site/AboutArticle.tsx`, site and mini app; copy and design owner-approved 2026-12-30, `tagcaster-88r.41`) has a "Your data" section: its first paragraph says what is stored, that on the web it keeps you signed in for 30 days (sentence owner-approved 2026-12-30, `tagcaster-88r.52`), and where to delete it (mini and site variants), and the mini app shows the button after it. The site's "Open in Farcaster" button links to `MINIAPP_URL` in `web/lib/site.ts` (the Universal Link from farcaster.xyz/~/developers) and is hidden while that is `null`.

- A later bead that adds personal data must update both the deletion module (`deletePersonData`) and the "Your data" text. A table with a `fid` column (digests, a send log, share codes) also needs its seed in `web/lib/db/__tests__/person.test.ts` (the test fails until it has one). Deleting must also cancel a digest not yet sent.
- Changing the "Your data" wording needs owner approval.

### Viewer release

Merging to `main` does not put tagcaster.app live. Vercel (project `tagcaster-web`) builds a production deployment that stays unpromoted; a release promotes one deployment by SHA, with owner approval for each promotion. Steps, smoke checks and rollback: [docs/RUNBOOK.md](./docs/RUNBOOK.md#release-the-viewer-tagcasterapp). `dev.tagcaster.app` (branch `dev`) is not a release target.

### Database Config

| Env Var | Default | Purpose |
|---------|---------|---------|
| `DB_HOST` | localhost | Tagcaster Postgres host |
| `DB_PORT` | 5434 | Tagcaster Postgres port |
| `DB_USER` | tagcaster | Postgres user |
| `DB_PASSWORD` | — | Postgres password |
| `DB_NAME` | tagcaster | Database name |

### Signer and submitter

- The signer must be an authorized signer on the channel's ChannelApiPolicyPlugin, and must not be a tagger: a request whose signer equals its tagger resolves to SELF, not ASSERTED.
- The submitter must not be a router submitter on the channel, or `applyTags` resolves to ROUTER funding instead of SPONSORED.
- Tagging fees and target-data fees come from the channel's ETH balance; gas comes from the submitter wallet.
- The startup log prints both addresses: `[config] Tagcaster signer: 0x…; submitter: 0x…`. Keys are never printed.

### Target data

Each new record carries ETS Target Metadata v0 (`src/submitter/targetData.ts`, text rules in `src/utils/castText.ts`). No backfill.

| Field | Value |
|-------|-------|
| `title` | `@username: <excerpt>`: cast text on one line, at most 100 characters (grapheme clusters), cut at a word boundary with `…`; the title is at most 256 UTF-8 bytes. Without cast text (a job queued before migration `0004` and resolved after it): `Cast by @username` |
| `publishedAt` | Cast timestamp, `YYYY-MM-DDTHH:mm:ssZ`. Left out when the job has no timestamp (a job queued before migration `0004`) |
| `contentType` | `application/vnd.farcaster.cast` |
| `semanticType` | `https://schema.org/SocialMediaPosting` |

- `description`, `image` and `language` are not written.
- Sources: `tag_jobs.cast_text` (normalized text clipped to 101 characters, or 102 when the 101st is a space so the was-cut marker survives trimming; stored at ingest), `tag_jobs.cast_timestamp` (Unix seconds, stored at ingest), `tag_jobs.author_username` (from the Neynar response that resolves the address, stored with `tagger`, never looked up again). All three are nullable (migration `0004`).
- Empty envelope (`targetDataVersion: 0`, `0x`; no observation, no target-data fee) when the job has no username (the account has none, or its tagger was resolved before `0004`) or the metadata fails the vendored v0 validator (logged as a warning, without the cast text). No data is made up. A job queued before `0004` and resolved after it has a username but no text or timestamp: `Cast by @username`, no `publishedAt`.
- Logs never contain the cast text or the title.
- Built once, before planning and signing. The signed request stores the bytes; a rebroadcast never rebuilds them. `clientRequestId` depends on the cast hashes only.
- Fees: ETS charges `targetDataFee` per record with target data (0.0001 ETH on Base Sepolia) plus `taggingFee` per tag (0.0001 ETH). A one-tag cast costs 0.0002 ETH; before `tagcaster-u4g` it cost 0.0001 ETH. The channel balance drains faster, so the top-up timer deposits more often.
- Planning (`planRequests` in `src/submitter/request.ts`) reads `taggingFee` and `targetDataFee` from ETS core and `maxFeePerRequestWei` from the policy plugin (cached 60 s with the policy). Each request's estimated protocol fee stays within the lower of `TAGCASTER_MAX_TOTAL_FEE_WEI` and `maxFeePerRequestWei`, and its target data within 16,384 bytes; a record that does not fit starts the next request. The estimate excludes channel plugin fees; the channel's onchain quote decides, and a fee-ceiling revert pauses the submitter. A record that alone is over the ceiling with target data, and within it without, is sent with the empty envelope (`dropUnaffordableTargetData`, before signing; warning logged). With the v2 channel's limits (5 records, 5 tags per record, 25 tags per request) the largest request is 0.003 ETH, under the 0.01 ETH ceiling. One envelope is under 700 bytes (cap 2,048).
- Gas: ETS v2's quoter rejects a request whose gas estimate is above 12,582,912 (`RequestOverGasBudget`). A tag new to ETS costs 325,000 of it, a record up to 477,336 with 2,048 bytes of target data, plus 1,600,000 per request. The limits keep the worst request (5 records, 25 new tags) at 12,111,680; the arithmetic is in `scripts/setup-v2-channel.mjs`. `RequestOverGasBudget` is a content error, not a pause: jobs from a multi-record request retry alone, and a record over the budget on its own fails.

### Cloud Deploy Note

- `scripts/deploy-flyio.sh` requires `TAGCASTER_SIGNER_KEY`, `NEYNAR_API_KEY`, `ALCHEMY_API_KEY` and `TAGCASTER_CHANNEL_ADDRESS` (fly.toml turns the listener on), plus `TAGCASTER_SUBMITTER_KEY` when set. It stages them as Fly secrets through stdin and prints only sha256 fingerprints.
- `--unset-obsolete-secrets` also stages `flyctl secrets unset` for whichever of `TAGCASTER_MNEMONIC`, `TEMPORAL_API_KEY`, `TEMPORAL_NAMESPACE`, `TEMPORAL_SERVER_URL` and `TAGCASTER_DRY_RUN` exist (names only). A `TAGCASTER_DRY_RUN` secret would override fly.toml's `[env]` value. Without the flag, the script stops before staging anything if a `TAGCASTER_DRY_RUN` secret exists, and warns by name about the other obsolete secrets.
- `fly.toml` sets `TAGCASTER_DRY_RUN = 'false'`: staging broadcasts real `applyTags` on Base Sepolia (owner-approved, `tagcaster-ld6`). `'true'` signs and simulates only.
- The app reads the database from `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_NAME` only; there is no `DATABASE_URL` support. The deploy script does not stage them. Set them as Fly secrets separately (`fly postgres attach` sets only `DATABASE_URL`). Before deploying, the script checks that `DB_HOST`, `DB_USER`, `DB_PASSWORD` and `DB_NAME` exist as secret names and stops if any is missing. `DB_PORT` defaults to 5434.
- `fly.toml` is the staging config. `deploy-flyio.sh production` refuses to run: there is no production config, and a production deploy needs owner approval and its own config.

### Channel top-up

Tagging fees and target-data fees come from the channel's ETH balance. `scripts/topup-channel.mjs` refills it: when the balance of the channel in `TAGCASTER_CHANNEL_ADDRESS` (set in the timer unit: `0x067B5A74198B474Fe9381d1231E9595B98050179`, the "Tagcaster" channel on ETS Base Sepolia v2, since the cutover on 2026-12-18) is below 0.03 ETH, it calls `deposit()` with 0.2 ETH from the funder wallet (`TOPUP_FUNDER_KEY`; on ACFS, `ETS_PLATFORM_KEY` = `0xd0883EC0d40106dbf99bB457A2a97e81444df026`). It refuses a deposit that would take that wallet's deposits to the channel above 0.5 ETH in the current UTC day, counted from `ChannelFunded` events onchain. `--dry-run` decides without sending. Each run prints one JSON line; exit 1 means an error or a refused deposit.

On the VPS a systemd user timer runs it every 10 minutes (`~/.config/systemd/user/tagcaster-topup.{service,timer}`, not in this repo):

```bash
journalctl --user -u tagcaster-topup.service -o cat -n 20   # recent runs
systemctl --user disable --now tagcaster-topup.timer        # stop automatic top-ups
```

Owner-approved 2026-11-28 (`tagcaster-dw5`). Repointing it to the v2 channel, with the same funder and limits, owner-approved 2026-12-18 (`tagcaster-qg3`). Changing the threshold, amount, daily maximum or funder needs owner approval.

### Migrations

`drizzle/migrations` is the schema of record. `src/migrate.ts` applies it with drizzle-orm's node-postgres migrator (standard, no baseline), using the same `DB_*` settings as the app (`dbConnectionConfig()` in `src/db/index.ts`). The entry `src/migrate-cli.ts` exits non-zero on failure and prints the error chain (`.cause`, `AggregateError.errors`; name, code and message per level). On Fly it runs as `[deploy] release_command = 'node dist/migrate-cli.js'` before each release; a failure aborts the deploy and keeps the running version.

Guard: if `public.tag_jobs` exists but `drizzle.__drizzle_migrations` does not, the schema came from `drizzle-kit push` / `scripts/db-push.ts`. The migrator refuses it, changes nothing, and exits non-zero. Point `DB_*` at an empty database; it migrates from `0000`. Do not run `pnpm db:push` against a shared database.

## Monitoring Scripts

```bash
./scripts/monitoring/tc-metrics.sh        # Live Prometheus metrics (optional filter)
./scripts/monitoring/tc-queue-depth.sh    # tag_jobs and signed_requests counts by status
```

## Submitter Flow

1. **FarcasterListener** detects a cast with hashtags; **CastProcessor** enqueues it with its clipped text and timestamp (idempotent on cast hash).
2. **DirectSubmitter** cycle (supervised):
   - Drives every open signed request: wait on an in-flight tx, confirm if consumed, expire if provably dead, otherwise simulate and rebroadcast the same signed bytes.
   - Claims PENDING jobs (not deferred ones), drops hidden casts (below), resolves taggers and usernames, builds each record's target data, plans one request per tagger within the channel's limits and the fee ceiling, signs, persists, broadcasts, waits for the receipt.
3. A consumed request (receipt, the channel's `requestHashConsumed`, or a `RequestHashAlreadyConsumed` revert) marks its jobs CONFIRMED.
4. An open request for another channel or request version (one left on the 2026-11-25 contracts) is never driven: the submitter pauses with `ForeignOpenRequest` (`foreignRequestError` in `src/submitter/submitter.ts`).

### The bot's own casts

`CastProcessor` queues nothing for casts by @tagcaster (`TAGCASTER_BOT_FID` in `src/utils/constants.ts`): its replies name hashtags and are not tagging (`tagcaster-iuh`).

### Hidden casts

The Farcaster app does not show casts from some accounts. With `TAGCASTER_SKIP_HIDDEN_CASTS` on (default), the submitter checks each claimed cast before signing: `GET {FARCASTER_APP_API_URL}/v2/thread-casts?castHash=0x…` (`src/submitter/castVisibility.ts`; undocumented API, no key, 5 s timeout).

| Result | Job younger than the grace period | At or past it |
|--------|------|------|
| `visible` (cast in the response) | Submitted | Submitted |
| `hidden` ("Cast 0x… is not available", HTTP 404) | Deferred | `SKIPPED`, no record |
| `unknown` (timeout, error, 429/5xx, empty result, other shape) | Deferred | Submitted (fail open) |

- Grace period: `TAGCASTER_HIDDEN_CAST_GRACE_SECONDS` (default 600), counted from `tag_jobs.created_at`.
- Deferred: `not_before` = now + the job's age clamped to 5–60 s (`HIDDEN_CAST_RECHECK_MIN_SECONDS`, `HIDDEN_CAST_RECHECK_MAX_SECONDS` in `src/submitter/index.ts`), capped at the end of the grace period. From age 0: rechecks at about 5, 10, 20, 40 and 80 s, then every 60 s. The job stays PENDING with no penalty; the claim query skips it until then.
- `SKIPPED` jobs carry `last_error` = `skipped: cast is not shown in the Farcaster app`. They are final and are not failures.
- A job in a signed request is never checked. A job that passed (visible, or fail open) gets `visibility_passed_at` and is not checked again, so a job waiting on tagger resolution does not call the API on every poll.
- Job age is computed in SQL at the claim (`ClaimedJob.ageSeconds`). Do not derive it from `createdAt` in the process: `created_at` has no time zone.
- Deferred jobs are PENDING: `ets_tc_jobs_oldest_pending_age_seconds` reads up to about the grace period on a healthy queue.

## Quality of Service (QOS)

### Supervisor and pauses

- Funds and policy errors (InsufficientFunds, spend cap, API/funding/attribution mode off, signer not authorized, channel paused) and tagger-resolution outages pause the submitter. Jobs stay PENDING; retries back off from 5 s to 5 min.
- A crashed cycle backs off the same way; `ets_tc_batcher_restarts_total` counts these.
- `stop()` waits for the running cycle, so its claim is released before the database closes.

### Health Endpoint

`GET /health` (port 9092) returns submitter status:

```json
// Healthy (200)
{"status": "ok", "batcher": {"running": true, "consecutiveFailures": 0}}

// Degraded (503) - submitter not running when enabled
{"status": "degraded", "batcher": {"running": false, "consecutiveFailures": 0}}

// Degraded (503) - 3 or more cycles in a row failed or paused: nothing is being written
{"status": "degraded", "batcher": {"running": true, "consecutiveFailures": 7, "lastError": "HTTP request failed."}}
```

`lastError` is the first line of the latest failure with secrets removed (`src/utils/redact.ts`). One normal cycle clears the count.

### Health answer and alerts

- `node scripts/daily-check.mjs --json` carries `health`: `{ component: "tagcaster", status, reason, checkedAt }`. `down`: casts are not being written (`/health` not ok, a PENDING job older than 900 s, or no confirmed transaction for 6 hours). `degraded`: something else needs attention (a low balance, a failed job, the machine unreachable). `ok` otherwise. This is the answer an ETS-level roll-up reads.
- `node scripts/health-watch.mjs` runs the check and posts to Discord (`HEALTH_DISCORD_WEBHOOK_URL`, a secret) when the status changes: a bad status after 2 runs in a row, recovery on the first `ok` run, a reminder every 6 hours while not ok. State: `~/.local/state/tagcaster/health-watch.json`. Meant for a 10-minute timer on the VPS (not in this repo).

### Prometheus Metrics

| Metric | Type | Description |
|--------|------|-------------|
| `ets_tc_batcher_running` | Gauge | 1 if the submitter is running |
| `ets_tc_batcher_restarts_total` | Counter | Submitter cycles that failed and backed off |
| `ets_tc_submitter_paused` | Gauge | 1 while paused on a funds, policy or resolution error |
| `ets_tc_submitter_consecutive_failures` | Gauge | Submitter cycles in a row that failed or paused; 0 after a normal cycle; `/health` is degraded from 3 |
| `ets_tc_jobs_pending` | Gauge | PENDING jobs |
| `ets_tc_jobs_submitted` | Gauge | SUBMITTED jobs |
| `ets_tc_jobs_oldest_pending_age_seconds` | Gauge | Age of the oldest PENDING job |
| `ets_tc_jobs_completed_total` | Counter | Jobs CONFIRMED |
| `ets_tc_jobs_failed_final_total` | Counter | Jobs failed permanently |
| `ets_tc_jobs_skipped_hidden_total` | Counter | Jobs ended SKIPPED: cast not shown in the Farcaster app (not failures) |
| `ets_tc_cast_visibility_checks_total` | Counter | Visibility checks by `result` (`visible`, `hidden`, `unknown`) |
| `ets_tc_cast_visibility_fail_open_total` | Counter | Jobs submitted past the grace period with visibility unknown |
| `ets_tc_batches_submitted_total` | Counter | `applyTags` broadcasts |
| `ets_tc_tx_confirmation_time_ms` | Histogram | Broadcast to receipt |
| `ets_tc_tx_reverted_total` | Counter | Reverted receipts |
| `ets_tc_metrics_stale` | Gauge | 1 if queue metrics polling is failing |

### Dead-letter rules

- Claims left by a killed cycle are released after 10 minutes.
- Jobs held by an open signed request, live claims and unclaimed PENDING jobs are never dead-lettered.
- A fid with no address fails its job once its first not_found is 24 h old; a resolution outage never counts.
- A job deferred by the hidden-cast check is an unclaimed PENDING job (`not_before` set): never dead-lettered, never penalized.

## Troubleshooting

| Symptom | Check |
|---------|-------|
| `TAGCASTER_SIGNER_KEY is required` | Export it (on ACFS: `with-secrets <surface> -- …`) |
| `No contract addresses for environment` | Set `ENVIRONMENT=baseSepolia` or the `ETS_*_ADDRESS` overrides |
| `ets_tc_submitter_paused` = 1 | Logs name the error: channel balance, spend cap, policy switches, signer authorization, or Neynar |
| Log or `/health` `lastError`: `RPC key rejected (HTTP 401); redeploy to restage secrets` | The RPC provider refuses the API key (pause `RpcUnauthorized`, `src/submitter/errors.ts`), usually after a key rotation. Redeploy with `scripts/deploy-flyio.sh` |
| Records arrive about 10 minutes late; `ets_tc_cast_visibility_checks_total{result="unknown"}` rising | The Farcaster app API is failing or changed; jobs fail open after the grace period. `TAGCASTER_SKIP_HIDDEN_CASTS=false` turns the check off |
| Postgres not ready | `DB_*` settings; default port 5434 |
| `/health` 503 | Submitter not running; see `ets_tc_batcher_restarts_total` and logs |

## Related Documentation

- [Public Interface Spec](./SPEC.md) - HTTP endpoints, components, configuration
- [ETS CLAUDE.md](https://github.com/ethereum-tag-service/ets/blob/main/CLAUDE.md) - ETS project context

## Issue Tracker (bd)

Tagcaster work is tracked with `bd` (beads), prefix `tagcaster` (IDs like `tagcaster-kuf`). Run `bd prime` for commands.

- **Local-only.** `.beads/` is gitignored and the tracker has no Dolt remote. This repo is public: never commit `.beads/`, add a `sync:` block or Dolt remote, or run `bd dolt push`.
- Beads moved from the ETS graph keep their old ID in `external_ref` and a "Moved from ets-…" note.

### Cross-repo access

ETS and Tagcaster each have their own embedded-Dolt tracker. To read or write the other one, set `BEADS_DIR` for that command:

```bash
# From the ETS checkout, against Tagcaster
BEADS_DIR=/data/projects/tagcaster/.beads bd show tagcaster-kuf
# From the Tagcaster checkout, against ETS
BEADS_DIR=/data/projects/ets/.beads bd show ets-k5p9
```

- `bd where` prints the database a command will use.
- bd reads `beads.role` from the git repo of the current directory. Run from the ETS checkout, it warns `beads.role not configured` on stderr; the command still runs.
- A plain `bd dep add` cannot point at the other tracker (bd's `external:` refs need `external_projects` config, not set up here). Name the other bead's ID in a comment.

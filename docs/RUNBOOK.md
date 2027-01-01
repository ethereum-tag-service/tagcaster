# Tagcaster runbook

Operating the live processor. The live instance is the Fly.io app `tagcaster-processor-staging` on Base Sepolia (`fly.toml`). There is no production instance.

All commands run from the repo root with Node 22 and a logged-in `flyctl`. Secrets come from the environment; nothing here prints one.

## Daily check

```bash
node scripts/daily-check.mjs          # exit 0: nothing needs attention; exit 1: read the list at the end
node scripts/daily-check.mjs --json
```

Read-only. It reports:

| Item | Needs attention when |
|------|----------------------|
| Channel balance (fees) | Below 0.01 ETH. The top-up timer refills below 0.03, so this means top-ups are failing |
| Submitter wallet balance (gas) | Below 0.005 ETH. Nothing refills this wallet |
| Funder wallet balance (top-ups) | Below 0.25 ETH |
| `/health` | Not `ok` |
| Oldest PENDING job | Older than 900 s. Hidden casts wait up to 600 s, so up to 600 s is normal |
| `FAILED_FINAL` jobs in the last 24 hours | Any |
| Last confirmed transaction | More than 6 hours ago |

Thresholds and addresses are environment variables; the script header lists them.

The JSON output carries one summary, `health.status`:

| Status | Meaning |
|--------|---------|
| `ok` | Nothing needs attention |
| `degraded` | Something needs attention, and casts are still being written or the machine could not be asked: a low balance, a failed job, `flyctl` could not reach the machine |
| `down` | Casts are not being written: `/health` not ok, a PENDING job older than 900 s, or no confirmed transaction for 6 hours |

If the check says it could not reach the machine with `tunnel unavailable`, run `flyctl agent restart` and try again.

## Alerts

`scripts/health-watch.mjs` runs the daily check and posts to the ETS internal Discord channel when the status changes. Target: a visible cast is onchain within 15 minutes.

```bash
node scripts/health-watch.mjs --dry-run   # check and show the message; sends nothing, saves nothing
```

- A bad status is announced when 2 runs in a row see it; with a 10-minute timer, a stall is announced 25 to 35 minutes after the oldest waiting cast was posted.
- Recovery is announced on the first `ok` run. While not ok, a reminder goes out every 6 hours.
- The webhook is `HEALTH_DISCORD_WEBHOOK_URL`, a secret. Without it the script prints the message and sends nothing.
- State is in `~/.local/state/tagcaster/health-watch.json`.
- On the VPS a systemd user timer runs it every 10 minutes (`~/.config/systemd/user/tagcaster-health.{service,timer}`, not in this repo):

```bash
journalctl --user -u tagcaster-health.service -o cat -n 20   # recent runs, one JSON line each
systemctl --user disable --now tagcaster-health.timer        # stop the alerts
```

After a key is rotated in the secrets manager, redeploy the processor: Fly receives secrets only when `scripts/deploy-flyio.sh` runs.

## Start, stop, restart

```bash
flyctl status -a tagcaster-processor-staging                 # machine ids, version, state
flyctl logs -a tagcaster-processor-staging --no-tail         # recent logs
flyctl machine restart <machine-id> -a tagcaster-processor-staging
flyctl machine stop <machine-id> -a tagcaster-processor-staging
flyctl machine start <machine-id> -a tagcaster-processor-staging
```

- Stop and start the primary machine (`app`, not the standby marked `†`). Do not scale the app to 0.
- A stop is graceful: the running cycle finishes and its claim is released.
- On start the listener resumes from the stored hub cursor, so casts posted during a short stop are picked up. Open signed requests are driven to a result before new jobs are claimed.
- To stop writing but keep queueing casts, deploy with `FARCASTER_BATCHING_ENABLED = 'false'` in `fly.toml`. Jobs stay PENDING.
- `TAGCASTER_DRY_RUN` stays `'false'` in `fly.toml`. Changing it needs owner approval.

## Deploy

```bash
./scripts/deploy-flyio.sh staging --remote
```

Needs `TAGCASTER_SIGNER_KEY`, `NEYNAR_API_KEY`, `ALCHEMY_API_KEY` and `TAGCASTER_CHANNEL_ADDRESS` in the environment.

The live instance has an Alchemy key of its own (since 2026-12-15), stored as `TAGCASTER_ALCHEMY_API_KEY`, so rotating another service's key does not stop it. The script and the processor read `ALCHEMY_API_KEY`; map the name when deploying:

```bash
ALCHEMY_API_KEY="$TAGCASTER_ALCHEMY_API_KEY" ./scripts/deploy-flyio.sh staging --remote
```

The script prints a sha256 fingerprint of each secret it stages: check the Alchemy one is the Tagcaster key. Rotating this key still needs a redeploy.

Migrations run before the new version starts; a failed migration keeps the running version. Merging to `main` does not deploy the processor. After a deploy, check the startup log line `Direct submitter configured` (`dryRun`, signer, submitter) and run the daily check.

## Release the viewer (tagcaster.app)

The viewer (`web/`) is released by promoting a deployment, chosen by commit SHA. Merging to `main` does not change tagcaster.app.

- Each merge to `main` builds a production deployment in the Vercel project `tagcaster-web` (team `ethereum-tag-service`). It is not live: the project does not assign the custom domains to new production builds (`autoAssignCustomDomains` off since 2026-12-17).
- tagcaster.app changes only when someone promotes a deployment. Each promotion needs owner approval.
- `dev.tagcaster.app` is the dev Farcaster app, deployed from the `dev` branch. It is not a release target ([Test the mini app on dev.tagcaster.app](#test-the-mini-app-on-devtagcasterapp)).
- `VERCEL_TOKEN` comes from the operator's shell environment. Never print it.

### 1. Find the deployment for the SHA

```bash
vercel api '/v6/deployments?projectId=tagcaster-web&target=production&limit=5&slug=ethereum-tag-service' --raw \
  | jq -r '.deployments[] | [.uid, .meta.githubCommitSha, .readyState, .url] | @tsv'
```

Use `--raw`: without it the CLI prints a banner line before the JSON. Pick the row whose `meta.githubCommitSha` is the SHA to release and whose state is `READY`. Note its id (`dpl_…`) and URL. Note the deployment that is live now too, for a rollback.

If the SHA adds files under `web/drizzle/` since the live deployment, migrate the production database now, before the smoke: every production deployment, promoted or not, uses that database ([Website database migrations](#website-database-migrations)).

### 2. Smoke the deployment

Open the deployment's own URL. Vercel Authentication is off for `tagcaster-web` (since 2026-12-29, so that `dev.tagcaster.app` is public), so every deployment URL opens without a login. Check:

- `/` (home) lists recent records.
- A tag page, such as `/tag/<name>` for a tag on the home page.
- `/tags`
- `/about`
- `/.well-known/farcaster.json` returns the manifest JSON.
- `/mini` loads, with the testnet notice.

### 3. Promote (owner approval)

```bash
vercel promote <dpl_id> --scope ethereum-tag-service --yes </dev/null
vercel promote status tagcaster-web --scope ethereum-tag-service </dev/null
```

Then open https://tagcaster.app and check the home page.

### 4. Record it

Add a bd comment on the release bead with the promoted SHA and deployment id, and the id of the deployment it replaced.

### Roll back

Promote the previous deployment: find its id with step 1 (or from the bead comment of the last release), then run step 3 with that id. Record it the same way. Migrations are additive, so the previous deployment runs on the migrated schema; nothing is migrated down.

Sign-in sessions (`tagcaster-88r.52`, migration `0002`): a deployment from before it does not delete a person's `sessions` rows in "delete my data". After a rollback past that release, clear the table (`DELETE FROM sessions;` in the production store) before promoting that release or a later one again; everyone on Farcaster web just signs in once more.

### Website database migrations

The viewer has its own Postgres on Neon (Vercel Marketplace), not the processor's database. There are two Neon stores, both with env prefix `DATABASE`, sensitive values and branching off:

| Store | Connected to the `tagcaster-web` environment | Used by |
|-------|------|---------|
| `tagcaster-web` | Production only | Every production deployment, promoted or not (tagcaster.app) |
| `tagcaster-web-preview` | Preview only | All preview deployments and dev.tagcaster.app, sharing one database. It holds no production data |

The app reads `DATABASE_URL` (pooled); migrations use `DATABASE_URL_UNPOOLED` (direct) only. Schema: `web/db/schema.ts`; migrations: `web/drizzle/`.

- Schema change: edit `web/db/schema.ts`, then `cd web && corepack pnpm db:generate`, and commit the new `web/drizzle/` files. Additive changes only (new tables, columns, indexes; a new column is nullable or has a default). `web/lib/db/__tests__/migrations.test.ts` fails on DROP, RENAME, TRUNCATE, a column type change or SET NOT NULL.
- Both URLs are sensitive on Vercel, so `vercel env pull` does not return them. Copy the direct (unpooled) connection string of the target store from the Neon console (Vercel → Storage → the store → Open in Neon → Connect, pooling off), and note its endpoint host (`ep-…`). Paste it at the hidden prompt, so it is not echoed or kept in shell history:

```bash
cd web
read -rs DATABASE_URL_UNPOOLED && export DATABASE_URL_UNPOOLED
corepack pnpm db:migrate
unset DATABASE_URL_UNPOOLED
```

The script prints the database name and a sha256 fingerprint of the host (`Target: database … on host sha256:…`), never the URL. Check that it is the store you meant by comparing that fingerprint with the endpoint host's:

```bash
printf %s '<endpoint host>' | sha256sum | cut -c1-12
```

It applies pending migrations in a transaction and is safe to rerun (`Schema is up to date`). A failure prints the error with the host, user and password replaced by `[redacted]`.

- **Production** (store `tagcaster-web`): the release owner runs it before smoking a deployment whose SHA adds migrations (step 1 above).
- **Preview** (store `tagcaster-web-preview`): run it once per new migration, before or right after merging it to `main` or syncing it to `dev`. Previews and dev.tagcaster.app share this database, so one run covers them all. Until it runs, their follow features fail; the rest of the site does not use the database.

## Test the mini app on dev.tagcaster.app

`dev.tagcaster.app` is a separate Farcaster app for testing the mini app before a release. Never test on tagcaster.app: notification permissions belong to the domain.

- It serves the `dev` branch: a Vercel project domain on `tagcaster-web` tied to git branch `dev` (DNS: CNAME `dev` → `cname.vercel-dns.com` at GoDaddy).
- It is public because Vercel Authentication is off for the project. Preview deployment URLs are public too.
- Env vars scoped to Preview, branch `dev`: `TAGCASTER_SITE_URL=https://dev.tagcaster.app`, and (once signed) the dev `FARCASTER_ACCOUNT_ASSOCIATION_*` values and the dev Neynar `NEYNAR_CLIENT_ID`. Its manifest names the app "Tagcaster Dev".

To test a branch:

1. Merge it into `dev` with a merge commit (`git merge --no-ff`), then push `dev`. Never force-push `dev`. To reset `dev` to `main`, merge `main` into it.
2. Wait for the Vercel deployment of that commit to be `READY` (step 1 of the release, without `target=production`).
3. Open https://farcaster.xyz/~/developers/mini-apps/preview?url=https://dev.tagcaster.app/mini while logged in to Farcaster. The manifest and embed checkers are at `/~/developers/mini-apps/manifest` and `/~/developers/mini-apps/embed`.
4. Adding the app and notifications work only once `dev.tagcaster.app` is signed (its own association, made at https://farcaster.xyz/~/developers/new).

## Bot replies

`scripts/bot-replies.mjs` replies to tagged casts as @tagcaster (fid 3359686). Rules: `scripts/bot/logic.mjs`. Voice: `scripts/bot/voice.md`.

```bash
with-secrets ets -- node scripts/bot-replies.mjs --since-hours 24   # draft: first run only, posts nothing
node scripts/bot-replies.mjs --room                                 # the hard casts, through the model; exit 1 on a miss
```

- A person gets a reply to their first cast after launch that the bot finds fit to answer. Silence does not use up their turn. Every cast with a tag new to Tagcaster is also considered.
- No reply: Neynar score below 0.5, a reply to that person in the last 24 hours, 15 replies in the last 24 hours, a cast posted before launch or more than 6 hours ago, an answer to the bot.
- The model (`claude -p`, the VPS login) gets no tools and no keys. It writes the first sentence only, and that passes the checks in `problems()` and a second model call, which sees the line and not the cast (`scripts/bot/second-reader.md`), before it is sent; a line that fails is silence. The invitation to follow is written by the code (`followSentence()`).
- A reply is saved before it is sent, and never sent again after an unclear answer. Any failed send ends the run. After an unclear answer nothing is sent for an hour, doubling each time it happens again, up to 6 hours (`"paused": true` in the run's line).
- State and log: `~/.local/state/tagcaster/bot-replies-<mode>.json` and `.jsonl` (one line per decision, with the reason). Deleting the live state is a new launch: people already answered can be answered again.
- The processor ignores casts by @tagcaster (`TAGCASTER_BOT_FID` in `src/utils/constants.ts`). A processor without this records the bot's replies as tagged casts.

```bash
touch ~/.local/state/tagcaster/bot-off                          # stop now; checked before every reply
tail -n 20 ~/.local/state/tagcaster/bot-replies-live.jsonl      # recent decisions
```

`--live` posts. Going live needs owner approval, the processor deployed with the rule above, and a Neynar signer approved for @tagcaster in `~/.config/tagcaster/bot-signer.json` (`{"signer_uuid": "…"}`, mode 600), made with the same `NEYNAR_API_KEY`. The timer on the VPS runs it every 10 minutes (`~/.config/systemd/user/tagcaster-bot.{service,timer}`, not in this repo).

After a change to `voice.md` or `second-reader.md`, run `--room` and a draft run before the next live run.

## Balances

| Wallet | Pays | Refilled by |
|--------|------|-------------|
| Channel (`TAGCASTER_CHANNEL_ADDRESS`; `0x067B5A74198B474Fe9381d1231E9595B98050179` on ETS Base Sepolia v2 since the [cutover](#cutover-to-ets-base-sepolia-v2)) | Tagging fees and target-data fees (0.0002 ETH for a one-tag cast) | The top-up timer |
| Submitter (address in the startup log) | Gas for `applyTags` | By hand: send Base Sepolia ETH to it |
| Funder `0xd0883EC0d40106dbf99bB457A2a97e81444df026` | Channel top-ups | By hand |

The top-up timer (`scripts/topup-channel.mjs`, every 10 minutes) deposits 0.2 ETH when the channel is below 0.03 ETH, up to 0.5 ETH per UTC day.

```bash
journalctl --user -u tagcaster-topup.service -o cat -n 20   # recent runs, one JSON line each
node scripts/topup-channel.mjs --dry-run                    # what it would do now; sends nothing
systemctl --user disable --now tagcaster-topup.timer        # stop automatic top-ups
```

- `daily ceiling reached` in a run: the channel used more than 0.5 ETH today. The submitter pauses when the channel is empty and resumes after the next deposit. Raising the ceiling, the amount or the threshold needs owner approval.
- `funder balance too low`: send ETH to the funder wallet.
- Any transaction sent by hand (a deposit, a transfer) needs owner approval.

## Submitter paused

`ets_tc_submitter_paused` = 1, or the log says the submitter paused. Jobs stay PENDING and retries back off from 5 s to 5 min. The log names the cause:

| Cause in the log | Action |
|------------------|--------|
| Insufficient funds | Check the channel balance and the top-up runs (above) |
| Spend cap or fee ceiling | The channel policy's caps; owner decision |
| Signer not authorized | The signer was removed or expired on the policy plugin: see Rotate the signer |
| `RpcUnauthorized`: RPC key rejected (HTTP 401 or 403) | The RPC provider refuses the API key Fly holds, usually after a rotation. Redeploy (see Deploy): the script restages the key from the environment |
| API, funding or attribution mode off; channel paused | Channel policy settings; owner decision |
| Tagger resolution (Neynar) | Check the Neynar API key and Neynar's status; it resumes by itself |

## Failed and skipped jobs

```bash
./scripts/monitoring/tc-queue-depth.sh     # counts by status (needs DB_* pointing at the database)
```

- `SKIPPED`: the Farcaster app does not show the cast. Final, not a failure. Do not requeue.
- `FAILED_FINAL`: the author has no wallet after 24 hours, or a request holding only this job reverted. Read `last_error` first; the daily check prints it.
- Requeue only after the cause is fixed and deployed. Otherwise the job fails again and costs gas.

To requeue one job, run this against the database (inside the machine: `flyctl ssh console -a tagcaster-processor-staging`, then a `node` script with `pg` and the `DB_*` environment):

```sql
UPDATE tag_jobs
SET status = 'PENDING', batch_id = NULL, tx_hash = NULL, last_error = NULL,
    attempt_count = 0, resolve_attempts = 0, resolve_failed_at = NULL,
    not_before = NULL, updated_at = NOW()
WHERE job_id = '<job id>' AND status = 'FAILED_FINAL';
```

Change one job at a time and check the result before the next. A job older than 10 minutes gets one final visibility check when it is claimed.

Nothing needs draining: jobs in an open signed request finish or expire at the request deadline (10 minutes), and claims left by a killed process are released after 10 minutes.

## Rotate the signer

The signer key signs every request. By default the same wallet is the submitter and pays gas. Each onchain step needs owner approval.

1. Create the new key. Its address must not be a tagger (a Farcaster user's wallet) and must not be a router submitter on the channel.
2. From the channel owner wallet, call `addSigner(channel, newSigner, validUntil)` on the channel's `ChannelApiPolicyPlugin`. Confirm with `isAuthorizedSigner(channel, newSigner)`.
3. Send Base Sepolia ETH for gas to the new address (unless `TAGCASTER_SUBMITTER_KEY` is a separate wallet).
4. Put the new key in the environment as `TAGCASTER_SIGNER_KEY` and deploy. The deploy script stages it as a Fly secret and prints only its fingerprint.
5. Check the startup log: `[config] Tagcaster signer: 0x…; submitter: 0x…` shows the new address, and the next cast is CONFIRMED.
6. Call `removeSigner(channel, oldSigner)` from the channel owner wallet. Do it when no request is open (`tc-queue-depth.sh` shows no `req:SIGNED` or `req:BROADCAST`). A request signed by the old key that is still open pauses the submitter until its deadline passes (up to 10 minutes); its jobs then go back to PENDING and are signed by the new key.
7. Move any ETH left in the old wallet.

If the key may be exposed, do step 6 first. The submitter pauses on `signer not authorized` until step 4 is deployed; jobs wait in PENDING.

## Symptoms

| Symptom | Check |
|---------|-------|
| No new records on the viewer | Daily check. Then logs: is the hub subscription active, is the submitter paused |
| Records arrive about 10 minutes late | The Farcaster app API is failing; jobs are written after the grace period. `ets_tc_cast_visibility_checks_total{result="unknown"}` is rising. `TAGCASTER_SKIP_HIDDEN_CASTS=false` turns the check off |
| `/health` returns 503 | Submitter not running, or its last 3 or more cycles failed or paused. `batcher.lastError` in the response names the latest failure; the logs have the detail. An RPC error with status 401 means the Alchemy key on Fly is rejected: redeploy |
| A request stays `BROADCAST` and nothing confirms | A transaction may be stuck in the mempool. The submitter waits for it and does not replace it (`tagcaster-x73`). Compare the submitter wallet's pending and latest nonce; a replacement transaction needs owner approval |
| Deploy stops before staging secrets | A `TAGCASTER_DRY_RUN` Fly secret exists, or a `DB_*` secret name is missing; the script names it |
| `/health` `lastError` or the log names `ForeignOpenRequest` | An open signed request was signed for another channel or request version. See [Resolve a ForeignOpenRequest](#resolve-a-foreignopenrequest) |

## Cutover to ETS Base Sepolia v2

`tagcaster-qg3`. Since 2026-12-17 the viewer reads subgraph v0.1.6, which indexes ETS Base Sepolia v2 (deployment `baseSepolia-v2`). Builds before this cutover write through the 2026-11-25 contracts, which v0.1.6 does not index. This build writes only to v2:

- `applyTags` takes AuthorizedTagRequest version 2: `requestSigner` (the signer key's address) is the last signed field, under EIP-712 domain version `2`.
- Replay protection is `ETSChannel.requestHashConsumed(bytes32)`. The v2 policy plugin has no `isRequestHashConsumed`.
- The fees are the same: `taggingFee` and `targetDataFee` are each 0.0001 ETH.

The parked Channel API is not in Tagcaster's write path. Tagcaster signs with its own key on its own channel.

Each onchain transaction needs owner approval. Env changes, deploys and Vercel changes are done by the operator. Read-only commands use the public RPC `https://sepolia.base.org`, which needs no key.

v2 addresses (`src/vendor/contracts/deployments.ts`):

| Contract | Address |
|----------|---------|
| ETSAccessControls | `0xF331143603Bd1c8D1aefb55C6Bab02e7274BA815` |
| ETSChannelFactory | `0x4c00Ac8CAF340166f3c68443Df031e666396e7DF` |
| ChannelApiPolicyPlugin | `0x69917Ddfc49C1B0fA7dC8af213AB82bE62c9aB7b` |
| ETS core | `0xf5F5B9964074Ecab4e5CBbcA6A35f89bda95b6Ac` |

Keys and wallets:

| Role | Address | Key |
|------|---------|-----|
| Channel owner | `0xc0d2e5c324e0874E30773ED6df210c6759583f71` | `TAGCASTER_OWNER_KEY` (`ets` surface). Owner of `V2` since 2026-12-18; `addChannel` allows one channel per owner. Not a retired key in the v2 launch config |
| Signer and submitter | `0xf40fCF53FB64A44315AaF763A0E9cC8361fe73e8` | `TAGCASTER_SIGNER_KEY` (`ets` surface; Fly secret). Unchanged |
| Top-up funder | `0xd0883EC0d40106dbf99bB457A2a97e81444df026` | `ETS_PLATFORM_KEY`. A retired key in the v2 launch config: it may hold no role and own no channel. A deposit needs neither |

Below, `V2` is the new channel's address: `0x067B5A74198B474Fe9381d1231E9595B98050179`.

### Done on 2026-12-18

The cutover ran on 2026-12-18 from PR #15 (`3f2940d`). `scripts/setup-v2-channel.mjs --execute` sent the nine transactions from the owner key between 04:53:12 and 04:53:18 UTC (blocks 73238618–73238647):

| Step | Transaction | Block | Tx |
|------|-------------|-------|----|
| 1 | `addChannel("Tagcaster")` → `0x067B5A74198B474Fe9381d1231E9595B98050179` | 73238618 | `0x9c768e87c8149f8374945af36f0a54c0cbc8edbcf5316d02249ff4272f02acdc` |
| 2 | `setApiEnabled` | 73238623 | `0x6e3712961f6f4e0d9a7cfccead00c6e668de9d29d484c3c3e8560917ec7e2b63` |
| 3 | `setFundingMode` SPONSORED | 73238627 | `0xf5fd5b58c35f4990f4b374d3ba78eb2547691f10b232dee4165df1b737c77915` |
| 4 | `setAttributionMode` ASSERTED | 73238631 | `0xce324f175f06511682cf1092c7a1a772deb6d614ac13ea67e2c7c4ed532f35bf` |
| 5 | `addSigner`, valid until 2027-06-16T04:53:11Z | 73238634 | `0xdcc78f21b4faa7cb30bfe168a5608068ba631db5967e1442fd16acfea3a8f802` |
| 6 | `setRequestSizeLimits` 5, 5, 25 | 73238638 | `0x43115c51ee0cfcb39f2b5f4fe210f866f71c341e74088bbb956dd9a1ebca77d9` |
| 7 | `setRiskCaps` 0.01 ETH, 0.05 ETH, 3600 s | 73238641 | `0xa99ea2407a34a94783e05c06eb9b62b1be71672ef5a0ff9697b7352c43a87326` |
| 8 | `withdrawETH` 0.0655 ETH from `0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322` | 73238644 | `0x4cdb845f3248b62a5c224f7f601159eceacc5c147c9759c6d0dcb35245eb59b6` |
| 9 | `deposit` 0.0655 ETH into `V2` | 73238647 | `0x2d2ac8be1b10ded4a42a2a5f0fa1342e1332717b1f45e14fa06712b598eb065c` |

Then:

- Fly `tagcaster-processor-staging` release v41 runs on `V2`.
- The top-up and health units name `V2`.
- tagcaster.app was promoted with `TAGCASTER_CHANNEL_ADDRESS` = `V2`.
- Step 11 made `V2` the default in this repo.

The steps below are the procedure as run.

Owner decisions (2026-12-18):

- The v2 channel is funded with the 2026-11-25 channel's balance (withdraw, then deposit). The top-up timer then tops up `V2`, with the same funder and limits.
- No backfill. The 2026-11-25 records stay on the 2026-11-25 contracts; v2 starts at the cutover.
- No channel profile.

### 1. Stop the top-up timer

```bash
systemctl --user disable --now tagcaster-topup.timer
```

The unit names the 2026-11-25 channel. After step 4 empties that channel, the timer would deposit 0.2 ETH into it.

### 2. Stop the processor

```bash
flyctl status -a tagcaster-processor-staging
flyctl machine stop <machine-id> -a tagcaster-processor-staging
```

The stop is graceful: the running cycle finishes and releases its claim. Casts posted while the machine is stopped are not lost. On start, the listener resumes from `hub_cursor`. With the machine stopped, nothing spends from the 2026-11-25 channel during step 4.

### 3. Review the setup plan

`scripts/setup-v2-channel.mjs` reads the chain and prints the transactions it would send, as one JSON line. Without `--execute` it sends nothing.

```bash
with-secrets ets -- node scripts/setup-v2-channel.mjs
```

- The key comes from `TAGCASTER_OWNER_KEY` in the environment; never pass a key in argv. `ownerKeyChecked: true` means the key's address is the channel owner.
- It stops before planning if the name `Tagcaster` belongs to another owner, the owner already owns another v2 channel, the channel uses another policy plugin, the signer is a router submitter, or the owner has a pending transaction.
- The plan lists only the steps whose chain state differs from the target. A second run continues where the first stopped.
- The plan line carries `target` (the size limits and risk caps it sets) and `readBack` (the channel's state now: policy switches, signer expiry, limits, caps, both balances).

| Step | Transaction (from the owner key) |
|------|-------------|
| 1 | `ETSChannelFactory.addChannel("Tagcaster")` |
| 2 | policy `setApiEnabled(V2, true)` |
| 3 | policy `setFundingMode(V2, 2 /* SPONSORED */, true)` |
| 4 | policy `setAttributionMode(V2, 0 /* ASSERTED */, true)` |
| 5 | policy `addSigner(V2, 0xf40fCF53FB64A44315AaF763A0E9cC8361fe73e8, now + 180 days)` |
| 6 | policy `setRequestSizeLimits(V2, 5, 5, 25)` |
| 7 | policy `setRiskCaps(V2, 0.01 ETH, 0.05 ETH, 3600 s)` |
| 8 | `withdrawETH(owner, <balance>)` on the 2026-11-25 channel `0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322` |
| 9 | `deposit()` on `V2` with the amount step 8 withdrew |

Steps 2–5 and 7 match the 2026-11-25 channel. On v2, a new channel starts with the API off, SPONSORED and ASSERTED off, 1 record per request, 0.001 ETH per request, and 0.05 ETH per day. The ETS CLI has no command for `setRequestSizeLimits`.

The size limits are 5 records, 5 tags per record and 25 tags per request; the 2026-11-25 channel had 10, 5 and 50. The v2 quoter (`ETSQuoter`, `0x7d91cAf4…7F30`) rejects a request whose gas estimate is above `REQUEST_GAS_BUDGET` = 12,582,912 with `RequestOverGasBudget`. After the cutover every tag is new to v2, which is the costliest case. For a Tagcaster request (APPEND, new records, a 79-byte cast URL, record type `discovery`), with target data at the 2,048-byte cap:

| Term | Gas |
|------|-----|
| Per request: base 600,000 + router allowance 1,000,000 | 1,600,000 |
| Per record: 350,000 + 79 URI bytes × 780 + 9 record-type bytes × 20 + 2,048 data bytes × 32 | 477,336 |
| Per tag: 105,000 appended + 220,000 created | 325,000 |
| 5 records, 25 tags | 12,111,680 |
| 6 records, 25 tags | 12,589,016 (over) |
| 10 records, 30 tags (10 × 3), no target data | 15,468,000 (over) |

Keyless `eth_call`s to the live quoter on 2026-12-18, with all-new tags and 405-byte envelopes, gave the same figures: 5 × 5 passed; 6 × 5 reverted at 13,898,560; 10 × 3 without target data reverted at 15,468,000. The largest request is 0.003 ETH in fees. A request that still exceeds the budget is not a pause: its jobs retry one record per request, and a record over the budget on its own fails (`FAILED_FINAL`).

On 2026-12-18 the plan was all nine steps, with 0.0655 ETH to move. The owner key holds 0.05 ETH; the nine transactions cost under 0.0001 ETH in gas.

### 4. Run the setup (onchain, owner approval)

```bash
with-secrets ets -- node scripts/setup-v2-channel.mjs --execute
```

- Each transaction is simulated, sent, and waited for. A revert stops the run with exit 1.
- Step 8 reads the old channel's balance again just before sending, and step 9 deposits that amount.
- The last line is `done` with `channel` (`V2`), `channelBalanceEth` and `oldChannelBalanceEth`. Exit 0.
- If a run stops after step 8 and before step 9, the old channel is empty and a second run plans no deposit. Deposit the amount from the step 8 `amount` line with `--execute --deposit-eth <eth>`.

The 2026-11-25 channel keeps DIRECT funding on. It holds no ETH after step 8.

### 5. Read back

```bash
P=0x69917Ddfc49C1B0fA7dC8af213AB82bE62c9aB7b; R=https://sepolia.base.org
cast call 0xF331143603Bd1c8D1aefb55C6Bab02e7274BA815 "getChannelAddressFromName(string)(address)" "Tagcaster" --rpc-url $R   # V2
cast call $P "apiEnabled(address)(bool)" V2 --rpc-url $R                                         # true
cast call $P "isFundingModeEnabled(address,uint8)(bool)" V2 2 --rpc-url $R                       # true
cast call $P "isAttributionModeAccepted(address,uint8)(bool)" V2 0 --rpc-url $R                  # true
cast call $P "isAuthorizedSigner(address,address)(bool)" V2 0xf40fCF53FB64A44315AaF763A0E9cC8361fe73e8 --rpc-url $R   # true
cast call $P "isRouterSubmitter(address,address)(bool)" V2 0xf40fCF53FB64A44315AaF763A0E9cC8361fe73e8 --rpc-url $R    # false
cast call $P "maxRecordsPerRequest(address)(uint32)" V2 --rpc-url $R                             # 5
cast call $P "maxTagsPerRequest(address)(uint32)" V2 --rpc-url $R                                # 25
cast call $P "maxFeePerRequestWei(address)(uint256)" V2 --rpc-url $R                             # 10000000000000000
cast call $P "spendCapPerWindowWei(address)(uint256,uint256)" V2 --rpc-url $R                    # 50000000000000000, 3600
cast call V2 "channelApiPolicy()(address)" --rpc-url $R                                          # 0x69917Ddf…
cast balance V2 --ether --rpc-url $R                                                             # the step 9 amount
# Channel plugins installed by the factory: no tagger gate, no channel fee.
cast call 0x046F3b2007Ab79506581a63A90099Ad5eE0a67Da "getMode(address)(uint8)" V2 --rpc-url $R     # 0 (TaggerGatePlugin: OPEN, every tagger allowed)
cast call 0x8BE65993aa56c06c50248602e490E6CA36E59836 "feePerTag(address)(uint256)" V2 --rpc-url $R # 0 (ChannelFeePlugin: no fee on top of ETS fees)
```

On 2026-12-18 both plugin reads on `V2` returned 0.

A plan-only run (step 3) now prints an empty plan and `done`.

### 6. Deploy this build with the v2 channel

```bash
with-secrets ets -- with-secrets tagcaster -- sh -c 'ALCHEMY_API_KEY="$TAGCASTER_ALCHEMY_API_KEY" TAGCASTER_CHANNEL_ADDRESS=V2 ./scripts/deploy-flyio.sh staging --remote'
```

The only env change is the Fly secret `TAGCASTER_CHANNEL_ADDRESS`. Check that the fingerprint printed for the Alchemy key is the Tagcaster key. In the startup log, `Direct submitter configured` must show `channel` = `V2`, `dryRun: false`, and signer and submitter `0xf40fCF53…73e8`.

What happens to the queue:

| State at the cutover | After the deploy |
|----------------------|------------------|
| `PENDING` jobs (including deferred ones and jobs waiting on Neynar) | Signed for `V2` and written to v2 |
| Jobs claimed by the stopped cycle | Released by the graceful stop, then as `PENDING` |
| `CONFIRMED` jobs, written to the 2026-11-25 contracts | Unchanged. They are not written again |
| An open signed request (`SIGNED`, `BROADCAST`, `PARKED`) on the 2026-11-25 channel | Not driven. The submitter pauses with `ForeignOpenRequest` and nothing is written. Resolve it ([below](#resolve-a-foreignopenrequest)). Its jobs reach v2 only once the old request is proven dead, so no cast is written twice |

### 7. Check the first records

```bash
node scripts/daily-check.mjs    # defaults to V2 since step 11
flyctl logs -a tagcaster-processor-staging --no-tail | grep -E "ForeignOpenRequest|paused|CONFIRMED" | tail
```

- `/health` is `ok`, and the next hashtagged cast is `CONFIRMED`.
- Its transaction emits `RequestAuthorized(V2, …)` from `0x69917Ddf…`.
- The record is in subgraph v0.1.6 under channel `V2`:

```bash
curl -s https://api.studio.thegraph.com/query/87165/ets-base-sepolia-staging/v0.1.6 -H 'content-type: application/json' \
  -d '{"query":"{ channel(id:\"<V2 lowercase>\"){ taggingRecordsPublished } }"}'
```

### 8. Repoint and restart the top-up timer

Owner-approved 2026-12-18: the timer tops up `V2` from the same funder (`0xd0883EC0d40106dbf99bB457A2a97e81444df026`, `TOPUP_EXPECTED_FUNDER`) with the same limits (below 0.03 ETH, deposit 0.2 ETH, at most 0.5 ETH per UTC day). In `~/.config/systemd/user/tagcaster-topup.service`, change only `Environment=TAGCASTER_CHANNEL_ADDRESS=` to `V2`, then:

```bash
systemctl --user daemon-reload
cd /data/projects/tagcaster && with-secrets ets -- /bin/sh -c 'TOPUP_FUNDER_KEY="$ETS_PLATFORM_KEY" TOPUP_EXPECTED_FUNDER=0xd0883EC0d40106dbf99bB457A2a97e81444df026 TAGCASTER_CHANNEL_ADDRESS=V2 node scripts/topup-channel.mjs --dry-run'   # sends nothing
systemctl --user enable --now tagcaster-topup.timer
journalctl --user -u tagcaster-topup.service -o cat -n 5    # "channel": V2
```

The channel starts with about 0.0655 ETH. The first timer run that finds it below 0.03 ETH deposits 0.2 ETH.

### 9. Point the health check at the v2 channel

Before step 11, `scripts/daily-check.mjs` defaulted to the 2026-11-25 channel. Until the step 11 commit is on the VPS checkout, add `Environment=TAGCASTER_CHANNEL_ADDRESS=V2` to `~/.config/systemd/user/tagcaster-health.service`, then run `systemctl --user daemon-reload`.

### 10. The viewer (tagcaster.app)

1. Set `TAGCASTER_CHANNEL_ADDRESS` = `V2` for Production in the Vercel project `tagcaster-web`.
2. Env changes take effect only in a new build, so build the production SHA again.
3. Smoke the new deployment: the feed lists the first v2 records.
4. Promote it by SHA ([Release the viewer](#release-the-viewer-tagcasterapp)). To roll back, promote the previous deployment.

The viewer's GraphQL documents validate against v0.1.6.

### 11. Commit the v2 address as the default

A follow-up commit (`tagcaster-v2-defaults`) made `V2` the default in:

- the `daily-check.mjs` default;
- the Balances table above;
- `CLAUDE.md` (Channel top-up);
- `.env.example` and `web/.env.example`.

The 2026-11-25 address stays where it is history: step 8, the setup script, and the two sections below.

Once that commit is in the checkout the health unit runs from (`/data/projects/tagcaster`), remove the `Environment=TAGCASTER_CHANNEL_ADDRESS=V2` line added to the health unit in step 9, then run `systemctl --user daemon-reload`.

### Resolve a ForeignOpenRequest

The submitter pauses on an open request for another channel or request version and never drives it. Resolve each request it names, one at a time, from the database (`flyctl ssh console -a tagcaster-processor-staging`, then a `node` script with `pg` and the `DB_*` environment).

1. Read the open requests:

   ```sql
   SELECT request_hash, channel, deadline, to_timestamp(deadline) AS deadline_utc, penalize, tx_hash,
          jsonb_array_length(job_ids) AS jobs, status
   FROM signed_requests WHERE status IN ('SIGNED', 'BROADCAST', 'PARKED') ORDER BY created_at;
   ```

2. Wait until the request's `deadline` (unix seconds, signed into the request) is before the latest block's timestamp: `cast block latest --field timestamp --rpc-url https://sepolia.base.org`.
3. Read whether the request was consumed on its own channel. For a request on the 2026-11-25 channel, the 2026-11-25 policy plugin holds the consumed state:

   ```bash
   cast call 0xAC23A4a7340cEe9e30E6B05023097B0FFEbCaAe9 "isRequestHashConsumed(address,bytes32)(bool)" \
     0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322 <request_hash> --rpc-url https://sepolia.base.org
   ```

4. `true` means it landed on the 2026-11-25 contracts. Find the transaction that consumed it: the one with the `RequestAuthorized(channel, requestHash, …)` log from `0xAC23A4a7…CaAe9`. Try the request's own `tx_hash` first:

   ```bash
   R=https://sepolia.base.org
   cast receipt <tx_hash> --json --rpc-url $R | grep -ci <request_hash without 0x>   # 1 or more: this tx
   ```

   Otherwise search from the block at the request's `created_at` to its deadline (the public RPC serves 200 blocks per `eth_getLogs`; repeat for each 200-block range):

   ```bash
   FROM=$(cast find-block <created_at unix seconds> --rpc-url $R)
   cast logs --from-block $FROM --to-block $((FROM + 199)) --address 0xAC23A4a7340cEe9e30E6B05023097B0FFEbCaAe9 \
     "RequestAuthorized(address indexed,bytes32 indexed,uint8,uint8)" 0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322 <request_hash> --rpc-url $R
   ```

   Then confirm the request and its jobs with that transaction hash:

   ```sql
   BEGIN;
   UPDATE signed_requests SET status = 'CONFIRMED', tx_hash = '<consuming tx>', last_error = NULL, updated_at = NOW()
   WHERE request_hash = '<request_hash>' AND status IN ('SIGNED', 'BROADCAST', 'PARKED');
   UPDATE tag_jobs SET status = 'CONFIRMED', tx_hash = '<consuming tx>', last_error = NULL, updated_at = NOW()
   WHERE batch_id = '<request_hash>' AND status IN ('PENDING', 'SUBMITTED');
   COMMIT;
   ```

5. `false`, read after the deadline, means it can never land. Release its jobs the way the submitter expires a request (`expire` in `src/submitter/store.ts`), so `penalize` is honoured:

   In one transaction (`BEGIN; … COMMIT;`), expire the request:

   ```sql
   UPDATE signed_requests SET status = 'EXPIRED', last_error = COALESCE(last_error, 'cutover: not consumed by deadline'), updated_at = NOW()
   WHERE request_hash = '<request_hash>' AND status IN ('SIGNED', 'BROADCAST', 'PARKED');
   ```

   and run exactly one of these three, by the request's `penalize` and job count.

   `penalize = false`: the jobs go back to the queue, signed for `V2`.

   ```sql
   UPDATE tag_jobs SET status = 'PENDING', batch_id = NULL, tx_hash = NULL, updated_at = NOW()
   WHERE batch_id = '<request_hash>' AND status IN ('PENDING', 'SUBMITTED');
   ```

   `penalize = true`, more than one job: each job goes back and is sent alone.

   ```sql
   UPDATE tag_jobs SET status = 'PENDING', batch_id = NULL, tx_hash = NULL, attempt_count = attempt_count + 1,
          last_error = (SELECT last_error FROM signed_requests WHERE request_hash = '<request_hash>'), updated_at = NOW()
   WHERE batch_id = '<request_hash>' AND status IN ('PENDING', 'SUBMITTED');
   ```

   `penalize = true`, one job: the job's own content failed.

   ```sql
   UPDATE tag_jobs SET status = 'FAILED_FINAL', batch_id = NULL, tx_hash = NULL,
          last_error = (SELECT last_error FROM signed_requests WHERE request_hash = '<request_hash>'), updated_at = NOW()
   WHERE batch_id = '<request_hash>' AND status IN ('PENDING', 'SUBMITTED');
   ```

The submitter resumes on its next retry (backoff up to 5 minutes).

### Roll back the processor

A build from before this cutover has no foreign-request guard. Deployed with open v2 requests in the database, it would read their consumed state from the 2026-11-25 policy plugin, find them not consumed, expire them and sign their jobs again for the 2026-11-25 channel: a cast written twice. Roll back in this order:

1. Stop the processor (step 2 above).
2. Resolve every open v2 request, in the same way as [a ForeignOpenRequest](#resolve-a-foreignopenrequest), with the v2 channel's consumed state in step 3:

   ```bash
   cast call V2 "requestHashConsumed(bytes32)(bool)" <request_hash> --rpc-url https://sepolia.base.org
   ```

   In step 4, the `RequestAuthorized` log comes from the v2 policy plugin `0x69917Ddfc49C1B0fA7dC8af213AB82bE62c9aB7b`, with channel `V2`. No request may stay `SIGNED`, `BROADCAST` or `PARKED`:

   ```sql
   SELECT count(*) FROM signed_requests WHERE status IN ('SIGNED', 'BROADCAST', 'PARKED');   -- 0
   ```

3. Handle the top-up timer first. It names `V2`, and the rolled-back build does not spend from `V2`. Either point it back at `0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322` (step 8 above, with the old address; owner approval, as a change to the approved rule), or disable it:

   ```bash
   systemctl --user disable --now tagcaster-topup.timer
   ```

   The health unit (and, after step 11, the `daily-check.mjs` default) also name `V2`. Set `Environment=TAGCASTER_CHANNEL_ADDRESS=0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322` in `tagcaster-health.service` and run `systemctl --user daemon-reload`.

   Step 4 of the cutover emptied the 2026-11-25 channel. Fund it again (onchain, owner approval): `withdrawETH` from `V2` to the owner and `deposit()` on `0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322`, or let the repointed timer deposit.
4. Deploy the previous SHA with the 2026-11-25 channel:

   ```bash
   git checkout <previous SHA>
   with-secrets ets -- with-secrets tagcaster -- sh -c 'ALCHEMY_API_KEY="$TAGCASTER_ALCHEMY_API_KEY" TAGCASTER_CHANNEL_ADDRESS=0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322 ./scripts/deploy-flyio.sh staging --remote'
   ```

   Records written to v2 stay on v2. Subgraph v0.1.6 does not index the records the rolled-back build writes.

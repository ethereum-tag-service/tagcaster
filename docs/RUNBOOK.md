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

## Balances

| Wallet | Pays | Refilled by |
|--------|------|-------------|
| Channel `0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322` | Tagging fees and target-data fees (0.0002 ETH for a one-tag cast) | The top-up timer |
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

<!-- last-verified: 2026-12-02 -->
# Tagcaster — Public Interface Specification

A Farcaster app built on ETS: writes each hashtagged cast to ETS as a tagging record credited to its author. Not part of the ETS protocol.

## Stability

| Interface | Stability |
|-----------|-----------|
| HTTP endpoints (`/metrics`, `/health`) | **Stable** — consumed by infrastructure |
| Farcaster Hub subscription | **Stable** — core data ingestion |
| Exported types (`TagJobStore`, `CastProcessor`, `DirectSubmitter`) | Internal — app-internal |

## HTTP Server (Express, port 9092)

**`GET /metrics`** — Prometheus format metrics (`ets_tc_*`).

**`GET /health`** — Submitter status. The response key is `batcher` (unchanged for existing consumers).
- If the submitter is disabled (`FARCASTER_BATCHING_ENABLED=false`): `200` with `batcher.status=DISABLED`.
- If it is enabled and not running: `503` with `status=degraded`.
- If it is running and its last 3 or more cycles in a row failed or paused: `503` with `status=degraded`. `batcher.consecutiveFailures` is the count; `batcher.lastError` is the first line of the latest failure, secrets removed.

## Components

**Farcaster listener**
- Subscribes to the hub (`MERGE_MESSAGE`), resuming with `fromId` from `hub_cursor`
- Enqueues each cast with hashtags in `tag_jobs` (cast hash, fid, tags, the cast text normalized and clipped to 101 characters, or 102 when the 101st is a space, the cast timestamp); the tagger and username are resolved later
- Enqueues nothing for casts by @tagcaster itself (`TAGCASTER_BOT_FID`): the bot's replies name hashtags and are not tagging

**Direct submitter** (`src/submitter/`, one supervised loop)
- Checks each claimed cast against the Farcaster app API before signing (`TAGCASTER_SKIP_HIDDEN_CASTS`, see Hidden casts)
- Resolves fid → the author's address and username (Neynar, cached); outages pause, never fail jobs. Both are stored on the job and not resolved again
- Builds each record's target data (see Target data) once, before planning and signing
- Builds one `AuthorizedTagRequest` + `TagExecutionPayload` per author, within the channel's onchain limits, the fee ceiling (the lower of `TAGCASTER_MAX_TOTAL_FEE_WEI` and the policy's `maxFeePerRequestWei`, against `taggingFee` per tag plus `targetDataFee` per record with target data) and the 16,384-byte target-data cap per transaction. The fee estimate covers ETS protocol fees only, not channel plugin fees; the channel's onchain quote decides, and a request it rejects for the fee ceiling pauses the submitter
- A record that alone is over the fee ceiling with target data, and within it without, is sent with the empty envelope (decided before signing; logged as a warning)
- Signs it as the channel's authorized signer (ASSERTED) and persists it in `signed_requests` before broadcasting
- Sends `ETSChannel.applyTags` from Tagcaster's wallet (SPONSORED), one tx in flight, and confirms by receipt
- Rebroadcasts the same signed request after an ambiguous failure; re-batches only when the request is provably dead (deadline passed and the hash not consumed)
- Pauses on funds and policy errors; fails only the culprit job on content errors (including the ETS v2 tag-character errors `ControlCharacterInTag`, `DisallowedCharacterInTag`, `InvalidUtf8InTag`)
- Never drives an open signed request for another channel or another request version: the submitter pauses (`ForeignOpenRequest`) until an operator resolves it (`docs/RUNBOOK.md`, "Cutover to ETS Base Sepolia v2")

## Hidden casts

With `TAGCASTER_SKIP_HIDDEN_CASTS` on (default), no record is written for a cast the Farcaster app does not show.

- Check: `GET {FARCASTER_APP_API_URL}/v2/thread-casts?castHash=0x<40 hex>`, no auth, 5 s timeout, at most 5 requests at once. The API is undocumented.

| Result | Condition |
|--------|-----------|
| `visible` | HTTP 2xx and `result.casts` contains the cast hash |
| `hidden` | Body `{"errors":[{"message":"Cast 0x<hash> is not available"}]}` for this hash (observed with HTTP 404) |
| `unknown` | Anything else: timeout, network error, HTTP 429 or 5xx, non-JSON body, empty `result.casts` (a hash the app does not know), any other shape |

| Result | Job younger than `TAGCASTER_HIDDEN_CAST_GRACE_SECONDS` | Job at or past it |
|--------|------|------|
| `visible` | Submitted | Submitted |
| `hidden` | Deferred | `SKIPPED`, `last_error` = `skipped: cast is not shown in the Farcaster app`, no record |
| `unknown` | Deferred | Submitted (fail open) |

- Job age counts from `tag_jobs.created_at`.
- Deferred: `tag_jobs.not_before` is set to now + the job's age clamped to 5–60 s (or the end of the grace period if sooner; at least 1 s) and the claim is released. From age 0 the rechecks fall at about 5, 10, 20, 40 and 80 s, then every 60 s. The job stays `PENDING`; `attempt_count` and `last_error` are unchanged. The claim query skips jobs whose `not_before` is in the future, so they take no claim slot.
- The check runs only on claimed jobs, before tagger resolution and signing. A job frozen into a signed request is never checked.
- A job that goes on (`visible`, or `unknown` at the grace period) gets `tag_jobs.visibility_passed_at` and is not checked again, however long it stays `PENDING` afterwards (fid without an address, Neynar outage, pause, re-batch after a dead request). It makes no further API calls.
- The age is computed in SQL at the claim (`NOW() - created_at`), so it does not depend on the process time zone.
- `SKIPPED` is final. It does not increment `ets_tc_jobs_failed_final_total`.
- Metrics: `ets_tc_jobs_skipped_hidden_total`, `ets_tc_cast_visibility_checks_total{result}`, `ets_tc_cast_visibility_fail_open_total`.
- `TAGCASTER_SKIP_HIDDEN_CASTS=false`: no check and no API calls.

## Target data

Each `applyTags` input written since `tagcaster-u4g` carries an ETS Target Metadata v0 envelope (`targetDataVersion: 1`), validated with the vendored v0 validator before signing. Earlier records are not backfilled.

| Field | Value |
|-------|-------|
| `title` | `@username: <excerpt>`. Excerpt: the cast text with whitespace runs (line breaks included) collapsed to single spaces, control characters replaced by spaces and bidi controls removed; at most 100 characters (grapheme clusters, the `…` included), cut at a word boundary with a trailing `…` (inside the word when the last space is in the first half). The title is at most 256 UTF-8 bytes; a cut never splits a character. Without cast text: `Cast by @username` |
| `publishedAt` | The cast's timestamp in UTC, `YYYY-MM-DDTHH:mm:ssZ`. Omitted when the job has no stored timestamp |
| `contentType` | `application/vnd.farcaster.cast` |
| `semanticType` | `https://schema.org/SocialMediaPosting` |

- No other field is written.
- Username: lowercase letters, digits, `-`, `.`, `_`, starting with a letter or digit, at most 64 characters. Anything else (including Neynar's `!<fid>` placeholder) counts as no username.
- An input is sent with the empty envelope (`targetDataVersion: 0`, `targetData: 0x`) when the job has no username, its metadata fails validation, or the record alone fits the fee ceiling only without the target-data fee. The empty envelope emits no observation and owes no target-data fee.
- Jobs queued before migration `0004` have no stored cast text or timestamp. One whose author is resolved after `0004` gets the title `Cast by @username` and no `publishedAt`. One whose author was resolved before `0004` has no stored username and is sent with the empty envelope.
- The envelope bytes are fixed when the request is signed. A rebroadcast sends the stored bytes; a later username change does not alter a signed request, and a re-batched job reuses the username stored on the job.
- Farcaster stores @mentions outside the cast text; the excerpt does not contain them.
- Fee: ETS charges `targetDataFee` once per input with a non-empty envelope, in addition to `taggingFee` per new tag, from the channel's balance.

## External Interfaces

- Farcaster Hub event stream subscription (`MERGE_MESSAGE` events).
- Neynar API for fid → address and username resolution.
- Farcaster app API (`FARCASTER_APP_API_URL`, `/v2/thread-casts`) for cast visibility.
- ETSChannel `applyTags` (AuthorizedTagRequest version 2: `requestSigner` is the last signed field, EIP-712 domain version `2`), `ets`, `channelApiPolicy` and `requestHashConsumed`; ChannelApiPolicyPlugin reads (`policyRevision`, request limits, `maxFeePerRequestWei`, `RequestAuthorized` logs); ETS core reads (`taggingFee`, `targetDataFee`). ETS Base Sepolia v2 (deployment `baseSepolia-v2`, 2026-12-17).
- Postgres:
  - `tag_jobs`: `PENDING` → `SUBMITTED` → `CONFIRMED` | `FAILED_FINAL` | `SKIPPED` (`FAILED_RETRY` appears only on legacy rows). Nullable target-data sources: `author_username`, `cast_text`, `cast_timestamp`. Nullable `not_before` (migration `0005`): a `PENDING` job is not claimed before it. Nullable `visibility_passed_at` (migration `0005`): set when the job passed the hidden-cast check
  - `signed_requests`: `SIGNED` → `BROADCAST` → `CONFIRMED` | `PARKED` → `EXPIRED`
  - `hub_cursor`: last handled hub event id

## Exported Interfaces

- `CastProcessor` class and helpers (`farcasterToUnixTimestamp`, `bytesToHex`, `buildCastUrl`)
- `TagJobStore` interface and related types (`TagJob`, `TagJobInput`, `TagJobStatus`)
- `DirectSubmitter`, `runSubmitterLoop`, `startSubmitter`

## Configuration

| Category | Variables |
|----------|----------|
| Enablement | `TAGCASTER_ENABLED`, `FARCASTER_BATCHING_ENABLED`, `TAGCASTER_DRY_RUN` |
| Identity/secrets | `TAGCASTER_SIGNER_KEY`, `TAGCASTER_SUBMITTER_KEY`, `TAGCASTER_CHANNEL_ADDRESS`, `NEYNAR_API_KEY`, `FARCASTER_HUB_URL` |
| Submitter | `TAGCASTER_MAX_TOTAL_FEE_WEI`, `TAGCASTER_REQUEST_DEADLINE_SECONDS`, `TAGCASTER_RECEIPT_TIMEOUT_MS`, `BATCH_MAX_CASTS`, `BATCH_POLL_MS` |
| Hidden casts | `TAGCASTER_SKIP_HIDDEN_CASTS` (default `true`), `TAGCASTER_HIDDEN_CAST_GRACE_SECONDS` (default 600), `FARCASTER_APP_API_URL` (default `https://api.farcaster.xyz`) |
| ETS addresses | `ENVIRONMENT`, `RPC_URL`, `ETS_CORE_ADDRESS`, `ETS_TOKEN_ADDRESS`, `ETS_TARGET_ADDRESS` |
| Database | `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` |

## Dependencies

- Vendored ETS code in `src/vendor/`: channel-api-types and the contracts deployments and ABIs from ETS commit `7ae6315d5cf16a8b726775044c89d9f58db539ad` (Base Sepolia v2); config from ETS commit `b713845e208a56a45bc5f79c54fc5969001032a6` (its Base Sepolia settings are unchanged at `7ae6315`). No `@ethereum-tag-service/*` package dependencies.
- ETS chain contracts: the Tagcaster ETSChannel and its ChannelApiPolicyPlugin.
- Postgres (Drizzle ORM) for the job queue, signed requests and hub cursor.

## Changed By

Update this spec when modifying:
- `src/submitter/` — write path, idempotency, error handling
- `src/handlers/` — connection, listener, or cast processing changes
- `src/server.ts` — HTTP endpoint changes (port, routes, response shapes)
- `src/config/` — new environment variables
- `src/stores/`, `src/db/` — store interfaces and schema
- `src/vendor/` — re-vendoring from a newer ETS commit

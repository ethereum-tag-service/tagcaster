# AGENTS.md — Tagcaster

Tagcaster is a Farcaster app built on ETS (hashtagged casts → ETS tagging records credited to their authors). It is not part of the ETS protocol. Protocol, contracts and the Channel API live in [ethereum-tag-service/ets](https://github.com/ethereum-tag-service/ets).

## Gate

Run before every commit:

```bash
fnm use 22
corepack pnpm install --frozen-lockfile
corepack pnpm typecheck
corepack pnpm test
corepack pnpm test:dist   # build, then load dist/ under plain node
```

CI (`.github/workflows/ci.yml`) runs the same steps on pull requests and `main`.

### web/

`web/` (the viewer app) has its own `package.json` and `pnpm-lock.yaml` and its own gate. Run it before every commit that touches `web/`:

```bash
fnm use 22
cd web
corepack pnpm install --frozen-lockfile
corepack pnpm typecheck
corepack pnpm lint
corepack pnpm test
corepack pnpm build
```

CI runs these steps in the `web` job. The root gate does not cover `web/`.

## Rules

- **Vendored code.** `src/vendor/` is copied from ETS at the commit named in each file header. Do not edit it in place. To update, re-copy from the ETS source path, keep the header (source path, commit, changes), and record any change in the header.
- **No workspace dependencies.** Do not add `workspace:*` or monorepo-relative paths. Link ETS docs as `https://github.com/ethereum-tag-service/ets/blob/main/<path>`.
- **Secrets** come from environment variables only. Never print a secret; compare by hash (`… | sha256sum | cut -c1-12`).
- **No file deletion** without explicit permission. No `git reset --hard`, `git clean`, `rm -rf`.
- **Edit code by hand.** No script-based bulk edits.
- **Copy** (README, UI, comms): state the fact and stop.
- **Onchain transactions** need owner approval each time. One standing exception (owner-approved 2026-11-28, `tagcaster-dw5`): the channel top-up timer may `deposit()` 0.2 ETH from `ETS_PLATFORM_KEY` when the channel balance is below 0.03 ETH, at most 0.5 ETH per UTC day ([CLAUDE.md](./CLAUDE.md#channel-top-up)). Changing those limits or the funder needs owner approval. `TAGCASTER_DRY_RUN` changes on Fly always need owner approval.

## Layout

See [CLAUDE.md](./CLAUDE.md#project-structure). What does not run end to end yet: [README.md](./README.md#not-wired-yet).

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

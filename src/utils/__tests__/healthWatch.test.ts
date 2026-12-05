import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";

// scripts/health-watch.mjs is run as a real process with --input (a saved
// daily-check result), a temporary state file and no webhook: it decides and
// records state, and prints the message instead of sending it.
const SCRIPT = fileURLToPath(new URL("../../../scripts/health-watch.mjs", import.meta.url));

let dir: string;
let stateFile: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "health-watch-"));
  stateFile = join(dir, "state.json");
});

function run(health: { status: string; reason: string } | null, extraArgs: string[] = [], env: Record<string, string> = {}) {
  const input = join(dir, "input.json");
  writeFileSync(input, health ? JSON.stringify({ health: { component: "tagcaster", checkedAt: "x", ...health } }) : "not json");
  const { HEALTH_DISCORD_WEBHOOK_URL: _unset, ...baseEnv } = process.env;
  const stdout = execFileSync(process.execPath, [SCRIPT, "--input", input, ...extraArgs], {
    encoding: "utf8",
    env: { ...baseEnv, HEALTH_WATCH_STATE_FILE: stateFile, ...env },
  });
  return JSON.parse(stdout) as { status: string; announced: string; message: string | null; sent: boolean };
}

const OK = { status: "ok", reason: "nothing needs attention" };
const DOWN = { status: "down", reason: "oldest PENDING job is 2000 s old (limit 900 s)" };
const DEGRADED = { status: "degraded", reason: "funder balance 0.1 ETH is below 0.25 ETH" };

describe("health-watch", () => {
  it("says nothing while ok", () => {
    expect(run(OK)).toMatchObject({ status: "ok", announced: "ok", message: null, sent: false });
    expect(run(OK).message).toBeNull();
  });

  it("announces down on the second run in a row, then recovery on the first ok run", () => {
    expect(run(DOWN)).toMatchObject({ announced: "ok", message: null });
    const second = run(DOWN);
    expect(second.announced).toBe("down");
    expect(second.message).toBe("[tagcaster] DOWN: oldest PENDING job is 2000 s old (limit 900 s)");
    expect(run(DOWN).message).toBeNull(); // already announced, reminder not due
    const recovered = run(OK);
    expect(recovered.announced).toBe("ok");
    expect(recovered.message).toMatch(/^\[tagcaster\] RECOVERED: ok again after \d+ min down\.$/);
    expect(run(OK).message).toBeNull();
  });

  it("ignores a single bad run", () => {
    expect(run(DOWN).message).toBeNull();
    expect(run(OK)).toMatchObject({ announced: "ok", message: null });
    expect(run(DOWN).message).toBeNull(); // the count starts again
  });

  it("announces a move from degraded to down", () => {
    run(DEGRADED);
    expect(run(DEGRADED).message).toBe("[tagcaster] DEGRADED: funder balance 0.1 ETH is below 0.25 ETH");
    expect(run(DOWN).message).toBeNull();
    expect(run(DOWN).message).toMatch(/^\[tagcaster\] DOWN: /);
  });

  it("reminds while still down once the reminder interval has passed", () => {
    run(DOWN, [], { HEALTH_WATCH_CONFIRM_RUNS: "1" });
    expect(run(DOWN, [], { HEALTH_WATCH_REMIND_HOURS: "0" }).message).toMatch(/^\[tagcaster\] still DOWN after \d+ min: /);
  });

  it("treats an unusable check result as down", () => {
    expect(run(null, [], { HEALTH_WATCH_CONFIRM_RUNS: "1" }).message).toBe("[tagcaster] DOWN: the daily check returned no result");
  });

  it("--dry-run decides without saving state", () => {
    run(DOWN);
    const before = readFileSync(stateFile, "utf8");
    expect(run(DOWN, ["--dry-run"]).message).toMatch(/DOWN/);
    expect(readFileSync(stateFile, "utf8")).toBe(before);
  });
});

/**
 * Apply the Tagcaster schema with a trustworthy exit code.
 *
 * `drizzle-kit push` catches every error, prints it, and exits 0. It also
 * prompts on data-loss changes. Neither behavior works as a startup gate, so
 * this script applies the same schema diff through drizzle-kit's programmatic
 * API instead. It exits non-zero on any connection or DDL failure, and it
 * refuses data-loss changes rather than prompting.
 *
 * The exit code is failure until a branch below confirms success. drizzle-kit
 * can still stop on an interactive question that this script cannot answer: a
 * rename-or-create choice when a column or table is added and another removed,
 * or a new unique constraint on a populated table. With stdin detached that
 * question never resolves, the event loop drains, and Node would otherwise
 * exit 0 with nothing applied.
 *
 * For an interactive push (including data-loss changes), use `pnpm db:push`.
 *
 * Push writes no migration journal. A database set up this way is refused by
 * src/migrate.ts (`pnpm db:migrate`, Fly release_command). Use it only on a
 * scratch database.
 */
import { pushSchema } from "drizzle-kit/api";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { dbConnectionConfig } from "../src/db/index.js";
import * as schema from "../src/db/schema.js";

let finished = false;
process.exitCode = 1;
process.on("exit", () => {
  if (finished) return;
  // Leading newline: an unanswered prompt leaves the cursor mid-line.
  console.error("\nTagcaster schema push exited before reaching a result, so nothing was applied.");
  console.error("The usual cause is drizzle-kit waiting on an interactive question (shown above, if any).");
  console.error("Review the change and apply it interactively with `pnpm db:push`.");
});

/** Record that the push reached a definite result. Only `ok` clears the failing exit code. */
function finish(ok: boolean): void {
  finished = true;
  process.exitCode = ok ? 0 : 1;
}

async function main(): Promise<void> {
  // Same connection settings as the app and src/migrate.ts.
  const pool = new pg.Pool({
    ...dbConnectionConfig(),
    connectionTimeoutMillis: 5000,
    max: 1,
  });

  try {
    await pool.query("SELECT 1");

    const { hasDataLoss, warnings, statementsToExecute, apply } = await pushSchema(schema, drizzle(pool));

    if (statementsToExecute.length === 0) {
      console.log("Tagcaster schema is up to date");
      finish(true);
      return;
    }

    if (hasDataLoss) {
      console.error("Refusing to apply Tagcaster schema changes that would lose data:");
      for (const warning of warnings) console.error(`  ${warning}`);
      for (const statement of statementsToExecute) console.error(`  ${statement}`);
      console.error("Review the changes and apply them interactively with `pnpm db:push`.");
      finish(false);
      return;
    }

    await apply();
    console.log(`Applied ${statementsToExecute.length} Tagcaster schema statement(s)`);
    finish(true);
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  finish(false);
  console.error("Tagcaster schema push failed:");
  console.error(error);
  process.exit(1);
});

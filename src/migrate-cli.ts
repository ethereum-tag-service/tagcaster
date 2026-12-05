/**
 * Migration entry: apply drizzle/migrations, exit 0 when current, 1 on any failure.
 *
 *   node dist/migrate-cli.js      # Fly release_command (runtime image)
 *   corepack pnpm db:migrate      # local, via tsx
 */

import { formatErrorChain, migrateFromEnv } from "./migrate.js";

migrateFromEnv().catch((error: unknown) => {
  console.error("Tagcaster migration failed:");
  for (const line of formatErrorChain(error)) console.error(`  ${line}`);
  process.exit(1);
});

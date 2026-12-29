import { defineConfig } from "drizzle-kit";

// Website database only (Neon). The processor's schema is ../drizzle.config.ts.
//
// `corepack pnpm db:generate` writes a migration from db/schema.ts into
// drizzle/. It needs no database. Migrations are applied by
// `corepack pnpm db:migrate` (scripts/db-migrate.mjs), not drizzle-kit, so
// there are no credentials here and `drizzle-kit push` has nothing to connect to.
export default defineConfig({
  schema: "./db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
});

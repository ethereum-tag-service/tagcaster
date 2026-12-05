import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle/migrations",
  dialect: "postgresql",
  dbCredentials: {
    host: process.env.DB_HOST || "localhost",
    port: Number.parseInt(process.env.DB_PORT || "5434", 10), // Tagcaster Postgres
    user: process.env.DB_USER || "tagcaster",
    password: process.env.DB_PASSWORD || "tagcaster",
    database: process.env.DB_NAME || "tagcaster",
    ssl: false,
  },
});

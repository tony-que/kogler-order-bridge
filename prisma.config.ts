import "dotenv/config";
import { defineConfig } from "prisma/config";
import { migrationDatabaseUrl } from "./lib/database-url";

// The database URL is optional here so `prisma generate` (run by npm install)
// works on a machine with no database configured, such as CI's install step.
// Commands that touch the database fail clearly without one.
//
// Migrations use the direct (unpooled) connection. On Vercel that's only the
// bridge's own database (BRIDGE_DATABASE_URL_UNPOOLED), never a shared
// DATABASE_URL: see lib/database-url.ts.
const url = migrationDatabaseUrl();

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  ...(url ? { datasource: { url } } : {}),
});

import { execSync } from "node:child_process";
import "dotenv/config";

export const E2E_ADMIN = "e2e-admin@example.com";

// Fresh schema and the bootstrap seed (the e2e admin and default settings) in the e2e database.
export default function setup() {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL, DATABASE_URL_UNPOOLED: "", BRIDGE_DATABASE_URL: "", BRIDGE_DATABASE_URL_UNPOOLED: "", ADMIN_EMAIL: E2E_ADMIN, NODE_ENV: "development" };
  execSync("npx prisma migrate deploy", { env, stdio: "pipe" });
  execSync(
    `psql "${process.env.E2E_DATABASE_URL}" -q -c "TRUNCATE bridge_orders, bridge_runs, bridge_settings, allowed_users, audit_log RESTART IDENTITY CASCADE"`,
    { env, stdio: "pipe" },
  );
  execSync("npx tsx prisma/seed.ts", { env, stdio: "pipe" });
}

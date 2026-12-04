import { execSync } from "node:child_process";
import "dotenv/config";

// Applies migrations to the test database once before the run.
export default function setup() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error("TEST_DATABASE_URL is not set. Point it at an empty Postgres database (see .env.example).");
  }
  if (url === process.env.DATABASE_URL) {
    throw new Error("TEST_DATABASE_URL must differ from DATABASE_URL.");
  }
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: url, DATABASE_URL_UNPOOLED: "", BRIDGE_DATABASE_URL: "", BRIDGE_DATABASE_URL_UNPOOLED: "" }, stdio: "pipe" });
}

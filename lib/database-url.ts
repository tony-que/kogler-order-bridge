// Which database this app uses.
//
// On Vercel, only the bridge's own database: the one connected with the
// connection name BRIDGE (BRIDGE_DATABASE_URL, BRIDGE_DATABASE_URL_UNPOOLED).
// A plain DATABASE_URL is ignored there, because the team's shared
// DATABASE_URL belongs to Remedium Cockpit and the bridge must never touch
// it. Elsewhere (local work, CI, tests), DATABASE_URL is used as usual.

type Env = Record<string, string | undefined>;

export const BRIDGE_DB_MISSING =
  "BRIDGE_DATABASE_URL is not set. On Vercel the bridge only uses its own database: connect a Neon database to this project " +
  "with the connection name BRIDGE (see DEPLOY.md). DATABASE_URL is ignored on Vercel.";

const onVercel = (env: Env) => Boolean(env.VERCEL);

/** The pooled URL the app connects with. */
export function appDatabaseUrl(env: Env = process.env): string | undefined {
  if (env.BRIDGE_DATABASE_URL) return env.BRIDGE_DATABASE_URL;
  if (onVercel(env)) throw new Error(BRIDGE_DB_MISSING);
  return env.DATABASE_URL || undefined;
}

/** The direct URL for migrations (schema changes shouldn't go through a pooler). */
export function migrationDatabaseUrl(env: Env = process.env): string | undefined {
  if (env.BRIDGE_DATABASE_URL_UNPOOLED || env.BRIDGE_DATABASE_URL) return env.BRIDGE_DATABASE_URL_UNPOOLED || env.BRIDGE_DATABASE_URL;
  if (onVercel(env)) throw new Error(BRIDGE_DB_MISSING);
  return env.DATABASE_URL_UNPOOLED || env.DATABASE_URL || undefined;
}

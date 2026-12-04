import { describe, expect, it } from "vitest";
import { appDatabaseUrl, migrationDatabaseUrl } from "@/lib/database-url";

const SHARED = "postgres://remedium";
const OWN = "postgres://bridge-pooled";
const OWN_DIRECT = "postgres://bridge-direct";

describe("database URL", () => {
  it("on Vercel, uses only the bridge's own database", () => {
    const env = { VERCEL: "1", DATABASE_URL: SHARED, DATABASE_URL_UNPOOLED: SHARED, BRIDGE_DATABASE_URL: OWN, BRIDGE_DATABASE_URL_UNPOOLED: OWN_DIRECT };
    expect(appDatabaseUrl(env)).toBe(OWN);
    expect(migrationDatabaseUrl(env)).toBe(OWN_DIRECT);
  });

  it("on Vercel, refuses to fall back to a shared DATABASE_URL", () => {
    const env = { VERCEL: "1", DATABASE_URL: SHARED, DATABASE_URL_UNPOOLED: SHARED };
    expect(() => appDatabaseUrl(env)).toThrow(/BRIDGE_DATABASE_URL is not set/);
    expect(() => migrationDatabaseUrl(env)).toThrow(/connection name BRIDGE/);
  });

  it("elsewhere, uses DATABASE_URL", () => {
    expect(appDatabaseUrl({ DATABASE_URL: "postgres://local" })).toBe("postgres://local");
    expect(migrationDatabaseUrl({ DATABASE_URL: "postgres://local", DATABASE_URL_UNPOOLED: "postgres://direct" })).toBe("postgres://direct");
  });
});

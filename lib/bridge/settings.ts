import type { BridgeMode } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";

export const TIME_ZONE = "America/Chicago";

/** Today's date in Central time, YYYY-MM-DD. */
export function todayCentral(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`);

/** The settings row, created on first use: dry run, picking up POs dated from today. */
export async function getSettings(now = new Date()) {
  const row = await prisma.bridgeSettings.findUnique({ where: { id: 1 } });
  if (row) return row;
  return prisma.bridgeSettings.upsert({
    where: { id: 1 },
    create: { id: 1, goLiveDate: day(todayCentral(now)), updatedBy: "system" },
    update: {},
  });
}

export class SettingsError extends Error {}

export async function updateSettings(
  actor: string,
  input: { mode?: BridgeMode; goLiveDate?: string; vendorName?: string; odooPartner?: { id: number; name: string } },
) {
  const data: { mode?: BridgeMode; goLiveDate?: Date; vendorName?: string; odooPartnerId?: number; odooPartnerName?: string; updatedBy: string } = { updatedBy: actor };
  if (input.mode) data.mode = input.mode;
  if (input.goLiveDate !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.goLiveDate) || Number.isNaN(day(input.goLiveDate).getTime())) throw new SettingsError("Enter the start date as YYYY-MM-DD.");
    data.goLiveDate = day(input.goLiveDate);
  }
  if (input.vendorName !== undefined) {
    const v = input.vendorName.trim();
    if (!v) throw new SettingsError("Enter the vendor name exactly as it appears on Kogler Inc's POs.");
    data.vendorName = v;
  }
  if (input.odooPartner) {
    data.odooPartnerId = input.odooPartner.id;
    data.odooPartnerName = input.odooPartner.name;
  }
  await getSettings();
  const row = await prisma.bridgeSettings.update({ where: { id: 1 }, data });
  const { updatedBy, ...changed } = data;
  void updatedBy;
  await audit(actor, "bridge_settings_changed", JSON.parse(JSON.stringify(changed)));
  return row;
}

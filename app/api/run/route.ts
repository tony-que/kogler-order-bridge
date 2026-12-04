import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { qboConfigured } from "@/lib/qbo/config";
import { odooConfigured } from "@/lib/odoo/client";
import { pruneAuditLog } from "@/lib/audit";
import { runBridge } from "@/lib/bridge/run";

// The hourly bridge run, called by the host's scheduler (vercel.json) with
// "Authorization: Bearer <CRON_SECRET>". Admins use Run now on the home page.

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(header: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16 || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  if (!authorized(req.headers.get("authorization"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // Until both sides are set up there is nothing to do, and that isn't a failure.
  if (!qboConfigured() || !odooConfigured()) return NextResponse.json({ status: "skipped", reason: "QuickBooks or Odoo is not configured" });
  await pruneAuditLog();
  const r = await runBridge({ trigger: "cron" });
  if (r.status === "busy") return NextResponse.json({ status: "busy", runningSince: r.runningSince }, { status: 409 });
  return NextResponse.json(
    { status: r.status, runId: r.runId.toString(), posSeen: r.posSeen, ordersCreated: r.ordersCreated, needsAttention: r.needsAttention, note: r.note, error: r.error },
    { status: r.status === "succeeded" ? 200 : 500 },
  );
}

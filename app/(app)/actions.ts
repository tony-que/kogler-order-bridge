"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/access";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";

export type ActionResult = { ok: true; message: string } | { ok: false; message: string };

/** Run now: the same run as the hourly cron. */
export async function runNowAction(): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { runBridge } = await import("@/lib/bridge/run");
  const r = await runBridge({ trigger: actor });
  revalidatePath("/");
  if (r.status === "busy") return { ok: false, message: "A run is already going. Try again in a minute." };
  if (r.status === "failed") return { ok: false, message: `Run failed: ${r.error}` };
  return { ok: true, message: `Done: ${r.note ?? "nothing to do"}.` };
}

/** Marks a flagged order handled (fixed by hand in Odoo), or skips a PO for good. */
export async function orderAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const id = String(fd.get("poQboId") ?? "");
  const what = fd.get("what");
  const order = await prisma.bridgeOrder.findUnique({ where: { poQboId: id } });
  if (!order) return { ok: false, message: "That PO is no longer in the list." };
  if (what === "handled") {
    if (order.status !== "changed_after_confirm" && order.status !== "deleted_after_confirm") return { ok: false, message: "Only changed or deleted POs are marked handled." };
    // A handled change: the order is confirmed again and watched for further changes (its fingerprint is the changed PO's).
    const notes = [...((order.notes as unknown as string[] | null) ?? []), `${order.status === "changed_after_confirm" ? "PO change" : "PO deletion"} handled in Odoo by ${actor}.`];
    await prisma.bridgeOrder.update({
      where: { poQboId: id },
      data: { status: order.status === "changed_after_confirm" ? "confirmed" : order.status, issues: [], notes, handledAt: new Date(), handledBy: actor },
    });
    await audit(actor, "bridge_order_handled", { po: order.docNumber, status: order.status });
    revalidatePath("/");
    return { ok: true, message: `PO ${order.docNumber} marked handled.` };
  }
  if (what === "ignore") {
    if (order.status === "confirmed") return { ok: false, message: "A confirmed order can't be ignored." };
    await prisma.bridgeOrder.update({ where: { poQboId: id }, data: { status: "ignored", handledAt: new Date(), handledBy: actor } });
    await audit(actor, "bridge_order_ignored", { po: order.docNumber, was: order.status });
    revalidatePath("/");
    return { ok: true, message: `PO ${order.docNumber} will be skipped from now on.` };
  }
  if (what === "unignore") {
    await prisma.bridgeOrder.delete({ where: { poQboId: id } });
    revalidatePath("/");
    return { ok: true, message: `PO ${order.docNumber} will be checked again on the next run.` };
  }
  return { ok: false, message: "Unknown action." };
}

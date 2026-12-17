"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/access";
import { AllowListError, addAllowedUser, removeAllowedUser, setRole } from "@/lib/allowlist";

// Server actions for the admin page. Each one re-checks the caller is an
// admin: actions can be posted directly, so the layout's check isn't enough.
// Next.js rejects server-action posts from other origins, which is the CSRF
// protection for these.

export type ActionResult = { ok: true; message: string } | { ok: false; message: string };

function parseRole(v: FormDataEntryValue | null): "admin" | "viewer" {
  if (v === "admin" || v === "viewer") return v;
  throw new AllowListError("Choose a role.");
}

async function run(fn: () => Promise<string>): Promise<ActionResult> {
  try {
    const message = await fn();
    revalidatePath("/admin");
    return { ok: true, message };
  } catch (err) {
    if (err instanceof AllowListError) return { ok: false, message: err.message };
    throw err;
  }
}

export async function addUserAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  return run(async () => {
    const email = String(fd.get("email") ?? "");
    const role = parseRole(fd.get("role"));
    await addAllowedUser(actor, email, role);
    return `Added ${email.trim().toLowerCase()} as ${role}.`;
  });
}

export async function setRoleAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  return run(async () => {
    const email = String(fd.get("email") ?? "");
    const role = parseRole(fd.get("role"));
    await setRole(actor, email, role);
    return `${email} is now ${role}.`;
  });
}

export async function removeUserAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  return run(async () => {
    const email = String(fd.get("email") ?? "");
    await removeAllowedUser(actor, email);
    return `Removed ${email}.`;
  });
}

// ---------------------------------------------------------------------------
// QuickBooks connection
// ---------------------------------------------------------------------------

export async function testQboAction(): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { testConnection, QboNotConnectedError } = await import("@/lib/qbo/connection");
  const { QboOAuthError } = await import("@/lib/qbo/oauth");
  const { QboConfigError } = await import("@/lib/qbo/config");
  try {
    const name = await testConnection(actor);
    revalidatePath("/admin");
    return { ok: true, message: `Connected: token refreshed and ${name ?? "the company"} answered.` };
  } catch (err) {
    revalidatePath("/admin");
    if (err instanceof QboNotConnectedError || err instanceof QboConfigError) return { ok: false, message: err.message };
    if (err instanceof QboOAuthError) {
      const hint = err.code === "invalid_grant" ? " The connection has expired or was revoked: reconnect QuickBooks." : "";
      return { ok: false, message: `${err.message}.${hint}` };
    }
    throw err;
  }
}

export async function disconnectQboAction(): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { disconnect } = await import("@/lib/qbo/connection");
  const { revoked } = await disconnect(actor);
  revalidatePath("/admin");
  return {
    ok: true,
    message: revoked
      ? "Disconnected. QuickBooks access was revoked."
      : "Disconnected here, but Intuit couldn't be reached to revoke access. Remove the app in QuickBooks under Settings → Apps if it still shows.",
  };
}

// ---------------------------------------------------------------------------
// Odoo and bridge settings
// ---------------------------------------------------------------------------

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function testOdooAction(): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { testOdoo } = await import("@/lib/bridge/odoo-admin");
  const { audit } = await import("@/lib/audit");
  try {
    const name = await testOdoo();
    await audit(actor, "odoo_tested", { ok: true });
    return { ok: true, message: `Connected to Odoo: ${name} answered.` };
  } catch (e) {
    await audit(actor, "odoo_tested", { ok: false, error: errText(e) });
    return { ok: false, message: errText(e) };
  }
}

export type CustomerSearch = ActionResult & { results?: { id: number; name: string; email: string | null }[] };

export async function findCustomerAction(_prev: CustomerSearch | null, fd: FormData): Promise<CustomerSearch> {
  await requireAdmin();
  const { findCustomers } = await import("@/lib/bridge/odoo-admin");
  try {
    const q = String(fd.get("q") ?? "");
    const found = await findCustomers(q);
    if (found.length === 0) return { ok: false, message: q.trim().length < 2 ? "Type at least 2 letters." : `No Odoo company matches "${q.trim()}".` };
    return { ok: true, message: `${found.length} match${found.length === 1 ? "" : "es"}:`, results: found.map((p) => ({ id: p.id, name: p.display_name, email: p.email || null })) };
  } catch (e) {
    return { ok: false, message: errText(e) };
  }
}

export async function setCustomerAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { readPartner } = await import("@/lib/bridge/odoo-admin");
  const { updateSettings } = await import("@/lib/bridge/settings");
  try {
    const id = Number(fd.get("id"));
    if (!Number.isInteger(id) || id <= 0) return { ok: false, message: "Pick a customer." };
    const p = await readPartner(id);
    if (!p) return { ok: false, message: `There's no Odoo contact with id ${id}.` };
    await updateSettings(actor, { odooPartner: { id: p.id, name: p.display_name } });
    revalidatePath("/admin");
    revalidatePath("/");
    return { ok: true, message: `Orders will be entered for ${p.display_name}.` };
  } catch (e) {
    return { ok: false, message: errText(e) };
  }
}

export async function saveSettingsAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const { email: actor } = await requireAdmin();
  const { updateSettings, SettingsError } = await import("@/lib/bridge/settings");
  try {
    const mode = fd.get("mode") === "live" ? "live" : "dry_run";
    const s = await updateSettings(actor, { mode, goLiveDate: String(fd.get("goLiveDate") ?? ""), vendorName: String(fd.get("vendorName") ?? "") });
    revalidatePath("/admin");
    revalidatePath("/");
    return {
      ok: true,
      message:
        s.mode === "live"
          ? `Saved. Live: the next run enters and confirms orders for POs dated from ${s.goLiveDate.toISOString().slice(0, 10)}.`
          : "Saved. Dry run: nothing is entered in Odoo.",
    };
  } catch (e) {
    if (e instanceof SettingsError) return { ok: false, message: e.message };
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Fixing delivery addresses on orders already entered
// ---------------------------------------------------------------------------

export type DeliveryFixState = ActionResult & { report?: import("@/lib/bridge/fix-delivery").FixReport; applied?: boolean };

async function deliveryFix(apply: boolean): Promise<DeliveryFixState> {
  const { email: actor } = await requireAdmin();
  const { fixDeliveryAddresses } = await import("@/lib/bridge/fix-delivery");
  try {
    const report = await fixDeliveryAddresses({ actor, apply });
    const count = (r: string) => report.rows.filter((x) => x.result === r).length;
    if (apply) revalidatePath("/");
    const message = apply
      ? `Fixed ${count("fixed")} order${count("fixed") === 1 ? "" : "s"}${count("failed") ? `; ${count("failed")} failed` : ""}${count("shipped") ? `; ${count("shipped")} already shipped and left alone` : ""}.`
      : count("will_fix") === 0
        ? `Nothing to fix: checked ${report.checked} order${report.checked === 1 ? "" : "s"}.`
        : `${count("will_fix")} order${count("will_fix") === 1 ? "" : "s"} would be changed. Check the list, then press Fix them.`;
    return { ok: !count("failed"), message, report, applied: apply };
  } catch (e) {
    return { ok: false, message: errText(e) };
  }
}

export async function previewDeliveryFixAction(): Promise<DeliveryFixState> {
  return deliveryFix(false);
}

export async function applyDeliveryFixAction(): Promise<DeliveryFixState> {
  return deliveryFix(true);
}

import Link from "next/link";
import type { OrderStatus } from "@/lib/generated/prisma/client";
import { requireViewer } from "@/lib/access";
import { prisma } from "@/lib/db";
import { getSettings } from "@/lib/bridge/settings";
import { OrderButtons, RunNow } from "./order-controls";

export const dynamic = "force-dynamic";

const STATUS: Record<OrderStatus, { label: string; cls: string }> = {
  dry_run: { label: "Dry run: would enter", cls: "bg-current/10" },
  confirmed: { label: "Confirmed in Odoo", cls: "bg-green-600/15 text-green-800 dark:text-green-300" },
  needs_attention: { label: "Needs attention", cls: "bg-red-600/15 text-red-800 dark:text-red-300" },
  not_confirmed: { label: "Created, not confirmed", cls: "bg-amber-500/20 text-amber-900 dark:text-amber-200" },
  changed_after_confirm: { label: "PO changed after confirming", cls: "bg-amber-500/20 text-amber-900 dark:text-amber-200" },
  deleted_after_confirm: { label: "PO deleted after confirming", cls: "bg-amber-500/20 text-amber-900 dark:text-amber-200" },
  ignored: { label: "Skipped", cls: "bg-current/5 opacity-70" },
};

interface Line {
  sku: string;
  name: string;
  qty: number;
  poPrice: number | null;
  odooPrice: number | null;
  odooName?: string | null;
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (n: number | null | undefined) => (n === null || n === undefined ? "—" : usd.format(n));
const date = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "—");
const when = (d: Date | null | undefined) =>
  d ? d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Chicago" }) + " CT" : "—";

function needsAttention(o: { status: OrderStatus; handledAt: Date | null }) {
  if (o.status === "needs_attention" || o.status === "not_confirmed") return true;
  return (o.status === "changed_after_confirm" || o.status === "deleted_after_confirm") && !o.handledAt;
}

export default async function OrdersPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const { role } = await requireViewer();
  const { show } = await searchParams;
  const [settings, orders, lastRun] = await Promise.all([
    getSettings(),
    prisma.bridgeOrder.findMany({ orderBy: [{ poDate: "desc" }, { docNumber: "desc" }], take: 500 }),
    prisma.bridgeRun.findFirst({ orderBy: { startedAt: "desc" } }),
  ]);
  const flagged = orders.filter(needsAttention);
  const list = show === "all" ? orders : show === "attention" || (show === undefined && flagged.length > 0) ? flagged : orders;
  const tab = show === "all" ? "all" : list === flagged ? "attention" : "all";
  const isAdmin = role === "admin";

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-5 px-4 py-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Orders</h1>
          <p className="text-sm opacity-70">
            Kogler Inc POs to {settings.vendorName} dated from {date(settings.goLiveDate)}, and the sales orders entered for them in Odoo
            {settings.odooPartnerName ? ` (customer ${settings.odooPartnerName})` : ""}. Runs every hour.
          </p>
        </div>
        {isAdmin && <RunNow />}
      </div>

      {settings.mode === "dry_run" ? (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          <strong>Dry run.</strong> Nothing is entered in Odoo. Check that each PO below would be entered correctly, then switch to Live on the admin
          page.
        </p>
      ) : (
        <p className="rounded-md border border-green-600/40 bg-green-600/10 px-3 py-2 text-sm">
          <strong>Live.</strong> New POs are entered in Odoo as confirmed sales orders.
        </p>
      )}

      {lastRun && (
        <p className={`text-sm ${lastRun.status === "failed" ? "text-red-700 dark:text-red-400" : "opacity-80"}`} role={lastRun.status === "failed" ? "alert" : undefined}>
          Last run {when(lastRun.startedAt)} ({lastRun.trigger === "cron" ? "hourly" : lastRun.trigger}):{" "}
          {lastRun.status === "failed" ? `failed: ${lastRun.error}` : lastRun.status === "running" ? "running…" : (lastRun.note ?? "done")}
        </p>
      )}

      <nav className="flex gap-2 text-sm" aria-label="Show">
        <Link href="/?show=attention" aria-current={tab === "attention" ? "page" : undefined} className={`rounded-md border px-3 py-1.5 ${tab === "attention" ? "border-current font-semibold" : "border-current/20"}`}>
          Needs attention ({flagged.length})
        </Link>
        <Link href="/?show=all" aria-current={tab === "all" ? "page" : undefined} className={`rounded-md border px-3 py-1.5 ${tab === "all" ? "border-current font-semibold" : "border-current/20"}`}>
          All POs ({orders.length})
        </Link>
      </nav>

      {list.length === 0 ? (
        <p className="text-sm opacity-70">{tab === "attention" ? "Nothing needs attention." : "No POs yet. They appear here after the next run."}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {list.map((o) => {
            const lines = (o.lines as unknown as Line[]) ?? [];
            const issues = (o.issues as unknown as string[]) ?? [];
            const notes = (o.notes as unknown as string[]) ?? [];
            const s = STATUS[o.status];
            return (
              <li key={o.poQboId} className="rounded-lg border border-current/15 p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="font-semibold">
                    PO {o.docNumber}
                    <span className="ml-2 text-sm font-normal opacity-70">
                      dated {date(o.poDate)} · expected {date(o.expectedDate)} · PO total {money(o.poTotal === null ? null : Number(o.poTotal))}
                    </span>
                  </h2>
                  <span className={`rounded px-2 py-0.5 text-xs font-medium ${s.cls}`}>
                    {s.label}
                    {o.handledAt && o.status !== "ignored" ? " · handled" : ""}
                  </span>
                </div>
                {o.odooOrderName && (
                  <p className="mt-1 text-sm">
                    Odoo order <strong>{o.odooOrderName}</strong> · untaxed total {money(o.odooTotal === null ? null : Number(o.odooTotal))}
                  </p>
                )}
                {o.status === "dry_run" && <p className="mt-1 text-sm opacity-80">Estimated at Odoo list prices: {money(o.odooTotal === null ? null : Number(o.odooTotal))}</p>}
                {issues.length > 0 && (
                  <ul className="mt-2 list-disc pl-5 text-sm text-red-800 dark:text-red-300">
                    {issues.map((t, i) => (
                      <li key={i}>{t}</li>
                    ))}
                  </ul>
                )}
                {notes.length > 0 && (
                  <ul className="mt-2 list-disc pl-5 text-sm opacity-80">
                    {notes.map((t, i) => (
                      <li key={i}>{t}</li>
                    ))}
                  </ul>
                )}
                {lines.length > 0 && (
                  <details className="mt-2 text-sm">
                    <summary className="cursor-pointer opacity-80">
                      {lines.length} line{lines.length === 1 ? "" : "s"}
                    </summary>
                    <table className="mt-2 w-full text-left">
                      <thead className="opacity-70">
                        <tr>
                          <th className="py-1 pr-3 font-medium">SKU</th>
                          <th className="py-1 pr-3 font-medium">Odoo product</th>
                          <th className="py-1 pr-3 text-right font-medium">Qty</th>
                          <th className="py-1 pr-3 text-right font-medium">PO price</th>
                          <th className="py-1 text-right font-medium">Odoo price</th>
                        </tr>
                      </thead>
                      <tbody>
                        {lines.map((l, i) => (
                          <tr key={i} className="border-t border-current/10">
                            <td className="py-1 pr-3">{l.sku}</td>
                            <td className="py-1 pr-3">{l.odooName ?? "—"}</td>
                            <td className="py-1 pr-3 text-right tabular-nums">{l.qty}</td>
                            <td className="py-1 pr-3 text-right tabular-nums">{money(l.poPrice)}</td>
                            <td className={`py-1 text-right tabular-nums ${l.poPrice !== null && l.odooPrice !== null && Math.abs(l.poPrice - l.odooPrice) >= 0.005 ? "font-semibold text-amber-800 dark:text-amber-300" : ""}`}>
                              {money(l.odooPrice)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                )}
                {isAdmin && (
                  <div className="mt-3">
                    <OrderButtons
                      poQboId={o.poQboId}
                      canHandle={(o.status === "changed_after_confirm" || o.status === "deleted_after_confirm") && !o.handledAt}
                      canIgnore={o.status === "needs_attention" || o.status === "dry_run"}
                      ignored={o.status === "ignored"}
                    />
                  </div>
                )}
                {o.handledBy && o.status !== "ignored" && (
                  <p className="mt-2 text-xs opacity-60">
                    Marked handled by {o.handledBy}, {when(o.handledAt)}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}

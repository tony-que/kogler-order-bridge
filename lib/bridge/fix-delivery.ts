import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { QboClient } from "@/lib/qbo/client";
import { getAccessToken } from "@/lib/qbo/connection";
import { formatShipTo, shipToOf, type QboPurchaseOrder } from "@/lib/qbo/purchase-orders";
import { getOdooConfig, OdooClient, OdooError } from "@/lib/odoo/client";
import { deliveryAddressId, shipsToCustomer, type OdooCustomer } from "./delivery";
import { getSettings } from "./settings";

// Fixing the Delivery Address on orders the bridge entered before it read
// PO ship-tos: those all deliver to Kogler Inc's own address.
//
// Preview (apply = false) changes nothing. Apply, for each order that still
// delivers to Kogler Inc but whose PO ships to an end customer:
// * finds or creates the end customer's delivery address under Kogler Inc,
// * sets it as the sales order's Delivery Address,
// * sets it on the order's delivery orders that aren't done or cancelled.
// An order whose deliveries are all done is left alone and listed as shipped.
// An order already delivering somewhere other than Kogler Inc (fixed by hand,
// or entered after the ship-to fix) is left alone. Safe to repeat.

export type FixResult = "will_fix" | "fixed" | "shipped" | "failed";

export interface FixRow {
  po: string;
  order: string;
  /** Where it should deliver. */
  to: string;
  result: FixResult;
  /** Which delivery orders were (or would be) changed, or what went wrong. */
  detail: string;
}

export interface FixReport {
  /** Orders entered by the bridge that were checked. */
  checked: number;
  /** Already delivering to the right place (or the PO ships to Kogler Inc). */
  alreadyRight: number;
  /** Orders whose PO is no longer in QuickBooks, or whose Odoo order is gone or cancelled. */
  skipped: number;
  rows: FixRow[];
}

export interface FixOptions {
  actor: string;
  apply: boolean;
  /** Test seams. */
  qboFetch?: typeof fetch;
  odooFetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

interface OdooOrder {
  id: number;
  name: string;
  state: string;
  partner_shipping_id: [number, string] | false;
  picking_ids: number[];
}
interface OdooPicking {
  id: number;
  name: string;
  state: string;
}

export class FixBusyError extends Error {}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const ymd = (d: Date) => d.toISOString().slice(0, 10);

export async function fixDeliveryAddresses(opts: FixOptions): Promise<FixReport> {
  const now = opts.now ?? (() => new Date());
  if (await prisma.bridgeRun.findFirst({ where: { status: "running" } })) {
    throw new FixBusyError("The bridge is running right now. Try again in a minute.");
  }
  const settings = await getSettings(now());
  if (!settings.odooPartnerId) throw new Error("Choose the Kogler Inc customer in Odoo on the admin page first.");
  const partnerId = settings.odooPartnerId;

  const entered = await prisma.bridgeOrder.findMany({
    where: { odooOrderId: { not: null }, status: { in: ["confirmed", "changed_after_confirm", "not_confirmed"] } },
    orderBy: [{ poDate: "asc" }, { docNumber: "asc" }],
  });
  const report: FixReport = { checked: entered.length, alreadyRight: 0, skipped: 0, rows: [] };
  if (entered.length === 0) return report;

  // Their POs in QuickBooks (ship-tos may have been added since the order was entered).
  const conn = await getAccessToken({ fetchImpl: opts.qboFetch, now });
  let token = conn.accessToken;
  const qbo = new QboClient({
    realmId: conn.realmId,
    apiBase: conn.apiBase,
    fetchImpl: opts.qboFetch,
    sleep: opts.sleep,
    getToken: async (force) => {
      if (force) token = (await getAccessToken({ force: true, fetchImpl: opts.qboFetch, now })).accessToken;
      return token;
    },
  });
  const pos = new Map<string, QboPurchaseOrder>();
  for await (const page of qbo.queryAll<QboPurchaseOrder>("PurchaseOrder", `TxnDate >= '${ymd(entered[0].poDate)}'`)) {
    for (const po of page) pos.set(po.Id, po);
  }

  // Their sales orders in Odoo.
  const odoo = new OdooClient(getOdooConfig(), { fetchImpl: opts.odooFetch, sleep: opts.sleep });
  const [customer] = await odoo.searchRead<OdooCustomer>("res.partner", [["id", "=", partnerId]], ["id", "name", "street", "zip"], { limit: 1 });
  const orders = new Map(
    (
      await odoo.searchRead<OdooOrder>("sale.order", [["id", "in", entered.map((o) => o.odooOrderId!)]], ["id", "name", "state", "partner_shipping_id", "picking_ids"])
    ).map((o) => [o.id, o]),
  );
  const placeCache = new Map<string, number | false>();

  for (const row of entered) {
    const po = pos.get(row.poQboId);
    const order = orders.get(row.odooOrderId!);
    if (!po || !order || order.state === "cancel") {
      report.skipped++;
      continue;
    }
    const ship = shipToOf(po);
    const ps = order.partner_shipping_id as unknown;
    const deliversTo = Array.isArray(ps) ? (ps[0] as number) : typeof ps === "number" ? ps : partnerId;
    if (!ship || shipsToCustomer(ship, customer) || deliversTo !== partnerId) {
      report.alreadyRight++;
      continue;
    }

    const to = formatShipTo(ship);
    const base = { po: row.docNumber, order: order.name, to };
    try {
      const pickings = order.picking_ids.length
        ? await odoo.searchRead<OdooPicking>("stock.picking", [["id", "in", order.picking_ids]], ["id", "name", "state"])
        : [];
      const open = pickings.filter((p) => p.state !== "done" && p.state !== "cancel");
      const done = pickings.filter((p) => p.state === "done");
      if (pickings.length > 0 && open.length === 0) {
        report.rows.push({ ...base, result: "shipped", detail: `Already shipped (${pickings.map((p) => p.name).join(", ")}); left as it was.` });
        continue;
      }
      const detail = [
        open.length ? `Delivery order${open.length === 1 ? "" : "s"} ${open.map((p) => p.name).join(", ")}` : "No delivery order yet",
        done.length ? `already shipped and left as is: ${done.map((p) => p.name).join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("; ");
      if (!opts.apply) {
        report.rows.push({ ...base, result: "will_fix", detail });
        continue;
      }

      const addressId = await deliveryAddressId(odoo, partnerId, ship, placeCache);
      await odoo.write("sale.order", [order.id], { partner_shipping_id: addressId });
      await odoo.write(
        "stock.picking",
        open.map((p) => p.id),
        { partner_id: addressId },
      );
      const notes = [...((row.notes as unknown as string[] | null) ?? []), `Delivery address changed to ${to} by ${opts.actor} on ${ymd(now())} (${detail}).`];
      await prisma.bridgeOrder.update({ where: { poQboId: row.poQboId }, data: { notes } });
      await audit(opts.actor, "delivery_address_fixed", { po: row.docNumber, odooOrder: order.name, to, pickings: open.map((p) => p.name) });
      report.rows.push({ ...base, result: "fixed", detail });
    } catch (e) {
      if (e instanceof OdooError && e.status === 401) throw e;
      report.rows.push({ ...base, result: "failed", detail: errText(e) });
    }
  }
  if (opts.apply) {
    await audit(opts.actor, "delivery_addresses_fixed", {
      fixed: report.rows.filter((r) => r.result === "fixed").length,
      failed: report.rows.filter((r) => r.result === "failed").length,
    });
  }
  return report;
}

import { Prisma, type OrderStatus } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { QboApiError, QboClient } from "@/lib/qbo/client";
import { getAccessToken } from "@/lib/qbo/connection";
import { formatShipTo, type QboPurchaseOrder, type ShipTo } from "@/lib/qbo/purchase-orders";
import { getOdooConfig, OdooClient, OdooError } from "@/lib/odoo/client";
import { planPo, productIssues, productsBySku, skuKey, vendorMatches, type OdooProduct, type PlannedPo } from "./plan";
import { getSettings } from "./settings";

// One pass of the bridge: Kogler Inc's QuickBooks purchase orders → sales
// orders in Kogler Industries' Odoo. Run hourly by cron and by "Run now".
//
// For each open PO to the configured vendor, dated on or after the start date:
// * Dry run: records what would be entered (and what's in the way).
// * Live: if nothing is in the way, finds or creates the Odoo sales order
//   (customer reference = PO number) and confirms it. Lines use Odoo's own
//   prices; any difference from the PO price is noted, not blocked.
// * Anything in the way (an unknown SKU, a zero quantity, ...): nothing is
//   entered; the PO shows as "Needs attention" and is checked again next run.
// * A confirmed order is never changed: if its PO changes or is deleted
//   afterwards, it's flagged for someone to update Odoo by hand.
//
// Safe to repeat: before creating an order it looks for one with the same
// customer reference and customer, so a lost response never doubles an order.
//
// Delivery address: when the PO ships to someone other than Kogler Inc (a
// drop-ship to the end customer), the order's Delivery Address is that
// customer, kept as a "Delivery address" contact under Kogler Inc (found by
// name, street and ZIP, created the first time). A PO with no ship-to, or one
// that ships to Kogler Inc's own address, delivers to Kogler Inc as before.

/** A run still "running" after this long died without finishing. */
export const ABANDONED_AFTER_MS = 10 * 60 * 1000;

export interface RunOptions {
  /** "cron", or the email of the admin who pressed Run now. */
  trigger: string;
  /** Test seams. */
  qboFetch?: typeof fetch;
  odooFetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  pageSize?: number;
}

export type RunResult =
  | { status: "busy"; runningSince: Date }
  | { status: "succeeded" | "failed"; runId: bigint; posSeen: number; ordersCreated: number; needsAttention: number; note: string | null; error: string | null };

interface OdooOrder {
  id: number;
  name: string;
  state: string;
  amount_untaxed: number;
}
interface OdooCustomer {
  id: number;
  name: string;
  street: string | false;
  zip: string | false;
}

const squash = (s: string | false | null | undefined) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** True when the ship-to is Kogler Inc itself: its name, or its street and ZIP. */
export function shipsToCustomer(ship: ShipTo, customer: OdooCustomer | undefined): boolean {
  if (!customer) return false;
  const name = squash(ship.name);
  if (name && name === squash(customer.name)) return true;
  return !!ship.street && squash(ship.street) === squash(customer.street) && squash(ship.zip).slice(0, 5) === squash(customer.zip).slice(0, 5);
}

/** Finds the ship-to among Kogler Inc's delivery addresses in Odoo, or creates it there. */
async function deliveryAddressId(odoo: OdooClient, parentId: number, ship: ShipTo, cache: Map<string, number | false>): Promise<number> {
  const [found] = await odoo.searchRead<{ id: number }>(
    "res.partner",
    [["parent_id", "=", parentId], ["type", "=", "delivery"], ["name", "=", ship.name], ["street", "=", ship.street || false], ["zip", "=", ship.zip || false]],
    ["id"],
    { limit: 1 },
  );
  if (found) return found.id;

  const lookup = async (key: string, model: string, domain: unknown[]) => {
    if (!cache.has(key)) {
      const [row] = await odoo.searchRead<{ id: number }>(model, domain, ["id"], { limit: 1 });
      cache.set(key, row?.id ?? false);
    }
    return cache.get(key)!;
  };
  const countryId = await lookup(`country:${ship.country}`, "res.country", ship.country.length === 2 ? [["code", "=", ship.country]] : [["name", "ilike", ship.country]]);
  const stateId = countryId && ship.state ? await lookup(`state:${countryId}:${ship.state}`, "res.country.state", [["code", "=", ship.state], ["country_id", "=", countryId]]) : false;
  return odoo.create("res.partner", {
    parent_id: parentId,
    type: "delivery",
    name: ship.name,
    street: ship.street || false,
    street2: ship.street2 || false,
    city: ship.city || false,
    zip: ship.zip || false,
    country_id: countryId,
    state_id: stateId,
  });
}

interface OdooOrderLine {
  product_id: [number, string] | false;
  price_unit: number;
}

const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const money = (n: number) => `$${n.toFixed(2)}`;
const dec = (n: number | null) => (n === null ? null : new Prisma.Decimal(n.toFixed(2)));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function runBridge(opts: RunOptions): Promise<RunResult> {
  const now = opts.now ?? (() => new Date());
  await prisma.bridgeRun.updateMany({
    where: { status: "running", startedAt: { lt: new Date(now().getTime() - ABANDONED_AFTER_MS) } },
    data: { status: "failed", finishedAt: now(), error: "Abandoned: the run stopped without finishing (timed out or crashed)." },
  });
  const settings = await getSettings(now());

  let runId: bigint;
  try {
    runId = (await prisma.bridgeRun.create({ data: { trigger: opts.trigger, mode: settings.mode, startedAt: now() } })).id;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const running = await prisma.bridgeRun.findFirst({ where: { status: "running" } });
      return { status: "busy", runningSince: running?.startedAt ?? now() };
    }
    throw err;
  }

  const counts = { posSeen: 0, ordersCreated: 0, needsAttention: 0 };
  try {
    if (!settings.odooPartnerId) throw new Error("Choose the Kogler Inc customer in Odoo on the admin page first.");
    const partnerId = settings.odooPartnerId;
    const odoo = new OdooClient(getOdooConfig(), { fetchImpl: opts.odooFetch, sleep: opts.sleep });
    // Kogler Inc's own name and address, to tell a drop-ship from an order shipped to Kogler Inc.
    const [customer] = await odoo.searchRead<OdooCustomer>("res.partner", [["id", "=", partnerId]], ["id", "name", "street", "zip"], { limit: 1 });
    const placeCache = new Map<string, number | false>();

    // 1. Kogler Inc's POs from the start date on (all vendors, so a deleted PO can be told apart).
    const conn = await getAccessToken({ fetchImpl: opts.qboFetch, now });
    let token = conn.accessToken;
    const qbo = new QboClient({
      realmId: conn.realmId,
      apiBase: conn.apiBase,
      fetchImpl: opts.qboFetch,
      sleep: opts.sleep,
      pageSize: opts.pageSize,
      getToken: async (force) => {
        if (force) token = (await getAccessToken({ force: true, fetchImpl: opts.qboFetch, now })).accessToken;
        return token;
      },
    });
    const where = `TxnDate >= '${ymd(settings.goLiveDate)}'`;
    const pos: QboPurchaseOrder[] = [];
    try {
      // Every custom field, not just the first three text ones: the expected date is usually one.
      for await (const page of qbo.queryAll<QboPurchaseOrder>("PurchaseOrder", where, "", { include: "enhancedAllCustomFields" })) pos.push(...page);
    } catch (e) {
      if (!(e instanceof QboApiError) || e.status !== 400) throw e;
      pos.length = 0;
      for await (const page of qbo.queryAll<QboPurchaseOrder>("PurchaseOrder", where)) pos.push(...page);
    }
    const allIds = new Set(pos.map((p) => p.Id));
    const mine = pos.filter((p) => vendorMatches(p, settings.vendorName));
    counts.posSeen = mine.length;

    // 2. Decide what each PO needs.
    const existing = new Map((await prisma.bridgeOrder.findMany()).map((o) => [o.poQboId, o]));
    const todo: PlannedPo[] = [];
    for (const po of mine) {
      const plan = planPo(po);
      const ex = existing.get(po.Id);
      if (ex?.status === "confirmed") {
        if (ex.poHash !== plan.hash) {
          await prisma.bridgeOrder.update({
            where: { poQboId: po.Id },
            data: {
              status: "changed_after_confirm",
              poHash: plan.hash,
              issues: [`PO ${plan.docNumber} changed in QuickBooks after ${ex.odooOrderName ?? "its order"} was confirmed. Update the Odoo order by hand, then mark this handled.`],
              handledAt: null,
              handledBy: null,
            },
          });
          counts.needsAttention++;
        }
        continue;
      }
      if (ex && (ex.status === "changed_after_confirm" || ex.status === "deleted_after_confirm" || ex.status === "ignored")) {
        // Waiting for someone to update Odoo by hand (Mark handled), or skipped on purpose.
        if (ex.status !== "ignored" && !ex.handledAt) counts.needsAttention++;
        continue;
      }
      if (!plan.open) {
        // Closed before it was entered: nothing to do. Drop a dry-run or pending row.
        if (ex && (ex.status === "dry_run" || ex.status === "needs_attention")) await prisma.bridgeOrder.delete({ where: { poQboId: po.Id } });
        if (ex?.status === "not_confirmed") counts.needsAttention++;
        continue;
      }
      todo.push(plan);
    }

    // 3. Odoo products for every SKU involved, by Internal Reference.
    const skus = [...new Set(todo.flatMap((p) => p.lines.map((l) => l.sku)))];
    const products: OdooProduct[] = [];
    for (let i = 0; i < skus.length; i += 200) {
      products.push(
        ...(await odoo.searchRead<OdooProduct>("product.product", [["default_code", "in", skus.slice(i, i + 200)]], ["id", "default_code", "display_name", "sale_ok", "lst_price"])),
      );
    }
    const bySku = productsBySku(products);

    // 4. Enter (or preview) each PO.
    for (const plan of todo) {
      const issues = [...plan.issues, ...productIssues(plan.lines, bySku)];
      const ship = plan.shipTo && !shipsToCustomer(plan.shipTo, customer) ? plan.shipTo : null;
      plan.notes.push(ship ? `Delivers to ${formatShipTo(ship)}.` : `Delivers to ${customer?.name ?? "Kogler Inc"} (the PO ${plan.shipTo ? "ships to Kogler Inc" : "has no ship-to"}).`);
      const product = (sku: string) => (bySku.get(skuKey(sku)) ?? [])[0];
      const lines = plan.lines.map((l) => ({ ...l, odooPrice: product(l.sku)?.lst_price ?? null, odooName: product(l.sku)?.display_name ?? null }));
      const base = {
        docNumber: plan.docNumber,
        poDate: day(plan.poDate),
        expectedDate: plan.expectedDate ? day(plan.expectedDate) : null,
        poHash: plan.hash,
        poTotal: dec(plan.poTotal),
        handledAt: null,
        handledBy: null,
      };
      const save = async (status: OrderStatus, extra: { issues?: string[]; notes?: string[]; lines?: unknown[]; odooOrderId?: number | null; odooOrderName?: string | null; odooTotal?: number | null } = {}) => {
        const data = {
          ...base,
          status,
          issues: extra.issues ?? issues,
          notes: extra.notes ?? plan.notes,
          lines: (extra.lines ?? lines) as Prisma.InputJsonValue,
          odooOrderId: extra.odooOrderId ?? null,
          odooOrderName: extra.odooOrderName ?? null,
          odooTotal: extra.odooTotal === undefined ? null : dec(extra.odooTotal),
        };
        await prisma.bridgeOrder.upsert({ where: { poQboId: plan.poQboId }, create: { poQboId: plan.poQboId, ...data }, update: data });
      };

      if (issues.length > 0) {
        await save("needs_attention");
        counts.needsAttention++;
        continue;
      }
      if (settings.mode === "dry_run") {
        const est = lines.reduce((t, l) => t + (l.odooPrice ?? 0) * l.qty, 0);
        await save("dry_run", { odooTotal: est });
        continue;
      }

      // Live. Look for an order already entered for this PO (a retry, or one keyed in by hand).
      let order: OdooOrder | undefined;
      let created = false;
      try {
        [order] = await odoo.searchRead<OdooOrder>(
          "sale.order",
          [["client_order_ref", "=", plan.docNumber], ["partner_id", "child_of", partnerId]],
          ["id", "name", "state", "amount_untaxed"],
          { limit: 1, order: "id desc" },
        );
        if (!order) {
          const vals: Record<string, unknown> = {
            partner_id: partnerId,
            client_order_ref: plan.docNumber,
            origin: `Kogler Inc PO ${plan.docNumber}`,
            order_line: plan.lines.map((l) => [0, 0, { product_id: product(l.sku)!.id, product_uom_qty: l.qty }]),
          };
          if (plan.expectedDate) vals.commitment_date = `${plan.expectedDate} 12:00:00`;
          if (ship) vals.partner_shipping_id = await deliveryAddressId(odoo, partnerId, ship, placeCache);
          const id = await odoo.create("sale.order", vals);
          created = true;
          [order] = await odoo.searchRead<OdooOrder>("sale.order", [["id", "=", id]], ["id", "name", "state", "amount_untaxed"]);
          if (!order) order = { id, name: `#${id}`, state: "draft", amount_untaxed: 0 };
        }
      } catch (e) {
        if (e instanceof OdooError && e.status === 401) throw e;
        await save("needs_attention", { issues: [`Odoo didn't accept the order: ${errText(e)}`] });
        counts.needsAttention++;
        continue;
      }
      if (!order) throw new Error(`Odoo returned no order for PO ${plan.docNumber}.`);
      if (created) counts.ordersCreated++;

      if (order.state === "cancel") {
        await save("needs_attention", {
          issues: [`${order.name} in Odoo has this PO number and is cancelled. Reopen it or change its customer reference, then it will be entered again.`],
          odooOrderId: order.id,
          odooOrderName: order.name,
        });
        counts.needsAttention++;
        continue;
      }
      if (order.state === "draft" || order.state === "sent") {
        try {
          await odoo.callOn("sale.order", "action_confirm", [order.id]);
        } catch (e) {
          if (e instanceof OdooError && e.status === 401) throw e;
          await save("not_confirmed", {
            issues: [`${order.name} was created in Odoo but couldn't be confirmed: ${errText(e)}. It's a quotation there; it will be tried again next run.`],
            odooOrderId: order.id,
            odooOrderName: order.name,
          });
          counts.needsAttention++;
          continue;
        }
      }

      // Odoo's prices, and where they differ from the PO.
      const odooLines = await odoo.searchRead<OdooOrderLine>("sale.order.line", [["order_id", "=", order.id], ["display_type", "=", false]], ["product_id", "price_unit"]);
      const priceById = new Map(odooLines.filter((l) => l.product_id).map((l) => [(l.product_id as [number, string])[0], l.price_unit]));
      const [after] = await odoo.searchRead<OdooOrder>("sale.order", [["id", "=", order.id]], ["id", "name", "state", "amount_untaxed"]);
      const notes = [...plan.notes];
      if (!created) notes.push(`${order.name} already existed in Odoo for this PO; it was ${order.state === "draft" || order.state === "sent" ? "confirmed" : "left as it was"}.`);
      const finalLines = lines.map((l) => {
        const odooPrice = priceById.get(product(l.sku)!.id) ?? l.odooPrice;
        if (l.poPrice !== null && odooPrice !== null && Math.abs(l.poPrice - odooPrice) >= 0.005) {
          notes.push(`${l.sku}: PO price ${money(l.poPrice)}, Odoo price ${money(odooPrice)}.`);
        }
        return { ...l, odooPrice };
      });
      await save("confirmed", { lines: finalLines, notes, issues: [], odooOrderId: order.id, odooOrderName: (after ?? order).name, odooTotal: (after ?? order).amount_untaxed });
      await audit(opts.trigger, "bridge_order_entered", { po: plan.docNumber, odooOrder: (after ?? order).name, created });
    }

    // 5. POs that disappeared from QuickBooks.
    for (const ex of existing.values()) {
      if (allIds.has(ex.poQboId) || ex.poDate < settings.goLiveDate) continue;
      if (ex.status === "confirmed") {
        await prisma.bridgeOrder.update({
          where: { poQboId: ex.poQboId },
          data: { status: "deleted_after_confirm", issues: [`PO ${ex.docNumber} was deleted in QuickBooks after ${ex.odooOrderName ?? "its order"} was confirmed. Cancel or adjust the Odoo order by hand, then mark this handled.`], handledAt: null, handledBy: null },
        });
        counts.needsAttention++;
      } else if (ex.status === "dry_run" || ex.status === "needs_attention") {
        await prisma.bridgeOrder.delete({ where: { poQboId: ex.poQboId } });
      }
    }

    const otherVendors = [...new Set(pos.filter((p) => !vendorMatches(p, settings.vendorName)).map((p) => p.VendorRef?.name).filter(Boolean))];
    const note = [
      `${mine.length} PO${mine.length === 1 ? "" : "s"} to ${settings.vendorName} since ${ymd(settings.goLiveDate)}`,
      settings.mode === "dry_run" ? `dry run: ${todo.length} checked, nothing entered` : `${counts.ordersCreated} order${counts.ordersCreated === 1 ? "" : "s"} entered`,
      counts.needsAttention ? `${counts.needsAttention} need${counts.needsAttention === 1 ? "s" : ""} attention` : null,
      mine.length === 0 && otherVendors.length ? `vendors seen: ${otherVendors.slice(0, 5).join(", ")}` : null,
    ]
      .filter(Boolean)
      .join("; ");
    await prisma.bridgeRun.update({ where: { id: runId }, data: { status: "succeeded", finishedAt: now(), ...counts, note } });
    await audit(opts.trigger, "bridge_run_succeeded", { runId: runId.toString(), ...counts });
    return { status: "succeeded", runId, ...counts, note, error: null };
  } catch (e) {
    const error = errText(e);
    await prisma.bridgeRun.update({ where: { id: runId }, data: { status: "failed", finishedAt: now(), ...counts, error } });
    await audit(opts.trigger, "bridge_run_failed", { runId: runId.toString(), error });
    return { status: "failed", runId, ...counts, note: null, error };
  }
}

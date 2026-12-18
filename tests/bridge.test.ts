import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { saveConnection } from "@/lib/qbo/connection";
import { runBridge } from "@/lib/bridge/run";
import type { QboPurchaseOrder } from "@/lib/qbo/purchase-orders";
import { FakeQbo } from "./helpers/fake-qbo";
import { FakeOdoo } from "./helpers/fake-odoo";

// The whole bridge against a fake QuickBooks (Kogler Inc) and a fake Odoo (Kogler Industries).

let qbo: FakeQbo;
let odoo: FakeOdoo;

function po(id: string, doc: string, date: string, lines: [string, number, number][], extra: Partial<QboPurchaseOrder> = {}): Omit<QboPurchaseOrder, "MetaData"> {
  return {
    Id: id,
    DocNumber: doc,
    TxnDate: date,
    POStatus: "Open",
    VendorRef: { value: "v1", name: "Kogler Industries" },
    TotalAmt: lines.reduce((t, [, q, p]) => t + q * p, 0),
    Line: lines.map(([sku, qty, price], i) => ({
      Id: String(i + 1),
      DetailType: "ItemBasedExpenseLineDetail",
      Amount: qty * price,
      ItemBasedExpenseLineDetail: { ItemRef: { value: `i-${sku}`, name: `Products:${sku}` }, Qty: qty, UnitPrice: price },
    })),
    ...extra,
  };
}

const run = () => runBridge({ trigger: "test", qboFetch: qbo.fetch, odooFetch: odoo.fetch, now: () => qbo.now(), sleep: async () => {}, pageSize: 2 });
const order = (doc: string) => prisma.bridgeOrder.findFirstOrThrow({ where: { docNumber: doc } });
const setMode = (mode: "dry_run" | "live") => prisma.bridgeSettings.update({ where: { id: 1 }, data: { mode } });

beforeEach(async () => {
  qbo = new FakeQbo();
  odoo = new FakeOdoo();
  await prisma.$executeRaw`TRUNCATE bridge_orders, bridge_runs, bridge_settings, qbo_connection, audit_log RESTART IDENTITY`;
  await saveConnection(
    "admin@example.com",
    "9341458739894245",
    "sandbox",
    {
      accessToken: "access-1",
      refreshToken: "refresh-1",
      accessTokenExpiresAt: new Date(qbo.now().getTime() + 3600_000),
      refreshTokenExpiresAt: new Date(qbo.now().getTime() + 100 * 86_400_000),
    },
    "Kogler Inc",
  );
  await prisma.bridgeSettings.create({
    data: { id: 1, goLiveDate: new Date("2026-12-01T00:00:00Z"), mode: "dry_run", odooPartnerId: 7, odooPartnerName: "Kogler Inc", updatedBy: "test" },
  });
  odoo.addProduct("KG-100", 5);
  odoo.addProduct("KG-200", 7.5);
  qbo.putPo(po("1", "1001", "2026-12-02", [["KG-100", 10, 5], ["KG-200", 4, 7]], { CustomField: [{ DefinitionId: "1", Name: "Expected Date", StringValue: "12/20/2026" }] }));
  qbo.putPo(po("2", "1002", "2026-12-02", [["KG-100", 1, 5]], { VendorRef: { value: "v9", name: "Someone Else" } }));
  qbo.putPo(po("3", "0999", "2026-11-20", [["KG-100", 1, 5]])); // before the start date
  qbo.putPo(po("4", "1003", "2026-12-03", [["KG-999", 2, 9]])); // SKU not in Odoo
});

afterAll(async () => {
  await prisma.$executeRaw`TRUNCATE bridge_orders, bridge_runs, bridge_settings, qbo_connection, audit_log RESTART IDENTITY`;
  await prisma.$disconnect();
});

describe("order bridge", () => {
  it("won't run until the Odoo customer is chosen", async () => {
    await prisma.bridgeSettings.update({ where: { id: 1 }, data: { odooPartnerId: null } });
    expect(await run()).toMatchObject({ status: "failed", error: expect.stringMatching(/Choose the Kogler Inc customer/) });
  });

  it("dry run: shows what would be entered, enters nothing", async () => {
    const r = await run();
    expect(r).toMatchObject({ status: "succeeded", posSeen: 2, ordersCreated: 0, needsAttention: 1 });
    const a = await order("1001");
    expect(a).toMatchObject({ status: "dry_run", odooOrderId: null });
    expect(a.expectedDate?.toISOString().slice(0, 10)).toBe("2026-12-20");
    expect(Number(a.odooTotal)).toBe(10 * 5 + 4 * 7.5);
    expect((await order("1003")).issues).toEqual(["KG-999: no product with this Internal Reference in Odoo."]);
    expect(await prisma.bridgeOrder.count()).toBe(2); // other vendor and pre-start POs are left alone
    expect(odoo.orders).toHaveLength(0);
    expect(odoo.calls.filter((c) => !c.endsWith(".search_read"))).toEqual([]); // reads only
    expect(a.notes).toContain("Delivers to Kogler Inc (the PO has no ship-to).");
  });

  it("live: enters and confirms each PO once, at Odoo's prices, noting differences", async () => {
    await setMode("live");
    expect(await run()).toMatchObject({ status: "succeeded", ordersCreated: 1, needsAttention: 1 });
    expect(odoo.orders).toHaveLength(1);
    expect(odoo.orders[0]).toMatchObject({ client_order_ref: "1001", state: "sale", commitment_date: "2026-12-20 12:00:00", partner_id: [7, "Kogler Inc"] });
    const a = await order("1001");
    expect(a).toMatchObject({ status: "confirmed", odooOrderName: odoo.orders[0].name, issues: [] });
    expect(Number(a.odooTotal)).toBe(80);
    expect(a.notes).toEqual(["Delivers to Kogler Inc (the PO has no ship-to).", "KG-200: PO price $7.00, Odoo price $7.50."]);
    expect(odoo.orders[0].partner_shipping_id).toBeUndefined(); // Odoo uses Kogler Inc's own address
    expect((await order("1003")).status).toBe("needs_attention");

    // Again: nothing new is entered.
    qbo.tick();
    expect(await run()).toMatchObject({ status: "succeeded", ordersCreated: 0 });
    expect(odoo.orders).toHaveLength(1);

    // Once the product exists in Odoo, the waiting PO goes in.
    odoo.addProduct("KG-999", 9);
    expect(await run()).toMatchObject({ ordersCreated: 1, needsAttention: 0 });
    expect((await order("1003")).status).toBe("confirmed");
  });

  it("delivers drop-ship POs to the end customer, reusing the delivery address", async () => {
    await setMode("live");
    odoo.partners[0] = { ...odoo.partners[0], street: "1 Kogler Way", zip: "60446" };
    const acme = { ShipTo: { value: "c5", name: "Acme Trucking" }, ShipAddr: { Line1: "Acme Trucking", Line2: "1200 N Larkin Ave", Line3: "Joliet, IL 60435" } };
    qbo.putPo(po("5", "1005", "2026-12-04", [["KG-100", 2, 5]], acme));
    qbo.putPo(po("6", "1006", "2026-12-04", [["KG-100", 3, 5]], acme));
    // QuickBooks fills in Kogler Inc's own address when no ship-to is chosen.
    qbo.putPo(po("7", "1007", "2026-12-04", [["KG-100", 1, 5]], { ShipAddr: { Line1: "1 Kogler Way", City: "Romeoville", CountrySubDivisionCode: "IL", PostalCode: "60446-1234" } }));

    expect(await run()).toMatchObject({ status: "succeeded", ordersCreated: 4 });
    const delivery = odoo.partners.filter((p) => p.type === "delivery");
    expect(delivery).toHaveLength(1); // created once, then reused
    expect(delivery[0]).toMatchObject({ parent_id: 7, name: "Acme Trucking", street: "1200 N Larkin Ave", city: "Joliet", zip: "60435", state_id: 14, country_id: 233 });
    const so = (ref: string) => odoo.orders.find((o) => o.client_order_ref === ref)!;
    expect(so("1005").partner_shipping_id).toBe(delivery[0].id);
    expect(so("1006").partner_shipping_id).toBe(delivery[0].id);
    expect(so("1005").partner_id).toEqual([7, "Kogler Inc"]); // still billed to Kogler Inc
    expect(so("1007").partner_shipping_id).toBeUndefined();
    expect((await order("1005")).notes).toContain("Delivers to Acme Trucking, 1200 N Larkin Ave, Joliet, IL 60435.");
    expect((await order("1007")).notes).toContain("Delivers to Kogler Inc (the PO ships to Kogler Inc).");
  });

  it("uses an order already in Odoo for the PO instead of entering it twice", async () => {
    await setMode("live");
    const existing = odoo.addOrder("1001", "draft");
    await run();
    expect(odoo.orders.filter((o) => o.client_order_ref === "1001")).toHaveLength(1);
    expect(existing.state).toBe("sale");
    expect(await order("1001")).toMatchObject({ status: "confirmed", odooOrderId: existing.id });
  });

  it("flags a PO that changes or disappears after its order was confirmed, and leaves Odoo alone", async () => {
    await setMode("live");
    await run();
    qbo.putPo(po("1", "1001", "2026-12-02", [["KG-100", 12, 5], ["KG-200", 4, 7]]));
    expect(await run()).toMatchObject({ status: "succeeded", ordersCreated: 0 });
    expect(await order("1001")).toMatchObject({ status: "changed_after_confirm" });
    expect(odoo.orders).toHaveLength(1);

    odoo.addProduct("KG-999", 9);
    await run();
    qbo.deletePo("4");
    await run();
    expect(await order("1003")).toMatchObject({ status: "deleted_after_confirm" });
  });

  it("keeps a PO waiting when Odoo refuses it, and retries a failed confirmation", async () => {
    await setMode("live");
    odoo.failCreate = "Missing required field";
    await run();
    expect(await order("1001")).toMatchObject({ status: "needs_attention", issues: ["Odoo didn't accept the order: Odoo sale.order.create failed: Missing required field"] });
    expect(odoo.orders).toHaveLength(0);

    odoo.failConfirm = "No warehouse";
    await run();
    expect(await order("1001")).toMatchObject({ status: "not_confirmed" });
    expect(odoo.orders[0].state).toBe("draft");

    await run();
    expect(await order("1001")).toMatchObject({ status: "confirmed" });
    expect(odoo.orders).toHaveLength(1);
    expect(odoo.orders[0].state).toBe("sale");
  });

  it("drops a pending PO that was closed or deleted before it was entered", async () => {
    await run();
    qbo.putPo(po("4", "1003", "2026-12-03", [["KG-999", 2, 9]], { POStatus: "Closed" }));
    await run();
    expect(await prisma.bridgeOrder.findUnique({ where: { poQboId: "4" } })).toBeNull();
    qbo.deletePo("1");
    await run();
    expect(await prisma.bridgeOrder.count()).toBe(0);
  });

  it("stops on a rejected Odoo key and runs one at a time", async () => {
    odoo.apiKey = "rotated";
    expect(await run()).toMatchObject({ status: "failed", error: expect.stringMatching(/rejected the API key/) });
    await prisma.bridgeRun.create({ data: { trigger: "other", mode: "dry_run", startedAt: qbo.now() } });
    expect(await run()).toMatchObject({ status: "busy" });
  });

  it("falls back to a plain query when QuickBooks refuses the custom-field option", async () => {
    qbo.rejectInclude = true;
    expect(await run()).toMatchObject({ status: "succeeded", posSeen: 2 });
  });
});

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { saveConnection } from "@/lib/qbo/connection";
import { fixDeliveryAddresses } from "@/lib/bridge/fix-delivery";
import type { QboPurchaseOrder } from "@/lib/qbo/purchase-orders";
import { FakeQbo } from "./helpers/fake-qbo";
import { FakeOdoo } from "./helpers/fake-odoo";

// Fixing the Delivery Address on orders entered before the bridge read PO ship-tos.

let qbo: FakeQbo;
let odoo: FakeOdoo;

const acme = { ShipTo: { value: "c5", name: "Acme Trucking" }, ShipAddr: { Line1: "Acme Trucking", Line2: "1200 N Larkin Ave", Line3: "Joliet, IL 60435" } };

function po(id: string, doc: string, extra: Partial<QboPurchaseOrder> = {}): Omit<QboPurchaseOrder, "MetaData"> {
  return {
    Id: id,
    DocNumber: doc,
    TxnDate: "2026-12-02",
    POStatus: "Open",
    VendorRef: { value: "v1", name: "Kogler Industries" },
    Line: [{ Id: "1", DetailType: "ItemBasedExpenseLineDetail", ItemBasedExpenseLineDetail: { ItemRef: { value: "i", name: "KG-100" }, Qty: 1, UnitPrice: 5 } }],
    ...extra,
  };
}

/** An order the bridge entered earlier: in QuickBooks, in Odoo (delivering to Kogler Inc) and in the bridge's log. */
async function entered(id: string, doc: string, shipTo: Partial<QboPurchaseOrder>, pickingState: string | null, odooExtra: Record<string, unknown> = {}) {
  qbo.putPo(po(id, doc, shipTo));
  const order = odoo.addOrder(doc, "sale", 7, odooExtra);
  const picking = pickingState ? odoo.addPicking(order, pickingState) : null;
  await prisma.bridgeOrder.create({
    data: { poQboId: id, docNumber: doc, poDate: new Date("2026-12-02T00:00:00Z"), status: "confirmed", poHash: "h", odooOrderId: order.id, odooOrderName: order.name, notes: ["Entered."] },
  });
  return { order, picking };
}

const fix = (apply: boolean) => fixDeliveryAddresses({ actor: "admin@example.com", apply, qboFetch: qbo.fetch, odooFetch: odoo.fetch, now: () => qbo.now(), sleep: async () => {} });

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
    data: { id: 1, goLiveDate: new Date("2026-12-01T00:00:00Z"), mode: "live", odooPartnerId: 7, odooPartnerName: "Kogler Inc", updatedBy: "test" },
  });
  odoo.partners[0] = { ...odoo.partners[0], street: "1 Kogler Way", zip: "60446" };
});

afterAll(async () => {
  await prisma.$executeRaw`TRUNCATE bridge_orders, bridge_runs, bridge_settings, qbo_connection, audit_log RESTART IDENTITY`;
  await prisma.$disconnect();
});

describe("fixing delivery addresses on orders already entered", () => {
  it("previews without changing anything, then fixes the order and its open delivery", async () => {
    const { order, picking } = await entered("1", "2001", acme, "assigned");

    const preview = await fix(false);
    expect(preview).toMatchObject({ checked: 1, alreadyRight: 0, skipped: 0 });
    expect(preview.rows).toEqual([
      { po: "2001", order: order.name, to: "Acme Trucking, 1200 N Larkin Ave, Joliet, IL 60435", result: "will_fix", detail: `Delivery order ${picking!.name}` },
    ]);
    expect(odoo.calls.filter((c) => !c.endsWith(".search_read"))).toEqual([]);
    expect(odoo.partners.filter((p) => p.type === "delivery")).toHaveLength(0);

    const done = await fix(true);
    expect(done.rows.map((r) => r.result)).toEqual(["fixed"]);
    const address = odoo.partners.find((p) => p.type === "delivery")!;
    expect(address).toMatchObject({ parent_id: 7, name: "Acme Trucking", city: "Joliet", state_id: 14 });
    expect(order.partner_shipping_id).toEqual([address.id, address.display_name]);
    expect(picking!.partner_id).toEqual([address.id, address.display_name]);
    expect(order.partner_id).toEqual([7, "Kogler Inc"]); // still Kogler Inc's order
    const row = await prisma.bridgeOrder.findUniqueOrThrow({ where: { poQboId: "1" } });
    expect(row.notes).toEqual(["Entered.", expect.stringMatching(/^Delivery address changed to Acme Trucking, .* by admin@example\.com on 2026-12-04/)]);
    expect(await prisma.auditLog.count({ where: { action: "delivery_address_fixed" } })).toBe(1);

    // Again: nothing left to fix.
    expect(await fix(false)).toMatchObject({ alreadyRight: 1, rows: [] });
  });

  it("leaves shipped orders, orders without a drop-ship and orders already delivering elsewhere alone", async () => {
    await entered("2", "2002", acme, "done");
    await entered("3", "2003", {}, "assigned"); // no ship-to
    await entered("4", "2004", { ShipAddr: { Line1: "1 Kogler Way", City: "Romeoville", CountrySubDivisionCode: "IL", PostalCode: "60446" } }, "assigned"); // Kogler Inc itself
    await entered("5", "2005", acme, "assigned", { partner_shipping_id: [55, "Kogler Inc, Acme Trucking"] }); // fixed by hand
    await entered("6", "2006", acme, null); // no delivery order yet

    const r = await fix(true);
    expect(r).toMatchObject({ checked: 5, alreadyRight: 3 });
    expect(r.rows.map((x) => [x.po, x.result])).toEqual([
      ["2002", "shipped"],
      ["2006", "fixed"],
    ]);
    expect(r.rows[1].detail).toBe("No delivery order yet");
    const shipped = odoo.orders.find((o) => o.client_order_ref === "2002")!;
    expect(shipped.partner_shipping_id).toEqual([7, "Kogler Inc"]);
  });

  it("won't run while the bridge is running", async () => {
    await prisma.bridgeRun.create({ data: { trigger: "cron", mode: "live", startedAt: qbo.now() } });
    await expect(fix(false)).rejects.toThrow(/running right now/);
  });
});

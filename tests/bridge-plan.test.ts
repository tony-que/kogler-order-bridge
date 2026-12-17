import { describe, expect, it } from "vitest";
import { planPo, productIssues, productsBySku, skuOf, vendorMatches } from "@/lib/bridge/plan";
import { expectedDateOf, formatShipTo, parseLooseDate, shipToOf } from "@/lib/qbo/purchase-orders";

describe("planPo", () => {
  it("keeps product lines, notes category lines, and flags bad quantities", () => {
    const p = planPo({
      Id: "9",
      DocNumber: " 2040 ",
      TxnDate: "2026-12-05",
      TotalAmt: 130,
      Line: [
        { DetailType: "ItemBasedExpenseLineDetail", ItemBasedExpenseLineDetail: { ItemRef: { value: "1", name: "Finished:KG-100" }, Qty: 10, UnitPrice: 5 } },
        { DetailType: "ItemBasedExpenseLineDetail", ItemBasedExpenseLineDetail: { ItemRef: { value: "2", name: "KG-200" }, Qty: 0 } },
        { DetailType: "AccountBasedExpenseLineDetail", Amount: 80, Description: "Freight", AccountBasedExpenseLineDetail: { AccountRef: { value: "5", name: "Freight In" } } },
      ],
    });
    expect(p.docNumber).toBe("2040");
    expect(p.lines).toEqual([{ sku: "KG-100", name: "Finished:KG-100", qty: 10, poPrice: 5 }]);
    expect(p.issues).toEqual(["KG-200: quantity must be more than 0 (it's 0)."]);
    expect(p.notes).toEqual(['Category line not sent to Odoo: Freight In ($80.00), "Freight".']);
    expect(p.open).toBe(true);
  });

  it("flags a PO with no product lines, and uses the QuickBooks id when there's no PO number", () => {
    const p = planPo({ Id: "9", TxnDate: "2026-12-05", Line: [] });
    expect(p.issues).toEqual(["The PO has no product lines."]);
    expect(p.docNumber).toBe("QBO PO 9");
  });

  it("fingerprints what goes into Odoo, not line order", () => {
    const line = (sku: string, qty: number) => ({ DetailType: "ItemBasedExpenseLineDetail", ItemBasedExpenseLineDetail: { ItemRef: { value: sku, name: sku }, Qty: qty } });
    const a = planPo({ Id: "1", DocNumber: "1", TxnDate: "2026-12-01", Line: [line("A", 1), line("B", 2)] });
    const b = planPo({ Id: "1", DocNumber: "1", TxnDate: "2026-12-01", Line: [line("B", 2), line("A", 1)] });
    const c = planPo({ Id: "1", DocNumber: "1", TxnDate: "2026-12-01", Line: [line("B", 3), line("A", 1)] });
    const d = planPo({ Id: "1", DocNumber: "1", TxnDate: "2026-12-01", DueDate: "2027-01-02", Line: [line("B", 2), line("A", 1)] });
    expect(a.hash).toBe(b.hash);
    expect(c.hash).not.toBe(a.hash);
    expect(d.hash).not.toBe(a.hash);
  });
});

describe("matching", () => {
  it("matches the vendor by name, ignoring case and spacing", () => {
    expect(vendorMatches({ Id: "1", VendorRef: { value: "1", name: "  kogler   industries " } }, "Kogler Industries")).toBe(true);
    expect(vendorMatches({ Id: "1", VendorRef: { value: "1", name: "Kogler Inc" } }, "Kogler Industries")).toBe(false);
  });

  it("takes the SKU from the item name's last segment", () => {
    expect(skuOf("Products:Finished:KG-100 ")).toBe("KG-100");
  });

  it("finds missing, duplicated and unsellable products", () => {
    const by = productsBySku([
      { id: 1, default_code: "KG-100", display_name: "a", sale_ok: true, lst_price: 1 },
      { id: 2, default_code: "KG-200", display_name: "b", sale_ok: true, lst_price: 1 },
      { id: 3, default_code: "kg-200", display_name: "c", sale_ok: true, lst_price: 1 },
      { id: 4, default_code: "KG-300", display_name: "d", sale_ok: false, lst_price: 1 },
      { id: 5, default_code: false, display_name: "e", sale_ok: true, lst_price: 1 },
    ]);
    const lines = ["KG-100", "KG-200", "KG-300", "KG-400"].map((sku) => ({ sku, name: sku, qty: 1, poPrice: null }));
    expect(productIssues(lines, by)).toEqual([
      "KG-200: 2 Odoo products share this Internal Reference.",
      'KG-300: the Odoo product isn\'t set to "Can be sold".',
      "KG-400: no product with this Internal Reference in Odoo.",
    ]);
  });
});

describe("expected date", () => {
  it("reads it from a custom field, then DueDate", () => {
    expect(parseLooseDate("Dec 20, 2026")).toBe("2026-12-20");
    expect(expectedDateOf({ Id: "1", CustomField: [{ Name: "ETA", StringValue: "12/20/26" }], DueDate: "2026-12-31" })).toBe("2026-12-20");
    expect(expectedDateOf({ Id: "1", DueDate: "2026-12-31" })).toBe("2026-12-31");
  });
});

describe("shipToOf", () => {
  it("reads a parsed QuickBooks address and drops the repeated customer name", () => {
    const s = shipToOf({
      Id: "1",
      ShipTo: { value: "5", name: "Acme Trucking" },
      ShipAddr: { Line1: "Acme Trucking", Line2: "1200 N Larkin Ave", City: "Joliet", CountrySubDivisionCode: "il", PostalCode: "604351234" },
    });
    expect(s).toEqual({ name: "Acme Trucking", street: "1200 N Larkin Ave", street2: "", city: "Joliet", state: "IL", zip: "60435-1234", country: "US" });
  });

  it("splits a free-text address ending in City, ST ZIP and a country", () => {
    const s = shipToOf({ Id: "1", ShipAddr: { Line1: "Bob's RV", Line2: "PO Box 55", Line3: "Dock 2", Line4: "Elkhart, IN 46514", Line5: "USA" } });
    expect(s).toEqual({ name: "Bob's RV", street: "PO Box 55", street2: "Dock 2", city: "Elkhart", state: "IN", zip: "46514", country: "US" });
    expect(formatShipTo(s!)).toBe("Bob's RV, PO Box 55, Dock 2, Elkhart, IN 46514");
  });

  it("returns null when the PO has no shipping address", () => {
    expect(shipToOf({ Id: "1" })).toBeNull();
    expect(shipToOf({ Id: "1", ShipAddr: {} })).toBeNull();
  });

  it("leaves the ship-to out of the fingerprint", () => {
    const line = { DetailType: "ItemBasedExpenseLineDetail", ItemBasedExpenseLineDetail: { ItemRef: { value: "A", name: "A" }, Qty: 1 } };
    const a = planPo({ Id: "1", DocNumber: "1", TxnDate: "2026-12-01", Line: [line] });
    const b = planPo({ Id: "1", DocNumber: "1", TxnDate: "2026-12-01", Line: [line], ShipAddr: { Line1: "9 Elm St", Line2: "Joliet, IL 60435" } });
    expect(b.shipTo?.city).toBe("Joliet");
    expect(b.hash).toBe(a.hash);
  });
});

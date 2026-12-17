import { createHash } from "node:crypto";
import { expectedDateOf, shipToOf, type QboPurchaseOrder, type ShipTo } from "@/lib/qbo/purchase-orders";

// Turning one Kogler Inc purchase order into the sales order it should
// become, and everything that would stop it from being entered. Pure: no
// database or network, so it's easy to test.

export interface PoLine {
  sku: string;
  /** The item name on the PO. */
  name: string;
  qty: number;
  /** Unit price on the PO, or null. */
  poPrice: number | null;
}

export interface PlannedPo {
  poQboId: string;
  /** The PO number: the sales order's customer reference in Odoo. */
  docNumber: string;
  poDate: string;
  expectedDate: string | null;
  open: boolean;
  lines: PoLine[];
  /** Things that stop the order from being entered. */
  issues: string[];
  /** Information only. */
  notes: string[];
  poTotal: number | null;
  /** Where the goods go (the PO's ship-to), or null when the PO doesn't say. */
  shipTo: ShipTo | null;
  /**
   * Fingerprint of what goes into Odoo: PO number, expected date and product
   * lines. The ship-to is left out so that orders confirmed before the bridge
   * read ship-tos aren't all flagged as changed.
   */
  hash: string;
}

export interface OdooProduct {
  id: number;
  default_code: string | false;
  display_name: string;
  sale_ok: boolean;
  lst_price: number;
}

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/** The SKU on a PO line: the item name's last ":" segment (QuickBooks writes sub-items as "Category:SKU"). */
export function skuOf(itemName: string): string {
  const parts = itemName.split(":");
  return parts[parts.length - 1].trim();
}

/** True when the PO's vendor is the configured vendor (case and spacing ignored). */
export function vendorMatches(po: QboPurchaseOrder, vendorName: string): boolean {
  return !!po.VendorRef?.name && norm(po.VendorRef.name) === norm(vendorName);
}

export function planPo(po: QboPurchaseOrder): PlannedPo {
  const issues: string[] = [];
  const notes: string[] = [];
  const lines: PoLine[] = [];
  for (const l of po.Line ?? []) {
    if (l.DetailType === "ItemBasedExpenseLineDetail") {
      const ref = l.ItemBasedExpenseLineDetail?.ItemRef;
      const name = ref?.name?.trim() ?? "";
      const sku = name ? skuOf(name) : "";
      const qty = l.ItemBasedExpenseLineDetail?.Qty;
      const price = l.ItemBasedExpenseLineDetail?.UnitPrice;
      if (!sku) {
        issues.push("A product line has no item.");
        continue;
      }
      if (typeof qty !== "number" || !(qty > 0)) {
        issues.push(`${sku}: quantity must be more than 0 (it's ${qty ?? "blank"}).`);
        continue;
      }
      lines.push({ sku, name, qty, poPrice: typeof price === "number" && Number.isFinite(price) ? price : null });
    } else if (l.DetailType === "AccountBasedExpenseLineDetail") {
      const account = l.AccountBasedExpenseLineDetail?.AccountRef?.name ?? "a category";
      notes.push(`Category line not sent to Odoo: ${account}${typeof l.Amount === "number" ? ` ($${l.Amount.toFixed(2)})` : ""}${l.Description ? `, "${l.Description.trim()}"` : ""}.`);
    }
  }
  if (lines.length === 0 && issues.length === 0) issues.push("The PO has no product lines.");

  const docNumber = po.DocNumber?.trim() || `QBO PO ${po.Id}`;
  if (!po.DocNumber?.trim()) notes.push(`The PO has no number; "${docNumber}" is used as the customer reference.`);
  const expectedDate = expectedDateOf(po);
  const hash = createHash("sha256")
    .update(JSON.stringify([docNumber, expectedDate, [...lines].map((l) => [l.sku, l.qty]).sort()]))
    .digest("hex")
    .slice(0, 32);

  return {
    poQboId: po.Id,
    docNumber,
    poDate: (po.TxnDate ?? "").slice(0, 10),
    expectedDate,
    open: (po.POStatus ?? "Open") === "Open",
    lines,
    issues,
    notes,
    poTotal: typeof po.TotalAmt === "number" ? po.TotalAmt : null,
    shipTo: shipToOf(po),
    hash,
  };
}

/** Problems matching the PO's SKUs to Odoo products (by Internal Reference). */
export function productIssues(lines: PoLine[], bySku: Map<string, OdooProduct[]>): string[] {
  const issues: string[] = [];
  for (const sku of new Set(lines.map((l) => l.sku))) {
    const found = bySku.get(norm(sku)) ?? [];
    if (found.length === 0) issues.push(`${sku}: no product with this Internal Reference in Odoo.`);
    else if (found.length > 1) issues.push(`${sku}: ${found.length} Odoo products share this Internal Reference.`);
    else if (!found[0].sale_ok) issues.push(`${sku}: the Odoo product isn't set to "Can be sold".`);
  }
  return issues;
}

/** Odoo products keyed by normalized Internal Reference. */
export function productsBySku(products: OdooProduct[]): Map<string, OdooProduct[]> {
  const m = new Map<string, OdooProduct[]>();
  for (const p of products) {
    if (!p.default_code) continue;
    const k = norm(p.default_code);
    m.set(k, [...(m.get(k) ?? []), p]);
  }
  return m;
}

export const skuKey = norm;

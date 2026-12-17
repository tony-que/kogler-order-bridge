// Kogler Inc's QuickBooks purchase orders: the shapes the bridge reads, and
// the expected date (QuickBooks Online POs have no such field, so it's
// usually a custom field).

export interface QboRef {
  value: string;
  name?: string;
}

export interface QboLinkedTxn {
  TxnId: string;
  TxnType: string;
  TxnLineId?: string;
}

export interface QboItemLine {
  Id?: string;
  DetailType?: string;
  Amount?: number;
  Description?: string;
  ItemBasedExpenseLineDetail?: { ItemRef?: QboRef; Qty?: number; UnitPrice?: number };
  AccountBasedExpenseLineDetail?: { AccountRef?: QboRef };
  LinkedTxn?: QboLinkedTxn[];
}

export interface QboCustomField {
  DefinitionId?: string;
  Name?: string;
  Type?: string;
  StringValue?: string;
  DateValue?: string;
}

/** A QuickBooks address: either parsed (City, PostalCode, ...) or just free-text lines. */
export interface QboAddress {
  Id?: string;
  Line1?: string;
  Line2?: string;
  Line3?: string;
  Line4?: string;
  Line5?: string;
  City?: string;
  CountrySubDivisionCode?: string;
  PostalCode?: string;
  Country?: string;
}

export interface QboPurchaseOrder {
  Id: string;
  MetaData?: { LastUpdatedTime?: string };
  TotalAmt?: number;
  CustomField?: QboCustomField[];
  DocNumber?: string;
  TxnDate?: string;
  DueDate?: string;
  ShipDate?: string;
  POStatus?: string;
  VendorRef?: QboRef;
  /** The "Ship to" customer or vendor chosen on the PO (a drop-ship). */
  ShipTo?: QboRef;
  /** The PO's shipping address. QuickBooks fills in the company's own address when no ship-to is chosen. */
  ShipAddr?: QboAddress;
  Line?: QboItemLine[];
}

const ymd = (s: string | undefined) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");
function validYmd(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/** A date typed into a custom field: 2026-12-15, 12/15/2026, 12/15/26, 12-15-2026, Dec 15 2026, 15 Dec 2026. */
export function parseLooseDate(raw: string | undefined | null): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return validYmd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (m) return validYmd(+m[3], +m[1], +m[2]);
  m = s.match(/^([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/i);
  if (m && MONTHS.includes(m[1].toLowerCase())) return validYmd(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]);
  m = s.match(/^(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})$/i);
  if (m && MONTHS.includes(m[2].toLowerCase())) return validYmd(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  return null;
}

const EXPECTED_NAME = /expect|deliver|eta\b|arriv|receiv|ship|due|ready/i;

/**
 * QuickBooks Online POs have no expected-date field, so it's usually a custom
 * field ("Expected Date", "ETA", ...). Prefer a custom field with such a name;
 * otherwise, the one custom field that holds a date (enhanced custom fields
 * can come back without a name).
 */
export function expectedDateOf(po: QboPurchaseOrder): string | null {
  const fields = (po.CustomField ?? []).map((f) => ({ name: f.Name ?? "", date: parseLooseDate(f.DateValue) ?? parseLooseDate(f.StringValue) }));
  const named = fields.find((f) => f.date && EXPECTED_NAME.test(f.name));
  if (named) return named.date;
  const dated = fields.filter((f) => f.date);
  if (dated.length === 1) return dated[0].date;
  return ymd(po.DueDate) ?? ymd(po.ShipDate);
}


/** Where a PO's goods go: the end customer's delivery address. */
export interface ShipTo {
  /** The ship-to customer's name (or the address's first line when it's a name). */
  name: string;
  street: string;
  street2: string;
  city: string;
  /** Two-letter state code, e.g. "IL", or "" when unknown. */
  state: string;
  zip: string;
  /** Two-letter country code: "US" unless the address says otherwise. */
  country: string;
}

const US_NAMES = /^(us|usa|u\.s\.a?\.?|united states( of america)?)$/i;
const CITY_STATE_ZIP = /^(.*?)[,\s]+([A-Za-z]{2})\.?[,\s]+(\d{5}(?:-?\d{4})?)$/;
const STARTS_LIKE_STREET = /^(\d|p\.?\s*o\.?\s*box\b|box\b|suite\b|ste\b|unit\b)/i;
const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const zip5 = (z: string) => (/^\d{9}$/.test(z) ? `${z.slice(0, 5)}-${z.slice(5)}` : z);

/**
 * The PO's ship-to as an address Odoo can use, or null when the PO doesn't say
 * where to ship. QuickBooks keeps the ship-to customer in ShipTo and the
 * address in ShipAddr, which is either parsed (City, PostalCode, ...) or only
 * free-text lines ending in "City, ST 12345".
 */
export function shipToOf(po: QboPurchaseOrder): ShipTo | null {
  const a = po.ShipAddr;
  const refName = clean(po.ShipTo?.name);
  if (!a) return null;
  let lines = [a.Line1, a.Line2, a.Line3, a.Line4, a.Line5].map(clean).filter(Boolean);
  let city = clean(a.City);
  let state = clean(a.CountrySubDivisionCode);
  let zip = clean(a.PostalCode);
  let country = clean(a.Country);

  if (!city && !zip) {
    // Free-text address: peel the country, then "City, ST 12345", off the end.
    if (lines.length && US_NAMES.test(lines[lines.length - 1])) {
      country = lines[lines.length - 1];
      lines = lines.slice(0, -1);
    }
    const m = lines.length ? lines[lines.length - 1].match(CITY_STATE_ZIP) : null;
    if (m) {
      city = clean(m[1]).replace(/,$/, "");
      state = m[2];
      zip = m[3];
      lines = lines.slice(0, -1);
    }
  }

  // The first line is the customer's name when it repeats the ship-to name, or
  // when it doesn't look like a street and more lines follow.
  let name = refName;
  if (lines.length && refName && lines[0].toLowerCase() === refName.toLowerCase()) lines = lines.slice(1);
  else if (lines.length > 1 && !STARTS_LIKE_STREET.test(lines[0])) {
    if (!name) name = lines[0];
    lines = lines.slice(1);
  }
  const street = lines[0] ?? "";
  if (!street && !city && !zip) return null;
  return {
    name: name || "Delivery address",
    street,
    street2: lines.slice(1).join(", "),
    city,
    state: /^[A-Za-z]{2}$/.test(state) ? state.toUpperCase() : "",
    zip: zip5(zip),
    country: !country || US_NAMES.test(country) ? "US" : country.length === 2 ? country.toUpperCase() : country,
  };
}

/** One line for the order log: "Acme Trucking, 12 Main St, Joliet, IL 60431". */
export function formatShipTo(s: ShipTo): string {
  const place = [s.city, [s.state, s.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [s.name, s.street, s.street2, place, s.country !== "US" ? s.country : ""].filter(Boolean).join(", ");
}

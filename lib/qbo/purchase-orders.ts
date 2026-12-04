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


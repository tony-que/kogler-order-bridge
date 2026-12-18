# Kogler Order Bridge: what it does

Kogler Inc buys from Kogler Industries. Kogler Inc enters its purchase orders in
**QuickBooks Online**; Kogler Industries runs on **Odoo 20 (Odoo.sh)**. The
bridge enters each PO in Odoo as a **confirmed sales order**, so nobody keys it
in by hand.

## Each hourly run

1. Read Kogler Inc's QuickBooks POs dated on or after the **start date**
   (admin setting), with every custom field (`include=enhancedAllCustomFields`,
   falling back to a plain query if QuickBooks refuses it).
2. Keep the POs whose vendor is the **vendor name** setting (default
   "Kogler Industries"; case and spacing ignored) and whose status is Open.
3. For each one, build the order:
   - **Lines:** every item line. The SKU is the item name's last `:` segment and
     must equal an Odoo product's **Internal Reference** (`default_code`).
     Category (account) lines are not sent; they're noted.
   - **Customer:** the Odoo company chosen on the admin page (Kogler Inc).
   - **Delivery address** (`partner_shipping_id`): the PO's ship-to (QuickBooks
     `ShipTo` / `ShipAddr`), when it's someone other than Kogler Inc. It's kept
     in Odoo as a "Delivery address" contact under Kogler Inc, found by name,
     street and ZIP and created the first time. A PO with no ship-to, or one
     that ships to Kogler Inc's own name or street and ZIP, delivers to Kogler
     Inc. The order log notes where each order delivers. The ship-to isn't part
     of the change fingerprint, so changing it after confirmation isn't flagged.
   - **Customer reference** (`client_order_ref`): the PO number. **Source
     document** (`origin`): "Kogler Inc PO <number>".
   - **Delivery date** (`commitment_date`): the PO's expected date, read from a
     custom field named like Expected / Delivery / ETA / Arrival / Ship / Due
     (or the only custom field holding a date), else DueDate, else ShipDate.
   - **Prices:** Odoo's own (pricelist). Where a line's Odoo price differs from
     the PO's unit price, it's noted on the order log, not blocked.
4. **Dry run** (the default): record what would be entered, enter nothing.
   **Live:** look for an Odoo order with this customer reference and customer;
   create one if there's none; confirm it (`action_confirm`).

## Fixing orders entered before ship-tos were read

Admin page → **Fix delivery addresses on orders already entered**. **Preview**
re-reads each entered order's PO from QuickBooks and lists the orders that still
deliver to Kogler Inc although the PO ships to an end customer; it changes
nothing. **Fix them** sets that customer (found or created as a delivery address
under Kogler Inc) as the Delivery Address on the sales order and on its delivery
orders that aren't done or cancelled. Orders whose deliveries are all done are
listed as shipped and left alone; orders already delivering somewhere else
(fixed by hand) are left alone. Each change is noted on the order and in the
audit log. It won't run while a bridge run is in progress, and is safe to repeat.

## Safeguards

- **No duplicates.** An order is looked up by PO number before one is created,
  so a retry after a lost response or an order keyed in by hand is reused, not
  doubled. Writes to Odoo are never retried automatically.
- **No backlog.** Only POs dated on or after the start date are picked up.
- **Nothing half-entered.** If any SKU isn't in Odoo (or is on two products, or
  isn't "Can be sold"), or a quantity isn't above 0, the PO isn't entered. It
  shows as **Needs attention** and is checked again every run, so fixing the
  product in Odoo is enough.
- **Confirmed orders are never changed.** If a PO changes (lines, quantities,
  number or expected date) or is deleted after its order was confirmed, it's
  flagged; someone updates Odoo by hand and presses **Mark handled**. A handled
  change is watched again from then on.
- **Created but not confirmed** (Odoo refused `action_confirm`): flagged, and
  confirming is retried every run.
- An admin can **Skip this PO** for good.
- One run at a time (database lock). A failed run changes nothing it hadn't
  finished; the next run picks up where it left off.

## Access

Microsoft sign-in, limited to allowed tenants, then an allow-list (admin or
viewer). Viewers see the order log; admins also change settings, connect
QuickBooks, choose the Odoo customer, run the bridge and handle flagged POs.
Secrets live only in Vercel environment variables; QuickBooks tokens are stored
encrypted (AES-256-GCM).

## Data

- `bridge_settings`: mode, start date, vendor name, Odoo customer.
- `bridge_orders`: one row per PO: status, Odoo order, issues, notes, lines
  (SKU, qty, PO price, Odoo price), fingerprint of what was sent.
- `bridge_runs`: run history with counts and errors.
- `qbo_connection`, `allowed_users`, `audit_log` (90 days), Auth.js tables.
  Connecting a different QuickBooks company clears the order log and runs.

# Setting up the Kogler Order Bridge

Production runs on **Vercel** with a **Neon Postgres** database. Every push to
`main` runs CI and deploys; each deploy applies database migrations and the
bootstrap seed (`npm run vercel-build`).

Never paste keys, secrets or passwords into chat, email or the repo: they go
only into Vercel's environment variables.

## 1. Vercel project and database

1. Vercel → **Add New → Project → Import** `tony-que/kogler-order-bridge`.
   Framework: Next.js (detected). Leave the build command at its default.
   Node.js version **22.x** (Settings → General).
2. **Storage → Create Database → Neon** → a **new** database for the bridge →
   connect it to this project (all environments) with the **connection name
   `BRIDGE`**. That sets `BRIDGE_DATABASE_URL` and `BRIDGE_DATABASE_URL_UNPOOLED`.
   On Vercel the bridge uses only these and ignores any `DATABASE_URL` (the
   team's shared one belongs to Remedium Cockpit), so it can never touch
   Remedium's database.
3. Add the variables in section 2, then **Redeploy**.

`<APP>` below means the site's address, e.g. `https://kogler-order-bridge.vercel.app`.

## 2. Environment variables (Vercel → Settings → Environment Variables, Production)

| Variable | Value |
| --- | --- |
| `BRIDGE_DATABASE_URL`, `BRIDGE_DATABASE_URL_UNPOOLED` | set by the Neon connection named `BRIDGE` (section 1) |
| `AUTH_SECRET` | `openssl rand -base64 32` |
| `AUTH_URL` | `<APP>` |
| `ADMIN_EMAIL` | your email (the first admin) |
| `TOKEN_ENC_KEY` | `openssl rand -base64 32`. Keep a copy in your password manager. |
| `CRON_SECRET` | `openssl rand -hex 24` (Vercel Cron sends it to `/api/run`) |
| `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET` | your Intuit app's **Production** keys (the same app as Remedium Cockpit is fine) |
| `QBO_ENVIRONMENT` | `production` |
| `QBO_REDIRECT_URI` | `<APP>/api/qbo/callback` |
| `ODOO_URL` | your Odoo.sh address, e.g. `https://kogler.odoo.com` (no trailing slash) |
| `ODOO_DB` | only if that address hosts more than one database: its name |
| `ODOO_API_KEY` | the integration user's API key (section 4) |
| `ODOO_API_KEY_EXPIRES` | that key's expiry date, `YYYY-MM-DD` |
| `AUTH_MICROSOFT_ENTRA_ID_ID`, `AUTH_MICROSOFT_ENTRA_ID_SECRET` | Microsoft sign-in (section 5) |
| `AUTH_MICROSOFT_ENTRA_ID_ALLOWED_TENANTS` | tenant ids allowed to sign in, comma-separated (section 5) |

## 3. Intuit (QuickBooks): connect Kogler Inc's company file

1. developer.intuit.com → your app → **Production** settings → **Redirect URIs**:
   add `<APP>/api/qbo/callback`. (An app can connect any number of company
   files; reusing Remedium Cockpit's app only needs this extra URI.)
2. In the bridge: **Admin → QuickBooks (Kogler Inc) → Connect QuickBooks**,
   sign in as an admin of **Kogler Inc's** QuickBooks and pick that company.
   The admin page then shows the connected company's name: check it.

## 4. Odoo: integration user and API key

The external API needs Odoo's Custom plan; Odoo.sh is on it.

1. In Odoo, create a user for the integration (e.g. "Order Bridge") with
   **Sales: User: All Documents** (enough to create and confirm sales orders).
   Using a dedicated user makes the bridge's orders easy to spot.
2. Sign in as that user → **My Profile → Account Security → New API Key**.
   Give it a description and the longest duration offered (Odoo allows at most
   3 months). Copy the key once into Vercel as `ODOO_API_KEY`, and its expiry
   date as `ODOO_API_KEY_EXPIRES`.
3. Redeploy, then **Admin → Odoo → Test Odoo connection**.
4. **Admin → Kogler Inc in Odoo**: search "Kogler Inc" and press **Use this
   customer**.
5. **Every 3 months:** create a new key before the old one expires, update both
   variables and redeploy. The admin page warns 14 days ahead; if the key lapses,
   runs fail with "Odoo rejected the API key" until it's replaced.

## 5. Microsoft sign-in

Reuse Remedium Cockpit's Entra app registration (it's multi-tenant): in
entra.microsoft.com → App registrations → that app → **Authentication** → add
the redirect URI `<APP>/api/auth/callback/microsoft-entra-id`. Use the same
client id and secret here. For `AUTH_MICROSOFT_ENTRA_ID_ALLOWED_TENANTS`, list
the tenant id of every company whose people will sign in (look one up at
`https://login.microsoftonline.com/<their-domain>/v2.0/.well-known/openid-configuration`,
the GUID in `issuer`). A new tenant's admin approves the app once at
`https://login.microsoftonline.com/<tenant-id>/adminconsent?client_id=<client id>`.
See [`docs/ENTRA_SETUP.md`](docs/ENTRA_SETUP.md) for the full walk-through.

## 6. Go live

1. **Admin → Bridge settings**: keep **Dry run**, set **Pick up POs dated on or
   after** to the first day you want covered, check the vendor name matches
   Kogler Inc's POs exactly, and save.
2. Press **Run now** on the Orders page. Each PO shows what would be entered:
   lines, Odoo products and prices, delivery date. Fix anything under **Needs
   attention** (usually a SKU missing from Odoo).
3. Watch it for a few days of real POs. When the previews are right, choose
   **Live** and save. From the next run, new POs are entered and confirmed.
4. Check the first live orders in Odoo (Sales → filter by the integration user).

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Run failed: "Choose the Kogler Inc customer in Odoo" | Admin → Kogler Inc in Odoo → pick the customer |
| Run failed: "Odoo rejected the API key" | The key expired or was deleted: new key, update `ODOO_API_KEY`, redeploy |
| "0 POs" and "vendors seen: …" in the run note | The vendor name setting doesn't match the POs: copy the name from the note |
| A PO "Needs attention" with "no product with this Internal Reference" | Add or fix the product's Internal Reference in Odoo; the next run enters it |
| "PO changed after confirming" | Update the Odoo order by hand, then **Mark handled** |
| QuickBooks "not connected" | Admin → Connect QuickBooks with a Kogler Inc QuickBooks admin |

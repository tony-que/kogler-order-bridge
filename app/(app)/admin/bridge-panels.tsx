"use client";

import { useActionState } from "react";
import { findCustomerAction, saveSettingsAction, setCustomerAction, testOdooAction, type ActionResult, type CustomerSearch } from "./actions";

const buttonClass = "rounded-md border border-current/30 px-3 py-1.5 text-sm font-medium hover:bg-current/5 disabled:opacity-50";
const inputClass = "rounded-md border border-current/20 bg-transparent px-3 py-1.5 text-sm";

function Message({ state }: { state: ActionResult | null }) {
  if (!state) return null;
  return (
    <p role="status" className={`text-sm ${state.ok ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400"}`}>
      {state.message}
    </p>
  );
}

export function OdooPanel({ configured, url, db, keyExpires }: { configured: boolean; url: string | null; db: string | null; keyExpires: string | null }) {
  const [state, action, pending] = useActionState(async () => testOdooAction(), null);
  if (!configured) {
    return (
      <p className="text-sm opacity-80">
        Odoo isn&apos;t set up. Add <code>ODOO_URL</code> and <code>ODOO_API_KEY</code> (and <code>ODOO_API_KEY_EXPIRES</code>) in Vercel and redeploy (see
        DEPLOY.md).
      </p>
    );
  }
  const daysLeft = keyExpires ? Math.floor((new Date(`${keyExpires}T00:00:00Z`).getTime() - Date.now()) / 86_400_000) : null;
  return (
    <div className="flex flex-col gap-2">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="opacity-70">Server</dt>
        <dd>
          {url}
          {db ? ` (database ${db})` : ""}
        </dd>
        <dt className="opacity-70">API key expires</dt>
        <dd>
          {keyExpires ?? "not recorded (set ODOO_API_KEY_EXPIRES)"}
          {daysLeft !== null && daysLeft <= 14 && (
            <span className="ml-2 font-medium text-red-700 dark:text-red-400">
              {daysLeft < 0 ? "Expired: create a new key in Odoo and update ODOO_API_KEY." : `${daysLeft} days left: create a new key soon.`}
            </span>
          )}
        </dd>
      </dl>
      <form action={action}>
        <button type="submit" disabled={pending} className={buttonClass}>
          {pending ? "Testing…" : "Test Odoo connection"}
        </button>
      </form>
      <Message state={state} />
    </div>
  );
}

export function CustomerPicker({ current }: { current: { id: number; name: string | null } | null }) {
  const [search, searchAction, searching] = useActionState<CustomerSearch | null, FormData>(findCustomerAction, null);
  const [picked, pickAction, picking] = useActionState<ActionResult | null, FormData>(setCustomerAction, null);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">
        {current ? (
          <>
            Orders are entered for <strong>{current.name ?? "customer"}</strong> <span className="opacity-60">(Odoo id {current.id})</span>.
          </>
        ) : (
          <strong className="text-red-700 dark:text-red-400">Not set: the bridge won&apos;t run until you pick Kogler Inc&apos;s customer record in Odoo.</strong>
        )}
      </p>
      <form action={searchAction} className="flex flex-wrap gap-2">
        <input name="q" placeholder="Search Odoo customers, e.g. Kogler Inc" className={`${inputClass} min-w-64`} aria-label="Customer name" />
        <button type="submit" disabled={searching} className={buttonClass}>
          {searching ? "Searching…" : "Find"}
        </button>
      </form>
      <Message state={search} />
      {search?.results && (
        <ul className="flex flex-col gap-1 text-sm">
          {search.results.map((r) => (
            <li key={r.id}>
              <form action={pickAction} className="flex items-center gap-3">
                <input type="hidden" name="id" value={r.id} />
                <span>
                  {r.name} <span className="opacity-60">#{r.id}{r.email ? ` · ${r.email}` : ""}</span>
                </span>
                <button type="submit" disabled={picking} className={buttonClass}>
                  Use this customer
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}
      <Message state={picked} />
    </div>
  );
}

export function SettingsForm({ mode, goLiveDate, vendorName }: { mode: "dry_run" | "live"; goLiveDate: string; vendorName: string }) {
  const [state, action, pending] = useActionState<ActionResult | null, FormData>(saveSettingsAction, null);
  return (
    <form
      action={action}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        const live = new FormData(e.currentTarget).get("mode") === "live";
        if (live && mode !== "live" && !confirm("Go live? From the next run, POs are entered in Odoo as confirmed sales orders.")) e.preventDefault();
      }}
    >
      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium">Mode</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="mode" value="dry_run" defaultChecked={mode === "dry_run"} />
          Dry run: show what would be entered, enter nothing
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="mode" value="live" defaultChecked={mode === "live"} />
          Live: enter and confirm sales orders in Odoo
        </label>
      </fieldset>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Pick up POs dated on or after</span>
        <input type="date" name="goLiveDate" defaultValue={goLiveDate} required className={`${inputClass} w-48`} />
        <span className="opacity-70">Older POs are never entered, so going live doesn&apos;t enter a backlog.</span>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Vendor on Kogler Inc&apos;s POs</span>
        <input name="vendorName" defaultValue={vendorName} required className={`${inputClass} w-72`} />
        <span className="opacity-70">Only POs to this vendor are entered (capital letters and spacing don&apos;t matter).</span>
      </label>
      <div>
        <button type="submit" disabled={pending} className={buttonClass}>
          {pending ? "Saving…" : "Save settings"}
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

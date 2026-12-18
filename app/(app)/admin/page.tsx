import { requireAdmin } from "@/lib/access";
import { listAllowedUsers } from "@/lib/allowlist";
import { getQboConfig, qboConfigured } from "@/lib/qbo/config";
import { connectionStatus } from "@/lib/qbo/connection";
import { getOdooConfig, odooConfigured } from "@/lib/odoo/client";
import { getSettings } from "@/lib/bridge/settings";
import { AllowList } from "./allow-list";
import { QboPanel } from "./qbo-panel";
import { CustomerPicker, OdooPanel, SettingsForm } from "./bridge-panels";
import { DeliveryFixPanel } from "./delivery-fix-panel";

const QBO_FLASH: Record<string, { ok: boolean; message: string }> = {
  connected: { ok: true, message: "QuickBooks connected." },
  connected_new_company: {
    ok: true,
    message: "Connected to a different company than before, so the old company's order log and run history were cleared.",
  },
  denied: { ok: false, message: "The connection was cancelled in QuickBooks." },
  state_mismatch: { ok: false, message: "That connection link expired or came from another browser. Try Connect again." },
  not_configured: { ok: false, message: "QuickBooks keys aren't set on the server." },
  error: { ok: false, message: "QuickBooks didn't accept the connection. Try again; details are in the server log." },
};

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ qbo?: string }> }) {
  const { email } = await requireAdmin();
  const { qbo } = await searchParams;
  const configured = qboConfigured();
  const config = configured ? getQboConfig() : null;
  const odoo = odooConfigured() ? getOdooConfig() : null;
  const [users, status, settings] = await Promise.all([listAllowedUsers(), connectionStatus(config), getSettings()]);
  const iso = (d?: Date | null) => (d ? d.toISOString() : undefined);

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-10 px-4 py-10">
      <h1 className="text-2xl font-semibold">Admin</h1>

      <section aria-labelledby="settings-heading" className="flex flex-col gap-2">
        <h2 id="settings-heading" className="text-lg font-semibold">
          Bridge settings
        </h2>
        <p className="text-sm opacity-70">
          Every hour, open POs from Kogler Inc&apos;s QuickBooks to this vendor are entered in Odoo as confirmed sales orders for the customer below, at
          Odoo&apos;s prices. Start in dry run and check the Orders page before going live.
        </p>
        <SettingsForm mode={settings.mode} goLiveDate={settings.goLiveDate.toISOString().slice(0, 10)} vendorName={settings.vendorName} />
      </section>

      <section aria-labelledby="odoo-heading" className="flex flex-col gap-2">
        <h2 id="odoo-heading" className="text-lg font-semibold">
          Odoo
        </h2>
        <OdooPanel configured={!!odoo} url={odoo?.url ?? null} db={odoo?.db ?? null} keyExpires={odoo?.keyExpires ?? null} />
        <h3 className="mt-3 font-medium">Kogler Inc in Odoo</h3>
        {odoo ? (
          <CustomerPicker current={settings.odooPartnerId ? { id: settings.odooPartnerId, name: settings.odooPartnerName } : null} />
        ) : (
          <p className="text-sm opacity-70">Set up Odoo first.</p>
        )}
      </section>

      {odoo && settings.odooPartnerId && (
        <section aria-labelledby="delivery-fix-heading" className="flex flex-col gap-2">
          <h2 id="delivery-fix-heading" className="text-lg font-semibold">
            Fix delivery addresses on orders already entered
          </h2>
          <p className="text-sm opacity-70">
            Orders entered before the bridge read PO ship-tos deliver to Kogler Inc&apos;s own address. Preview lists those whose PO ships to an end
            customer. Fix them sets that customer as the Delivery Address on the sales order and its open delivery orders. Orders already shipped, or
            already delivering somewhere else, are left alone.
          </p>
          <DeliveryFixPanel />
        </section>
      )}

      <section aria-labelledby="qbo-heading" className="flex flex-col gap-2">
        <h2 id="qbo-heading" className="text-lg font-semibold">
          QuickBooks (Kogler Inc)
        </h2>
        <QboPanel
          configured={configured}
          appEnvironment={config?.environment ?? null}
          flash={qbo ? (QBO_FLASH[qbo] ?? null) : null}
          status={{
            connected: status.connected,
            realmId: status.realmId,
            companyName: status.companyName,
            environment: status.environment,
            environmentMismatch: status.environmentMismatch,
            connectedBy: status.connectedBy,
            connectedAt: iso(status.connectedAt),
            refreshTokenExpiresAt: iso(status.refreshTokenExpiresAt),
            lastRefreshedAt: iso(status.lastRefreshedAt) ?? null,
            lastRefreshError: status.lastRefreshError,
          }}
        />
      </section>

      <section aria-labelledby="users-heading" className="flex flex-col gap-3">
        <h2 id="users-heading" className="text-lg font-semibold">
          Who can sign in
        </h2>
        <p className="text-sm opacity-70">Only these addresses can see the order log. Admins can also change settings and run the bridge.</p>
        <AllowList
          me={email}
          users={users.map((u) => ({
            email: u.email,
            role: u.role,
            addedBy: u.addedBy,
            createdAt: u.createdAt.toISOString(),
          }))}
        />
      </section>
    </main>
  );
}

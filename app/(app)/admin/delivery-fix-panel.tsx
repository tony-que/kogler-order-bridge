"use client";

import { useActionState } from "react";
import { applyDeliveryFixAction, previewDeliveryFixAction, type DeliveryFixState } from "./actions";

const buttonClass = "rounded-md border border-current/30 px-3 py-1.5 text-sm font-medium hover:bg-current/5 disabled:opacity-50";

const LABEL: Record<string, string> = { will_fix: "Will change", fixed: "Changed", shipped: "Already shipped", failed: "Failed" };

// Preview, then fix, the Delivery Address on orders entered before the bridge
// read PO ship-tos. Preview changes nothing; Fix them asks first.
export function DeliveryFixPanel() {
  const [preview, previewAction, previewing] = useActionState<DeliveryFixState | null>(async () => previewDeliveryFixAction(), null);
  const [applied, applyAction, applying] = useActionState<DeliveryFixState | null>(async () => applyDeliveryFixAction(), null);
  const shown = applied ?? preview;
  const canApply = !!preview?.report?.rows.some((r) => r.result === "will_fix") && !applied;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <form action={previewAction}>
          <button type="submit" disabled={previewing || applying} className={buttonClass}>
            {previewing ? "Checking…" : "Preview"}
          </button>
        </form>
        {canApply && (
          <form
            action={applyAction}
            onSubmit={(e) => {
              if (!confirm("Change the delivery address on these orders and their open delivery orders in Odoo?")) e.preventDefault();
            }}
          >
            <button type="submit" disabled={applying} className={buttonClass}>
              {applying ? "Fixing…" : "Fix them"}
            </button>
          </form>
        )}
      </div>
      {shown && (
        <p role="status" className={`text-sm ${shown.ok ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400"}`}>
          {shown.message}
          {shown.report && (shown.report.alreadyRight || shown.report.skipped) ? (
            <span className="opacity-70">
              {" "}
              ({shown.report.alreadyRight} already right{shown.report.skipped ? `, ${shown.report.skipped} skipped: PO or order no longer there` : ""})
            </span>
          ) : null}
        </p>
      )}
      {shown?.report && shown.report.rows.length > 0 && (
        <table className="w-full text-left text-sm">
          <thead className="opacity-70">
            <tr>
              <th className="py-1 pr-3 font-medium">PO</th>
              <th className="py-1 pr-3 font-medium">Odoo order</th>
              <th className="py-1 pr-3 font-medium">Deliver to</th>
              <th className="py-1 pr-3 font-medium">Result</th>
              <th className="py-1 font-medium">Details</th>
            </tr>
          </thead>
          <tbody>
            {shown.report.rows.map((r) => (
              <tr key={`${r.po}-${r.order}`} className="border-t border-current/10 align-top">
                <td className="py-1 pr-3">{r.po}</td>
                <td className="py-1 pr-3">{r.order}</td>
                <td className="py-1 pr-3">{r.to}</td>
                <td className={`py-1 pr-3 ${r.result === "failed" ? "text-red-700 dark:text-red-400" : ""}`}>{LABEL[r.result]}</td>
                <td className="py-1 opacity-80">{r.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

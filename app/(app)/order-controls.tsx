"use client";

import { useActionState } from "react";
import { orderAction, runNowAction, type ActionResult } from "./actions";

const buttonClass = "rounded-md border border-current/30 px-3 py-1.5 text-sm font-medium hover:bg-current/5 disabled:opacity-50";

function Message({ state }: { state: ActionResult | null }) {
  if (!state) return null;
  return (
    <p role="status" className={`text-sm ${state.ok ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400"}`}>
      {state.message}
    </p>
  );
}

export function RunNow() {
  const [state, action, pending] = useActionState(async () => runNowAction(), null);
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <button type="submit" disabled={pending} className={buttonClass}>
        {pending ? "Running…" : "Run now"}
      </button>
      <Message state={state} />
    </form>
  );
}

export function OrderButtons({ poQboId, canHandle, canIgnore, ignored }: { poQboId: string; canHandle: boolean; canIgnore: boolean; ignored: boolean }) {
  const [state, action, pending] = useActionState<ActionResult | null, FormData>(orderAction, null);
  if (!canHandle && !canIgnore && !ignored) return null;
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="poQboId" value={poQboId} />
      {canHandle && (
        <button type="submit" name="what" value="handled" disabled={pending} className={buttonClass}>
          Mark handled
        </button>
      )}
      {canIgnore && (
        <button
          type="submit"
          name="what"
          value="ignore"
          disabled={pending}
          className={buttonClass}
          onClick={(e) => {
            if (!confirm("Skip this PO for good? It won't be entered in Odoo.")) e.preventDefault();
          }}
        >
          Skip this PO
        </button>
      )}
      {ignored && (
        <button type="submit" name="what" value="unignore" disabled={pending} className={buttonClass}>
          Stop skipping
        </button>
      )}
      <Message state={state} />
    </form>
  );
}

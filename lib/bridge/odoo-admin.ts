import { getOdooConfig, OdooClient } from "@/lib/odoo/client";

// Odoo lookups for the admin page.

export interface OdooPartner {
  id: number;
  display_name: string;
  email: string | false;
}

function client(fetchImpl?: typeof fetch) {
  return new OdooClient(getOdooConfig(), { fetchImpl });
}

/** Checks the URL and key work: returns the Odoo company's name. */
export async function testOdoo(fetchImpl?: typeof fetch): Promise<string> {
  const [company] = await client(fetchImpl).searchRead<{ id: number; name: string }>("res.company", [], ["name"], { limit: 1 });
  return company?.name ?? "Odoo";
}

/** Companies (not contacts at them) whose name contains `q`. */
export async function findCustomers(q: string, fetchImpl?: typeof fetch): Promise<OdooPartner[]> {
  const term = q.trim();
  if (term.length < 2) return [];
  return client(fetchImpl).searchRead<OdooPartner>("res.partner", [["name", "ilike", term], ["parent_id", "=", false]], ["id", "display_name", "email"], {
    limit: 10,
    order: "name",
  });
}

export async function readPartner(id: number, fetchImpl?: typeof fetch): Promise<OdooPartner | null> {
  const [p] = await client(fetchImpl).searchRead<OdooPartner>("res.partner", [["id", "=", id]], ["id", "display_name", "email"], { limit: 1 });
  return p ?? null;
}

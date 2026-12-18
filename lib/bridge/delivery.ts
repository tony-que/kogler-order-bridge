import type { OdooClient } from "@/lib/odoo/client";
import type { ShipTo } from "@/lib/qbo/purchase-orders";

// Delivery addresses: the end customer a Kogler Inc PO ships to, kept in Odoo
// as a "Delivery address" contact under Kogler Inc. Used when entering new
// orders (run.ts) and when fixing orders entered before ship-tos were read
// (fix-delivery.ts).

export interface OdooCustomer {
  id: number;
  name: string;
  street: string | false;
  zip: string | false;
}

const squash = (s: string | false | null | undefined) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** True when the ship-to is Kogler Inc itself: its name, or its street and ZIP. */
export function shipsToCustomer(ship: ShipTo, customer: OdooCustomer | undefined): boolean {
  if (!customer) return false;
  const name = squash(ship.name);
  if (name && name === squash(customer.name)) return true;
  return !!ship.street && squash(ship.street) === squash(customer.street) && squash(ship.zip).slice(0, 5) === squash(customer.zip).slice(0, 5);
}

/** Finds the ship-to among Kogler Inc's delivery addresses in Odoo, or creates it there. */
export async function deliveryAddressId(odoo: OdooClient, parentId: number, ship: ShipTo, cache: Map<string, number | false>): Promise<number> {
  const [found] = await odoo.searchRead<{ id: number }>(
    "res.partner",
    [["parent_id", "=", parentId], ["type", "=", "delivery"], ["name", "=", ship.name], ["street", "=", ship.street || false], ["zip", "=", ship.zip || false]],
    ["id"],
    { limit: 1 },
  );
  if (found) return found.id;

  const lookup = async (key: string, model: string, domain: unknown[]) => {
    if (!cache.has(key)) {
      const [row] = await odoo.searchRead<{ id: number }>(model, domain, ["id"], { limit: 1 });
      cache.set(key, row?.id ?? false);
    }
    return cache.get(key)!;
  };
  const countryId = await lookup(`country:${ship.country}`, "res.country", ship.country.length === 2 ? [["code", "=", ship.country]] : [["name", "ilike", ship.country]]);
  const stateId = countryId && ship.state ? await lookup(`state:${countryId}:${ship.state}`, "res.country.state", [["code", "=", ship.state], ["country_id", "=", countryId]]) : false;
  return odoo.create("res.partner", {
    parent_id: parentId,
    type: "delivery",
    name: ship.name,
    street: ship.street || false,
    street2: ship.street2 || false,
    city: ship.city || false,
    zip: ship.zip || false,
    country_id: countryId,
    state_id: stateId,
  });
}

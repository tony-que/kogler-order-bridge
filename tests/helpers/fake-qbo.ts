import type { QboPurchaseOrder } from "@/lib/qbo/purchase-orders";

// An in-memory stand-in for Intuit's token endpoint and Accounting API, used
// as the fetch implementation in tests. It copies the real API's behavior
// where the bridge depends on it:
// * STARTPOSITION / MAXRESULTS paging, a TxnDate >= '…' filter and SELECT COUNT(*)
// * CDC returns records changed since a time, deleted ones as tombstones

type Entity = "PurchaseOrder";

export class FakeQbo {
  purchaseOrders = new Map<string, QboPurchaseOrder>();
  /** Deleted documents: entity, id, when. */
  tombstones: { entity: Entity; id: string; at: Date }[] = [];

  /** Every request URL, for assertions. */
  calls: string[] = [];
  /** Respond 429 to the next N API (not token) requests. */
  throttleNext = 0;
  /** Token endpoint answers invalid_grant. */
  refreshFails = false;
  /** Answer queries that ask for include=enhancedAllCustomFields with a 400. */
  rejectInclude = false;

  private tokenN = 1;
  private clock = new Date("2026-12-04T18:00:00Z");

  /** Advances the fake's notion of "now", used for LastUpdatedTime. */
  tick(ms = 60_000) {
    this.clock = new Date(this.clock.getTime() + ms);
    return this.clock;
  }
  now() {
    return this.clock;
  }

  private store(entity: Entity): Map<string, QboPurchaseOrder> {
    return { PurchaseOrder: this.purchaseOrders }[entity];
  }

  /** Adds or edits a PO, stamping LastUpdatedTime with the fake clock. */
  putPo(po: Omit<QboPurchaseOrder, "MetaData">) {
    const stamped = { ...po, MetaData: { LastUpdatedTime: this.tick().toISOString() } } as QboPurchaseOrder;
    this.purchaseOrders.set(po.Id, stamped);
    return stamped;
  }

  deletePo(id: string) {
    this.purchaseOrders.delete(id);
    this.tombstones.push({ entity: "PurchaseOrder", id, at: this.tick() });
  }

  fetch: typeof fetch = async (input, init) => {
    void init;
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    this.calls.push(url.pathname + url.search);
    const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

    if (url.hostname === "oauth.platform.intuit.com") {
      if (this.refreshFails) return json({ error: "invalid_grant" }, 400);
      this.tokenN++;
      return json({
        access_token: `access-${this.tokenN}`,
        refresh_token: `refresh-${this.tokenN}`,
        expires_in: 3600,
        x_refresh_token_expires_in: 8726400,
      });
    }
    if (this.throttleNext > 0) {
      this.throttleNext--;
      return json({ Fault: { Error: [{ Message: "ThrottleExceeded", code: "003001" }] } }, 429);
    }
    if (url.pathname.endsWith("/query")) {
      if (this.rejectInclude && url.searchParams.get("include")) return json({ Fault: { Error: [{ Message: "Unsupported include" }] } }, 400);
      return json(this.query(url.searchParams.get("query") ?? ""));
    }
    if (url.pathname.endsWith("/cdc")) {
      return json(this.cdc(url.searchParams.get("entities")!.split(","), new Date(url.searchParams.get("changedSince")!)));
    }
    if (url.pathname.includes("/companyinfo/")) {
      return json({ CompanyInfo: { CompanyName: "Kogler Inc" } });
    }
    return json({ Fault: { Error: [{ Message: `Unknown path ${url.pathname}` }] } }, 404);
  };

  private query(q: string) {
    const m = q.match(/^SELECT (\*|COUNT\(\*\)) FROM (\w+)(?: WHERE (.+?))?(?: ORDERBY (\w+))?(?: STARTPOSITION (\d+) MAXRESULTS (\d+))?$/);
    if (!m) throw new Error(`FakeQbo can't parse query: ${q}`);
    const [, sel, entity, where, orderBy, start, max] = m;
    let rows = [...this.store(entity as Entity).values()];
    if (where?.startsWith("TxnDate >= ")) {
      const d = where.match(/'(.+)'/)![1];
      rows = rows.filter((r) => (r.TxnDate ?? "") >= d);
    }
    if (orderBy === "TxnDate") rows.sort((a, b) => (a.TxnDate ?? "").localeCompare(b.TxnDate ?? ""));
    if (sel !== "*") return { QueryResponse: { totalCount: rows.length } };
    const from = Number(start ?? 1) - 1;
    const page = rows.slice(from, from + Number(max ?? 1000));
    return { QueryResponse: page.length ? { [entity]: page, startPosition: from + 1, maxResults: page.length } : {} };
  }

  private cdc(entities: string[], since: Date) {
    const blocks = entities.map((entity) => {
      const live = [...this.store(entity as Entity).values()].filter((r) => new Date(r.MetaData?.LastUpdatedTime ?? 0) >= since);
      const dead = this.tombstones
        .filter((t) => t.entity === entity && t.at >= since)
        .map((t) => ({ Id: t.id, status: "Deleted", MetaData: { LastUpdatedTime: t.at.toISOString() } }));
      const list = [...live, ...dead];
      return list.length ? { [entity]: list, startPosition: 1, maxResults: list.length } : {};
    });
    return { CDCResponse: [{ QueryResponse: blocks }], time: this.clock.toISOString() };
  }
}

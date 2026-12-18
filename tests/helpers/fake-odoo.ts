// An in-memory stand-in for Odoo's External JSON-2 API (POST /json/2/<model>/<method>),
// with just the models and domain operators the bridge uses.

type Row = Record<string, unknown> & { id: number };
type Leaf = [string, string, unknown];

export class FakeOdoo {
  apiKey = "odoo-test-key";
  products: Row[] = [];
  partners: Row[] = [{ id: 7, display_name: "Kogler Inc", name: "Kogler Inc", email: "ap@koglerinc.example", parent_id: false }];
  orders: Row[] = [];
  lines: Row[] = [];
  countries: Row[] = [{ id: 233, code: "US", name: "United States" }];
  states: Row[] = [
    { id: 14, code: "IL", name: "Illinois", country_id: [233, "United States"] },
    { id: 15, code: "IN", name: "Indiana", country_id: [233, "United States"] },
  ];
  company = { id: 1, name: "Kogler Industries" };
  /** Every call as "model.method", for assertions. */
  calls: string[] = [];
  /** Make the next sale.order create / action_confirm fail with this message. */
  failCreate: string | null = null;
  failConfirm: string | null = null;
  private nextId = 100;

  addProduct(code: string, price: number, extra: Partial<Row> = {}) {
    const p = { id: this.nextId++, default_code: code, display_name: `[${code}] Product ${code}`, sale_ok: true, lst_price: price, ...extra };
    this.products.push(p);
    return p;
  }

  /** An order keyed in by hand (or left over from a lost response). */
  addOrder(ref: string, state = "draft", partnerId = 7) {
    const o = { id: this.nextId++, name: `S${String(this.nextId).padStart(5, "0")}`, client_order_ref: ref, partner_id: [partnerId, "Kogler Inc"], state, amount_untaxed: 0 };
    this.orders.push(o);
    return o;
  }

  private match(row: Row, domain: Leaf[]): boolean {
    return domain.every(([field, op, value]) => {
      const raw = row[field];
      const v = Array.isArray(raw) && raw.length === 2 && typeof raw[0] === "number" ? raw[0] : raw;
      switch (op) {
        case "=":
          return v === value || (value === false && (v === undefined || v === null || v === false));
        case "in":
          return (value as unknown[]).includes(v);
        case "ilike":
          return String(v ?? "").toLowerCase().includes(String(value).toLowerCase());
        case "child_of":
          return v === value;
        default:
          throw new Error(`FakeOdoo: unsupported operator ${op}`);
      }
    });
  }

  private table(model: string): Row[] {
    const t = {
      "product.product": this.products,
      "res.partner": this.partners,
      "res.country": this.countries,
      "res.country.state": this.states,
      "sale.order": this.orders,
      "sale.order.line": this.lines,
      "res.company": [this.company],
    }[model];
    if (!t) throw new Error(`FakeOdoo: unknown model ${model}`);
    return t as Row[];
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== `bearer ${this.apiKey}`) return json({ name: "werkzeug.exceptions.Unauthorized", message: "Invalid apikey" }, 401);
    const m = url.pathname.match(/^\/json\/2\/([\w.]+)\/(\w+)$/);
    if (!m) return json({ name: "NotFound", message: "not found" }, 404);
    const [, model, method] = m;
    this.calls.push(`${model}.${method}`);
    const body = JSON.parse(String(init?.body ?? "{}")) as { domain?: Leaf[]; fields?: string[]; limit?: number; vals_list?: Record<string, unknown>[]; ids?: number[] };

    if (method === "search_read") {
      let rows = this.table(model).filter((r) => this.match(r, body.domain ?? []));
      if (body.limit) rows = rows.slice(0, body.limit);
      return json(rows.map((r) => Object.fromEntries(["id", ...(body.fields ?? Object.keys(r))].map((f) => [f, r[f] ?? false]))));
    }
    if (model === "res.partner" && method === "create") {
      const ids = (body.vals_list ?? []).map((vals) => {
        const id = this.nextId++;
        this.partners.push({ ...vals, id, display_name: `Kogler Inc, ${String(vals.name)}` });
        return id;
      });
      return json(ids);
    }
    if (model === "sale.order" && method === "create") {
      if (this.failCreate) {
        const message = this.failCreate;
        this.failCreate = null;
        return json({ name: "odoo.exceptions.ValidationError", message }, 422);
      }
      const ids = (body.vals_list ?? []).map((vals) => {
        const id = this.nextId++;
        let total = 0;
        for (const [, , l] of vals.order_line as [number, number, { product_id: number; product_uom_qty: number }][]) {
          const p = this.products.find((x) => x.id === l.product_id)!;
          const price = p.lst_price as number;
          total += price * l.product_uom_qty;
          this.lines.push({ id: this.nextId++, order_id: [id, ""], product_id: [p.id, p.display_name], product_uom_qty: l.product_uom_qty, price_unit: price, display_type: false });
        }
        this.orders.push({ ...vals, id, name: `S${String(id).padStart(5, "0")}`, state: "draft", amount_untaxed: total, partner_id: [vals.partner_id as number, "Kogler Inc"] });
        return id;
      });
      return json(ids);
    }
    if (model === "sale.order" && method === "action_confirm") {
      if (this.failConfirm) {
        const message = this.failConfirm;
        this.failConfirm = null;
        return json({ name: "odoo.exceptions.UserError", message }, 422);
      }
      for (const id of body.ids ?? []) this.orders.find((o) => o.id === id)!.state = "sale";
      return json(true);
    }
    return json({ name: "NotImplemented", message: `${model}.${method}` }, 400);
  };
}

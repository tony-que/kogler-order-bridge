// A small client for Odoo's External JSON-2 API (Odoo 19+):
//   POST {ODOO_URL}/json/2/<model>/<method>
//   Authorization: bearer <API key>, X-Odoo-Database: <db> (optional)
// Each call runs in its own Odoo transaction. Read calls are retried on
// throttling and server errors; writes (create, action_confirm) never are,
// because a retry after a lost response could enter an order twice. The
// bridge looks orders up by PO number before creating one instead.

export class OdooError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly odooName: string | null = null,
  ) {
    super(message);
    this.name = "OdooError";
  }
}

export class OdooConfigError extends Error {}

export interface OdooConfig {
  /** e.g. https://kogler.odoo.com (no trailing slash). */
  url: string;
  /** Needed only when the server hosts more than one database. */
  db: string | null;
  apiKey: string;
  /** ODOO_API_KEY_EXPIRES (YYYY-MM-DD), if set: Odoo API keys last at most 3 months. */
  keyExpires: string | null;
}

export function odooConfigured(): boolean {
  return Boolean(process.env.ODOO_URL && process.env.ODOO_API_KEY);
}

export function getOdooConfig(): OdooConfig {
  const url = process.env.ODOO_URL?.trim().replace(/\/+$/, "");
  const apiKey = process.env.ODOO_API_KEY?.trim();
  if (!url || !apiKey) throw new OdooConfigError("Odoo isn't set up: set ODOO_URL and ODOO_API_KEY in Vercel and redeploy.");
  if (!/^https:\/\//.test(url) && !/^http:\/\/localhost(:\d+)?$/.test(url)) throw new OdooConfigError("ODOO_URL must start with https://");
  const expires = process.env.ODOO_API_KEY_EXPIRES?.trim() || null;
  return { url, db: process.env.ODOO_DB?.trim() || null, apiKey, keyExpires: expires && /^\d{4}-\d{2}-\d{2}$/.test(expires) ? expires : null };
}

const READ_METHODS = new Set(["search_read", "search", "read", "search_count", "fields_get", "context_get"]);
const RETRYABLE = new Set([429, 502, 503, 504]);
const MAX_TRIES = 4;

export type Domain = unknown[];

export class OdooClient {
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Requests made, for the run log. */
  requests = 0;

  constructor(
    private readonly cfg: OdooConfig,
    opts: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {},
  ) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async call<T>(model: string, method: string, body: Record<string, unknown> = {}): Promise<T> {
    const url = `${this.cfg.url}/json/2/${model}/${method}`;
    const headers: Record<string, string> = {
      Authorization: `bearer ${this.cfg.apiKey}`,
      "Content-Type": "application/json; charset=utf-8",
      "User-Agent": "kogler-order-bridge",
    };
    if (this.cfg.db) headers["X-Odoo-Database"] = this.cfg.db;
    const retry = READ_METHODS.has(method);
    for (let attempt = 1; ; attempt++) {
      this.requests++;
      let res: Response;
      try {
        res = await this.fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body), cache: "no-store" });
      } catch (err) {
        if (retry && attempt < MAX_TRIES) {
          await this.sleep(500 * 2 ** (attempt - 1));
          continue;
        }
        throw new OdooError(`Couldn't reach Odoo at ${this.cfg.url}: ${err instanceof Error ? err.message : String(err)}`, 0);
      }
      if (res.ok) return (await res.json()) as T;
      if (retry && RETRYABLE.has(res.status) && attempt < MAX_TRIES) {
        await this.sleep(500 * 2 ** (attempt - 1));
        continue;
      }
      let name: string | null = null;
      let message = `HTTP ${res.status}`;
      try {
        const err = (await res.json()) as { name?: string; message?: string };
        name = err.name ?? null;
        if (err.message) message = err.message;
      } catch {
        /* not JSON */
      }
      if (res.status === 401) {
        throw new OdooError("Odoo rejected the API key (expired or revoked). Create a new key in Odoo and update ODOO_API_KEY in Vercel.", 401, name);
      }
      throw new OdooError(`Odoo ${model}.${method} failed: ${message}`, res.status, name);
    }
  }

  searchRead<T>(model: string, domain: Domain, fields: string[], opts: { limit?: number; order?: string } = {}): Promise<T[]> {
    return this.call<T[]>(model, "search_read", { domain, fields, ...opts });
  }

  async create(model: string, vals: Record<string, unknown>): Promise<number> {
    const ids = await this.call<number[] | number>(model, "create", { vals_list: [vals] });
    const id = Array.isArray(ids) ? ids[0] : ids;
    if (typeof id !== "number") throw new OdooError(`Odoo ${model}.create returned no id`, 200);
    return id;
  }

  /** Updates records. A write, so never retried. */
  async write(model: string, ids: number[], vals: Record<string, unknown>): Promise<void> {
    if (ids.length === 0) return;
    await this.call<boolean>(model, "write", { ids, vals });
  }

  callOn<T = unknown>(model: string, method: string, ids: number[]): Promise<T> {
    return this.call<T>(model, method, { ids });
  }
}

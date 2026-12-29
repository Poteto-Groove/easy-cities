/** テスト用の部品。本物の通信、時計、乱数は使わない。 */
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { after, test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";
import app, { type Deps } from "./app.ts";
import {
  type Database,
  type Provider,
  type Result,
  type Statement,
  Store,
  type Value,
} from "./store.ts";

export const ORIGIN = "https://cities.example";
/** 2027-01-01 00:00:00 UTC。 */
export const START = 1_798_761_600;
export const MINUTE = 60;
export const HOUR = 3600;
export const DAY = 86_400;

export function test(name: string, run: () => Promise<void>): void {
  void nodeTest(name, run);
}

const folder = new URL("../migrations/", import.meta.url);
const migrations = readdirSync(folder)
  .sort()
  .map((name) => readFileSync(new URL(name, folder), "utf8"));

/** Node の SQLite を、D1 と同じ形で包む。 */
class SqliteDatabase implements Database {
  readonly raw = new DatabaseSync(":memory:");

  constructor() {
    // D1 では常に有効。SQLite では接続ごとに有効にする。
    this.raw.exec("PRAGMA foreign_keys = ON");
    for (const sql of migrations) this.raw.exec(sql);
  }

  prepare(sql: string): SqliteStatement {
    return new SqliteStatement(this.raw, sql, []);
  }

  async batch<T>(statements: Statement[]): Promise<Result<T>[]> {
    this.raw.exec("BEGIN");
    try {
      const results = statements.map((statement) => (statement as SqliteStatement).run<T>());
      this.raw.exec("COMMIT");
      return results;
    } catch (error) {
      this.raw.exec("ROLLBACK");
      throw error;
    }
  }
}

class SqliteStatement implements Statement {
  readonly #db: DatabaseSync;
  readonly #sql: string;
  readonly #values: Value[];

  constructor(db: DatabaseSync, sql: string, values: Value[]) {
    this.#db = db;
    this.#sql = sql;
    this.#values = values;
  }

  bind(...values: Value[]): SqliteStatement {
    return new SqliteStatement(this.#db, this.#sql, values);
  }

  async all<T>(): Promise<Result<T>> {
    return this.run<T>();
  }

  run<T>(): Result<T> {
    const statement = this.#db.prepare(this.#sql);
    const reads = statement.columns().length > 0;
    const results = reads ? (statement.all(...this.#values) as T[]) : [];
    const changes = reads ? 0 : Number(statement.run(...this.#values).changes);
    const pages = this.#db.prepare(
      "SELECT page_count * page_size AS size FROM pragma_page_count, pragma_page_size",
    );
    return { results, meta: { changes, size_after: (pages.get() as { size: number }).size } };
  }
}

/** `npm run test:d1` では、Wrangler が手元で動かす D1 を使う。Cloudflare には接続しない。 */
const local = process.env.npm_lifecycle_event === "test:d1" ? await localD1() : undefined;

async function localD1() {
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath: fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)),
    persist: false,
    remoteBindings: false,
  });
  after(() => proxy.dispose());
  return proxy.env.DB;
}

export async function openDatabase(): Promise<Database> {
  if (!local) return new SqliteDatabase();
  const { results } = await local
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
    )
    .all<{ name: string }>();
  const drops = results.map(({ name }) => `DROP TABLE "${name}"`);
  const creates = migrations
    .flatMap((sql) => sql.replace(/^--.*$/gm, "").split(/;\s*$/m))
    .filter((sql) => sql.trim());
  await local.batch(
    ["PRAGMA defer_foreign_keys = on", ...drops, ...creates].map((sql) => local.prepare(sql)),
  );
  return local;
}

export const addressOf = (input: string | URL | Request) =>
  input instanceof Request ? input.url : input.toString();

/** 3つのサービスの代わり。code に「種類:利用者 ID」を入れると、その人としてログインする。 */
class FakeServices {
  requests: { url: string; init: RequestInit }[] = [];
  /** 次の Google の ID トークンに上書きする値。 */
  claims: Record<string, unknown> = {};
  down = false;
  now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  readonly fetch: typeof fetch = async (input, init = {}) => {
    const url = addressOf(input);
    this.requests.push({ url, init });
    if (this.down) throw new TypeError(`connect failed: ${url}`);
    if (url.endsWith("/users/@me") || url === "https://api.github.com/user") {
      const id = new Headers(init.headers).get("Authorization")?.replace("Bearer token-", "");
      return Response.json({
        id: url.includes("github") ? Number(id) : id,
        email: "secret@example.com",
      });
    }
    const form = init.body as URLSearchParams;
    const [subject, nonce] = (form.get("code") ?? "").split("|");
    if (subject === "bad") return Response.json({ error: "bad_verification_code" });
    const claims = {
      iss: "https://accounts.google.com",
      aud: form.get("client_id"),
      exp: this.now() + HOUR,
      sub: subject,
      nonce,
      ...this.claims,
    };
    const encoded = Buffer.from(JSON.stringify(claims)).toString("base64url");
    return Response.json({ access_token: `token-${subject}`, id_token: `e30.${encoded}.c2ln` });
  };
}

export class World {
  now = START;
  closed = false;
  logs: Record<string, string>[] = [];
  readonly services = new FakeServices(() => this.now);
  readonly db: Database;
  readonly store: Store;
  readonly deps: Deps;
  #seed = 0;

  constructor(db: Database) {
    this.db = db;
    this.store = new Store(db);
    const client = (name: string) => ({ id: `${name}-id`, secret: `${name}-secret` });
    this.deps = {
      store: this.store,
      origin: ORIGIN,
      signingKey: "test-signing-key",
      clients: { google: client("google"), discord: client("discord"), github: client("github") },
      fetch: this.services.fetch,
      now: () => this.now,
      random: (bytes) => {
        const seed = ++this.#seed;
        return Uint8Array.from({ length: bytes }, (_, i) => (seed >> ((i % 4) * 8)) ^ (i * 37));
      },
      registrationClosed: async () => this.closed,
      log: (entry) => this.logs.push(entry),
    };
  }

  static async open(): Promise<World> {
    return new World(await openDatabase());
  }

  async rows<T = Record<string, unknown>>(sql: string, ...values: Value[]): Promise<T[]> {
    return (
      await this.db
        .prepare(sql)
        .bind(...values)
        .all<T>()
    ).results.map((row) => ({ ...row }));
  }

  async count(table: string): Promise<number> {
    return (await this.rows<{ n: number }>(`SELECT count(*) AS n FROM ${table}`))[0].n;
  }

  browser(): Browser {
    return new Browser(this);
  }

  /** 登録まで済ませたブラウザ。 */
  async player(provider: Provider, subject: string): Promise<Browser> {
    const browser = this.browser();
    await browser.register(provider, subject);
    return browser;
  }
}

export interface Landing {
  account: string | null;
  provider: string | null;
  pending: string | null;
}

/** Cookie を持つブラウザ。tag は、開いているタブが覚えているアカウント。 */
export class Browser {
  readonly cookies = new Map<string, string>();
  tag = "";
  readonly world: World;

  constructor(world: World) {
    this.world = world;
  }

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookies.size)
      headers.set("Cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await app.fetch(
      new Request(ORIGIN + path, { ...init, headers }),
      this.world.deps,
    );
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split("; ");
      const [name, value] = [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)];
      if (attributes.includes("Max-Age=0")) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }

  /** ゲームの画面からの要求。 */
  call(
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: BodyInit,
  ): Promise<Response> {
    const own = method === "GET" ? undefined : { Origin: ORIGIN, "X-Easy-Cities": "1" };
    return this.request(path, {
      method,
      headers: { ...own, "X-Account": this.tag, ...headers },
      body,
    });
  }

  /** 認証画面へ移るところまで。 */
  async start(provider: Provider, purpose = "login"): Promise<URL> {
    const response = await this.request(`/api/login/${provider}?purpose=${purpose}`);
    return new URL(response.headers.get("Location") ?? "");
  }

  /** 認証画面で承認し、ゲームへ戻る。 */
  async finish(
    provider: Provider,
    subject: string,
    at: URL,
    extra: Record<string, string> = {},
  ): Promise<Landing> {
    const { searchParams } = at;
    const query = new URLSearchParams({
      state: searchParams.get("state") ?? "",
      code: `${subject}|${searchParams.get("nonce")}`,
      ...extra,
    });
    return landing(await this.request(`/api/callback/${provider}?${query.toString()}`));
  }

  async visit(provider: Provider, subject: string, purpose = "login"): Promise<Landing> {
    const at = await this.start(provider, purpose);
    return at.origin === ORIGIN ? parse(at) : this.finish(provider, subject, at);
  }

  confirm(path: "/api/account" | "/api/links", pending: string | null): Promise<Response> {
    return this.call("POST", path, {}, JSON.stringify({ pending }));
  }

  async register(provider: Provider, subject: string): Promise<void> {
    const { pending } = await this.visit(provider, subject);
    const response = await this.confirm("/api/account", pending);
    if (response.status !== 201)
      throw new Error(`register: ${response.status} ${await response.text()}`);
    await this.open();
  }

  async link(provider: Provider, subject: string): Promise<void> {
    const { pending } = await this.visit(provider, subject, "link");
    const response = await this.confirm("/api/links", pending);
    if (response.status !== 204)
      throw new Error(`link: ${response.status} ${await response.text()}`);
  }

  /** ページを開き、アカウントを覚える。 */
  async open(): Promise<{
    account: string;
    providers: string[];
    generation: number;
    save: SaveOutline | null;
  }> {
    const me = await (
      await this.call("GET", "/api/me")
    ).json<Awaited<ReturnType<Browser["open"]>>>();
    this.tag = me.account;
    return me;
  }

  put(generation: number, city: string, headers: Record<string, string> = {}): Promise<Response> {
    return this.call(
      "PUT",
      "/api/save",
      { ...outline(city), "If-Match": `"${generation}"`, ...headers },
      city,
    );
  }

  async saves(): Promise<SaveOutline[]> {
    return (await (await this.call("GET", "/api/saves")).json<{ saves: SaveOutline[] }>()).saves;
  }
}

export interface SaveOutline {
  generation: number;
  savedAt: number;
  kept: boolean;
  population: number;
  hash: string;
}

export function outline(city: string): Record<string, string> {
  const hash = Buffer.from(city).toString("hex").padEnd(64, "0").slice(0, 64);
  return {
    "X-Save-Population": String(city.length),
    "X-Save-Money": "-500",
    "X-Save-Month": "12",
    "X-Save-Map-Size": "128",
    "X-Save-Hash": hash,
  };
}

const parse = (url: URL): Landing => {
  const values = new URLSearchParams(url.hash.slice(1));
  return {
    account: values.get("account"),
    provider: values.get("provider"),
    pending: values.get("pending"),
  };
};

function landing(response: Response): Landing {
  const url = new URL(response.headers.get("Location") ?? "");
  if (url.origin + url.pathname + url.search !== `${ORIGIN}/`)
    throw new Error(`戻り先が違う: ${url.href}`);
  return parse(url);
}

/** 失敗の理由。 */
export const errorOf = async (response: Response) =>
  (await response.json<{ error: string }>()).error;

export const statuses = (responses: Response[]) =>
  responses.map(({ status }) => status).sort((a, b) => a - b);

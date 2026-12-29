/** テスト用の、API の代わり。server/ の決まりのうち、画面と同期が頼るものだけを写す。 */
import type { Provider, Summary } from "./cloud-api";

type Row = Summary & { body: Uint8Array<ArrayBuffer> };
type Account = { tag: string; providers: Provider[]; generation: number; saves: Row[] };
type Session = { name: string; verified: boolean };
const HOUR = 3600;

export class TestServer {
  /** UNIX 秒。2027-01-01 00:00:00 UTC。 */
  now = 1_798_761_600;
  private readonly accounts = new Map<string, Account>();
  private readonly sessions = new Map<number, Session>();
  private readonly pending = new Map<string, { device: number; name: string; link?: Provider }>();
  private seed = 0;

  private hex = () => (++this.seed).toString(16).padStart(64, "0");

  /** 登録がなければ作り、その端末でログインする。 */
  async login(device: number, name: string): Promise<void> {
    if (!this.accounts.has(name)) this.create(name);
    this.sessions.set(device, { name, verified: true });
  }
  async logout(device: number): Promise<void> {
    this.sessions.delete(device);
  }
  /** 初めてのログイン先で戻ってきたところ。確認待ちの識別子を返す。 */
  async visit(device: number, name: string): Promise<string> {
    const pending = this.hex();
    this.pending.set(pending, { device, name });
    return pending;
  }

  private create(name: string): Account {
    const account: Account = {
      tag: `tag-${name}-${++this.seed}`,
      providers: ["google"],
      generation: 0,
      saves: [],
    };
    this.accounts.set(name, account);
    return account;
  }

  async handle(device: number, path: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    const method = init.method ?? "GET";
    const fail = (status: number, error: string, extra: object = {}) =>
      Response.json({ error, ...extra }, { status });
    if (method !== "GET" && headers.get("X-Easy-Cities") !== "1") return fail(403, "forbidden");
    const route = `${method} ${path.replace("/api", "")}`;
    if (route === "POST /account") {
      const { pending } = JSON.parse(await new Response(init.body).text()) as { pending: string };
      const found = this.pending.get(pending);
      if (found?.device !== device) return fail(409, "pending-invalid");
      this.pending.delete(pending);
      const { tag, providers } = this.create(found.name);
      this.sessions.set(device, { name: found.name, verified: true });
      return Response.json({ account: tag, providers, generation: 0, save: null }, { status: 201 });
    }
    if (route === "POST /logout") {
      this.sessions.delete(device);
      return new Response(null, { status: 204 });
    }
    const session = this.sessions.get(device);
    const account = session && this.accounts.get(session.name);
    if (!session || !account) return fail(401, "signed-out");
    const latest = () => {
      const row = account.saves[0] as Row | undefined;
      return { generation: account.generation, save: row ? outline(row) : null };
    };
    if (route === "GET /me")
      return Response.json({ account: account.tag, providers: account.providers, ...latest() });
    if (headers.get("X-Account") !== account.tag) return fail(409, "account-changed");
    if (route === "DELETE /sessions") {
      for (const [id, { name }] of this.sessions)
        if (name === session.name) this.sessions.delete(id);
      return new Response(null, { status: 204 });
    }
    if (route === "DELETE /account") {
      if (!session.verified) return fail(403, "verify-required");
      this.accounts.delete(session.name);
      return new Response(null, { status: 204 });
    }
    if (route === "GET /saves") return Response.json({ saves: account.saves.map(outline) });
    const wanted = /^GET \/saves?(?:\/(\d+))?$/.exec(route);
    if (wanted) {
      const row = wanted[1]
        ? account.saves.find(({ generation }) => generation === Number(wanted[1]))
        : (account.saves[0] as Row | undefined);
      if (!row) return fail(404, "no-save");
      return new Response(row.body, {
        headers: {
          "Content-Type": "application/gzip",
          "X-Save-Generation": String(row.generation),
          "X-Save-Saved-At": String(row.savedAt),
          "X-Save-Population": String(row.population),
          "X-Save-Money": String(row.money),
          "X-Save-Month": String(row.month),
          "X-Save-Map-Size": String(row.mapSize),
          "X-Save-Hash": row.hash,
          ...(!wanted[1] && { ETag: `"${account.generation}"` }),
        },
      });
    }
    if (route !== "PUT /save" && route !== "DELETE /save") return fail(404, "not-found");
    if (headers.get("If-Match") !== `"${account.generation}"`)
      return fail(412, "conflict", latest());
    if (method === "DELETE") {
      if (account.saves.length) account.generation++;
      account.saves = [];
      return Response.json({ generation: account.generation });
    }
    const number = (name: string) => Number(headers.get(name));
    if (headers.get("X-Save-Keep") === "1" && account.saves.length)
      account.saves = account.saves
        .filter(({ kept }) => !kept)
        .map((row, i) => (i ? row : { ...row, kept: true }));
    // 今届いた街の1つ前が、さらに1つ前から1時間たっていなければ消し、5世代にする。
    let plain = account.saves.filter(({ kept }) => !kept);
    if (plain.length > 1 && plain[0].savedAt < plain[1].savedAt + HOUR) plain = plain.slice(1);
    plain = plain.slice(0, 4);
    account.generation++;
    const row: Row = {
      generation: account.generation,
      savedAt: this.now,
      kept: false,
      population: number("X-Save-Population"),
      money: number("X-Save-Money"),
      month: number("X-Save-Month"),
      mapSize: number("X-Save-Map-Size"),
      hash: headers.get("X-Save-Hash") ?? "",
      body: new Uint8Array(await new Response(init.body).arrayBuffer()),
    };
    account.saves = [row, ...plain, ...account.saves.filter(({ kept }) => kept)].sort(
      (a, b) => b.generation - a.generation,
    );
    return Response.json({ generation: account.generation, savedAt: this.now });
  }

  /** 2つ目のログイン先として、GitHub を足す。 */
  async addProvider(name: string): Promise<void> {
    this.accounts.get(name)?.providers.push("github");
  }
}

const outline = ({ body: _, ...summary }: Row): Summary => summary;

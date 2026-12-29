/** テスト用の部品。1つの端末の、保存先、通信、開いているページ。 */
import { vi } from "vite-plus/test";
import { City } from "./city";
import { type Api, createApi } from "./cloud-api";
import { packSave, outlineOf } from "./cloud-save";
import { CloudSync } from "./cloud-sync";
import { TestServer } from "./cloud-testing-server";

export const KEY = "easy-cities-3d-v2";
export const PREVIOUS = "easy-cities-3d-v2-previous";
export const NOTE = "easy-cities-3d-account";
export const MINUTE = 60_000;

/** 保存先の代わり。allow が false を返した書き込みは、空き容量がないときと同じく拒む。 */
export function stubStorage(items = new Map<string, string>()) {
  const storage = { items, allow: (_key: string) => true };
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    removeItem: (key: string) => items.delete(key),
    setItem: (key: string, value: string) => {
      if (!storage.allow(key)) throw new Error("QuotaExceededError");
      items.set(key, value);
    },
  });
  return storage;
}

type Call = {
  method: string;
  path: string;
  headers: Headers;
  signal: AbortSignal | null;
  keepalive: boolean;
};
type Reply = (call: Call, answer: () => Promise<Response>) => Promise<Response>;
/** 応答しない通信。中止されるまで待つ。 */
export const hang: Reply = ({ signal }) =>
  new Promise((_, reject) => {
    signal?.addEventListener("abort", () => reject(new Error("中止しました")));
  });
/** つながらない。 */
export const down: Reply = () => Promise.reject(new TypeError("Failed to fetch"));
/** 届いて反映されたが、応答が失われた。 */
export const lost: Reply = async (_, answer) => {
  await answer();
  throw new TypeError("Failed to fetch");
};
/** 決まった操作だけを差し替える。 */
export const only =
  (method: string, reply: Reply): Reply =>
  (call, answer) =>
    call.method === method ? reply(call, answer) : answer();
export const refuse =
  (status: number, error: string, headers: Record<string, string> = {}): Reply =>
  async () =>
    Response.json({ error }, { status, headers });

export type Line = {
  calls: Call[];
  /** 返事を待っている数。 */
  waiting: number;
  /** 途中の通信を差し替える。 */
  reply: Reply | null;
  fetch: typeof fetch;
  login: (name: string) => Promise<void>;
  visit: (name: string) => Promise<string>;
  /** 前に調べた後の、通信の method と path。 */
  take: () => string[];
};

export class World {
  readonly server = new TestServer();
  private devices = 0;

  get now(): number {
    return this.server.now * 1000;
  }
  wait(ms: number): void {
    this.server.now += ms / 1000;
  }

  /** 通信だけの端末。街を持たず、別の端末の代わりにも使う。 */
  device(): Line {
    const id = ++this.devices;
    const calls: Call[] = [];
    const line: Line = {
      calls,
      waiting: 0,
      reply: null,
      fetch: (input, init = {}) => {
        const path = input instanceof Request ? input.url : input.toString();
        const call: Call = {
          method: init.method ?? "GET",
          path,
          headers: new Headers(init.headers),
          signal: init.signal ?? null,
          keepalive: init.keepalive === true,
        };
        calls.push(call);
        const answer = () => this.server.handle(id, path, init);
        line.waiting++;
        return (line.reply ? line.reply(call, answer) : answer()).finally(() => line.waiting--);
      },
      login: (name) => this.server.login(id, name),
      visit: (name) => this.server.visit(id, name),
      take: () =>
        calls.splice(0).map(({ method, path }) => `${method} ${path.replace("/api", "")}`),
    };
    return line;
  }

  /** 別の端末で、その街をクラウドに保存する。edit は、送るものを壊すときに使う。 */
  async elsewhere(
    name: string,
    city: City,
    edit: (text: string) => string = (text) => text,
    hash?: string,
  ): Promise<void> {
    const line = this.device();
    await line.login(name);
    const api = createApi(line.fetch);
    const me = await api.me();
    if (!me.ok) throw new Error(me.reason);
    const packed = await packSave(edit(city.toFile(new Date(this.now))));
    const sent = await api.put(
      me.value.account,
      me.value.generation,
      { ...packed, ...(hash && { hash }), outline: outlineOf(city) },
      { keep: false, leaving: false },
    );
    if (!sent.ok) throw new Error(sent.reason);
  }

  async saves(name: string) {
    const line = this.device();
    await line.login(name);
    const api = createApi(line.fetch);
    const me = await api.me();
    if (!me.ok) throw new Error(me.reason);
    const saves = await api.saves(me.value.account);
    if (!saves.ok) throw new Error(saves.reason);
    return saves.value;
  }

  async deleteElsewhere(name: string): Promise<void> {
    const line = this.device();
    await line.login(name);
    const api = createApi(line.fetch);
    const me = await api.me();
    if (me.ok) await api.deleteSave(me.value.account, me.value.generation);
  }
}

/** 開いているページ。同じ保存先と通信で作り直すと、開き直したことになる。 */
export class Page {
  city: City;
  holds = true;
  available = true;
  visible = true;
  replaced = 0;
  readonly api: Api;
  readonly sync: CloudSync;

  constructor(world: World, line: Line, first?: City) {
    this.city = City.load() ?? first ?? new City(false, "small");
    this.api = createApi(line.fetch);
    City.mayWrite = () => this.holds;
    this.sync = new CloudSync({
      api: this.api,
      available: () => this.available,
      holds: () => this.holds,
      city: () => this.city,
      replace: (city) => {
        this.replaced++;
        this.city = city;
        this.sync.cityChanged();
      },
      now: () => world.now,
      visible: () => this.visible,
      changed: () => {},
    });
  }

  get money(): number {
    return this.city.engine.state.money;
  }
  /** 街を進めた代わりに、資金を変える。 */
  play(money: number): void {
    this.city.engine.state.money = money;
  }
  async start(): Promise<void> {
    await this.sync.start();
    await this.sync.settled();
  }
  async poll(): Promise<void> {
    this.sync.poll();
    await this.sync.settled();
  }
}

/** 資金で見分けられる、小さな街。 */
export function town(money: number, starter = false): City {
  const city = new City(starter, "small");
  city.engine.state.money = money;
  return city;
}
export const stored = (items: Map<string, string>, key = KEY) =>
  JSON.parse(items.get(key) ?? "null") as {
    cloud?: { generation: number; sending: unknown[]; keep: boolean; replaced: boolean };
    state: { money: number };
  } | null;

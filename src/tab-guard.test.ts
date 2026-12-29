import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { guardTab, type Away, type TabEnvironment } from "./tab-guard";

const KEY = "easy-cities-3d-v2";
const settle = () => vi.advanceTimersByTimeAsync(0);

/** 1つのブラウザ。ロックと放送を、開いたタブで共有する。どちらも遅れて届く。 */
function browser() {
  let held = false;
  let broken = false;
  let queue: (() => void)[] = [];
  /** Web Locks のうち、使う部分だけ。 */
  const request = async (
    _: string,
    options: LockOptions,
    callback: (lock: Lock | null) => unknown,
  ) => {
    await Promise.resolve();
    if (broken) throw new Error("ロックを使えません");
    if (held && options.ifAvailable) return callback(null);
    if (held)
      await new Promise<void>((resolve, reject) => {
        queue.push(resolve);
        options.signal?.addEventListener("abort", () => {
          queue = queue.filter((other) => other !== resolve);
          reject(new Error("中止しました"));
        });
      });
    held = true;
    try {
      return await callback({ mode: "exclusive", name: "" });
    } finally {
      held = false;
      queue.shift()?.();
    }
  };
  const query = async (): Promise<LockManagerSnapshot> => ({
    held: [],
    pending: queue.map(() => ({ name: "easy-cities-3d-tab" })),
  });
  const locks = { request: request as LockManager["request"], query };
  type Port = TabEnvironment["channel"] & { frozen: boolean; missed: string[] };
  const ports: Port[] = [];
  function open(handOver = () => true) {
    const log: (Away | "own")[] = [];
    const channel: Port = {
      onmessage: null,
      frozen: false,
      missed: [],
      postMessage(data) {
        for (const other of ports)
          if (other === channel) continue;
          else if (other.frozen) other.missed.push(data);
          else queueMicrotask(() => other.onmessage?.(new MessageEvent("message", { data })));
      },
    };
    ports.push(channel);
    const guard = guardTab(
      { handOver, onOwn: () => log.push("own"), onAway: (reason) => log.push(reason) },
      { locks, channel },
    );
    const thaw = () => {
      channel.frozen = false;
      for (const data of channel.missed.splice(0))
        channel.onmessage?.(new MessageEvent("message", { data }));
    };
    return { guard, log, channel, thaw, locks };
  }
  /** 順に開いたタブ。最初のタブが遊んでいる。 */
  async function tabs(...saves: (() => boolean)[]) {
    const opened = saves.map((save) => open(save));
    for (const { guard } of opened) {
      guard.start();
      await settle();
    }
    return opened;
  }
  return { open, tabs, fail: (value: boolean) => (broken = value) };
}
const yes = () => true;
const last = (log: string[]) => log[log.length - 1];
const holders = (tabs: { guard: { holds: () => boolean } }[]) =>
  tabs.map(({ guard }) => guard.holds());

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  City.mayWrite = () => true;
});

describe("保存できるタブ", () => {
  test("最初のタブだけが保存でき、後から開いたタブには知らせる", async () => {
    const { open, tabs } = browser();
    expect(open().guard.holds()).toBe(false);
    const both = await tabs(yes, yes);
    expect(both.map(({ log }) => log)).toEqual([["own"], ["busy"]]);
    expect(holders(both)).toEqual([true, false]);
  });

  test("切り替えを頼むと、相手が保存してから譲る。元のタブにも戻せる", async () => {
    const save = vi.fn(yes);
    const both = await browser().tabs(save, yes);
    const [a, b] = both;
    b.guard.take();
    await settle();
    expect(save).toHaveBeenCalledTimes(1);
    expect([a.log, b.log]).toEqual([
      ["own", "busy"],
      ["busy", "own"],
    ]);
    expect(holders(both)).toEqual([false, true]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(b.log).toHaveLength(2);
    a.guard.take();
    await settle();
    expect(holders(both)).toEqual([true, false]);
  });

  test("相手が街を保存できなければ切り替えない。保存できるようになれば、頼み直せる", async () => {
    let room = false;
    const both = await browser().tabs(() => room, yes);
    const [a, b] = both;
    b.guard.take();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([a.log, b.log]).toEqual([["own"], ["busy", "refused"]]);
    expect(holders(both)).toEqual([true, false]);
    room = true;
    b.guard.take();
    await settle();
    expect(holders(both)).toEqual([false, true]);
  });

  test("相手が止まっていても奪わない。動き出すと、保存してから譲る", async () => {
    const save = vi.fn(yes);
    const both = await browser().tabs(save, yes);
    const [a, b] = both;
    a.channel.frozen = true;
    b.guard.take();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(holders(both)).toEqual([true, false]);
    expect(b.log.slice(0, 2)).toEqual(["busy", "slow"]);
    a.thaw();
    await settle();
    expect(save).toHaveBeenCalledTimes(1);
    expect(holders(both)).toEqual([false, true]);
    expect(last(b.log)).toBe("own");
  });

  test("待っている間に相手が閉じると、切り替わる", async () => {
    const both = await browser().tabs(yes, yes);
    const [a, b] = both;
    a.channel.frozen = true;
    b.guard.take();
    await vi.advanceTimersByTimeAsync(4000);
    a.guard.leave();
    await settle();
    expect(holders(both)).toEqual([false, true]);
    expect(a.log).toEqual(["own"]);
  });

  test("3つのタブが続けて頼んでも、保存できるのは1つで、待ったままのタブを残さない", async () => {
    const all = await browser().tabs(yes, yes, yes);
    const [, b, c] = all;
    b.guard.take();
    c.guard.take();
    for (let i = 0; i < 5; i++) {
      await settle();
      expect(holders(all).filter(Boolean).length).toBeLessThanOrEqual(1);
    }
    await vi.advanceTimersByTimeAsync(20_000);
    expect(holders(all).filter(Boolean)).toHaveLength(1);
    for (const { guard, log } of all) expect(last(log)).toBe(guard.holds() ? "own" : "busy");
  });

  test("待つのをやめて閉じた後に、ロックを持ち続けない", async () => {
    const both = await browser().tabs(yes, yes);
    const [a, b] = both;
    b.guard.take();
    b.guard.leave();
    a.guard.leave();
    await settle();
    expect(holders(both)).toEqual([false, false]);
    // 「戻る」で開き直したとき。
    b.guard.start();
    await settle();
    expect(holders(both)).toEqual([false, true]);
  });

  test("閉じるとき、街を保存できなければ手放さず、待っていただけなら待つのをやめる", async () => {
    let room = false;
    const both = await browser().tabs(
      () => room,
      () => false,
    );
    const [a, b] = both;
    a.channel.frozen = true;
    b.guard.take();
    await settle();
    expect(a.guard.leave()).toBe(false);
    expect(holders(both)).toEqual([true, false]);
    expect(b.guard.leave()).toBe(true);
    room = true;
    expect(a.guard.leave()).toBe(true);
    await settle();
    // 隠れたままの b が、後からロックを取らない。
    expect(holders(both)).toEqual([false, false]);
    expect(b.log).toEqual(["busy"]);
  });

  test("ロックの要求に失敗したら知らせ、もう一度頼める", async () => {
    const { tabs, fail } = browser();
    fail(true);
    const [a] = await tabs(yes);
    expect(a.log).toEqual(["failed"]);
    a.guard.take();
    await settle();
    expect(a.log).toEqual(["failed", "failed"]);
    fail(false);
    a.guard.take();
    await settle();
    expect(last(a.log)).toBe("own");
  });

  test("用が済んだ後に遅れて届いた頼みでは、譲らない", async () => {
    const save = vi.fn(yes);
    const both = await browser().tabs(save, yes);
    const [a] = both;
    a.channel.onmessage?.(new MessageEvent("message", { data: "ask" }));
    await settle();
    expect(save).not.toHaveBeenCalled();
    expect(holders(both)).toEqual([true, false]);
    expect(a.log).toEqual(["own"]);
  });

  test("続きを開く処理が失敗したら、保存せずに知らせ、ほかのタブが使える", async () => {
    const { open } = browser();
    const other = open();
    const log: (Away | "own")[] = [];
    const broken = guardTab(
      {
        handOver: yes,
        onOwn: () => {
          throw new Error("描画できません");
        },
        onAway: (reason) => log.push(reason),
      },
      { locks: other.locks, channel: { postMessage: () => {}, onmessage: null } },
    );
    broken.start();
    await settle();
    expect(log).toEqual(["failed"]);
    expect(broken.holds()).toBe(false);
    other.guard.start();
    await settle();
    expect(other.guard.holds()).toBe(true);
  });

  test("機能のないブラウザでは、いつでも保存できる", () => {
    const onOwn = vi.fn();
    const old = guardTab({ handOver: yes, onOwn, onAway: () => {} }, null);
    old.start();
    expect(onOwn).toHaveBeenCalledTimes(1);
    // 絞れないブラウザでは、クラウドと同期しない。
    expect([old.holds(), old.exclusive]).toEqual([true, false]);
    expect(browser().open().guard.exclusive).toBe(true);
  });
});

describe("街の保存", () => {
  function storage() {
    const items = new Map<string, string>();
    const store = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
    };
    vi.stubGlobal("localStorage", store);
    return { items, store };
  }

  test("保存できないタブは、保存も、街の入れ替えも、退避もしない", () => {
    const { items } = storage();
    const city = new City(true, "small");
    expect(city.save()).toBe(true);
    const before = new Map(items);
    City.mayWrite = () => false;
    city.engine.state.money = 1;
    expect(city.save()).toBe(false);
    expect(City.swap(city, new City(false, "small"))).toEqual({ done: false });
    expect(City.setAside()).toBe(false);
    expect(items).toEqual(before);
  });

  test("別のタブが保存先を書き換えたことが分かる", () => {
    const { store } = storage();
    const city = new City(true, "small");
    city.save();
    expect(City.changedElsewhere).toBe(false);
    store.setItem(KEY, "{}");
    expect(City.changedElsewhere).toBe(true);
    City.load();
    expect(City.changedElsewhere).toBe(false);
    expect(City.setAside()).toBe(true);
  });

  test("保存先を確かめられなければ、読み直せるまで保存しない", () => {
    const { store, items } = storage();
    const city = new City(true, "small");
    city.save();
    const { getItem } = store;
    store.getItem = () => {
      throw new Error("読めません");
    };
    // 変わったとみなして読み直し、それにも失敗するので保存が止まる。
    expect(City.changedElsewhere).toBe(true);
    expect(City.load()).toBeNull();
    store.getItem = getItem;
    const before = items.get(KEY);
    city.engine.state.money = 1;
    expect(city.save()).toBe(false);
    expect(items.get(KEY)).toBe(before);
    expect(City.load()).not.toBeNull();
    expect(city.save()).toBe(true);
  });
});

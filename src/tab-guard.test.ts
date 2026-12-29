import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { guardTab, type Away, type TabEnvironment } from "./tab-guard";

const KEY = "easy-cities-3d-v2";
const settle = () => vi.advanceTimersByTimeAsync(0);

/** 1つのブラウザ。ロック、放送、保存領域を、開いたタブで共有する。 */
function browser() {
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
  type Held = { lose: (reason: Error) => void };
  let held: Held | null = null;
  const queue: (() => void)[] = [];
  const next = () => {
    held = null;
    queue.shift()?.();
  };
  /** Web Locks のうち、使う部分だけ。 */
  const request = (_: string, options: LockOptions, callback: (lock: Lock | null) => unknown) =>
    new Promise<unknown>((resolve, reject) => {
      const grant = () => {
        const mine: Held = { lose: reject };
        held = mine;
        void Promise.resolve(callback({ mode: "exclusive", name: "" })).then((value) => {
          resolve(value);
          if (held === mine) next();
        });
      };
      if (options.steal) {
        held?.lose(new Error("stolen"));
        return grant();
      }
      if (!held) return grant();
      if (options.ifAvailable) return resolve(callback(null));
      queue.push(grant);
      options.signal?.addEventListener("abort", () => {
        const at = queue.indexOf(grant);
        if (at >= 0) queue.splice(at, 1);
        reject(new Error("aborted"));
      });
    });
  const channels: (TabEnvironment["channel"] & { frozen: boolean })[] = [];
  let count = 0;
  function open(handOver = () => true) {
    const log: (Away | "own")[] = [];
    const channel: TabEnvironment["channel"] & { frozen: boolean } = {
      onmessage: null,
      frozen: false,
      postMessage(data) {
        for (const other of channels)
          if (other !== channel && !other.frozen)
            void Promise.resolve().then(() =>
              other.onmessage?.(new MessageEvent("message", { data })),
            );
      },
    };
    channels.push(channel);
    const guard = guardTab(
      { handOver, onOwn: () => log.push("own"), onAway: (reason) => log.push(reason) },
      // 型の上書き（overload）を持つ本物と、使い方が同じことだけを合わせる。
      {
        id: `tab-${++count}`,
        locks: { request: request as LockManager["request"] },
        channel,
        storage,
      },
    );
    return { guard, log, channel };
  }
  return { open, storage, items };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  City.mayWrite = () => true;
});

describe("保存できるタブ", () => {
  test("最初のタブだけが保存でき、後から開いたタブには知らせる", async () => {
    const { open } = browser();
    const [a, b] = [open(), open()];
    expect(a.guard.holds()).toBe(false);
    a.guard.start();
    b.guard.start();
    await settle();
    expect([a.log, b.log]).toEqual([["own"], ["busy"]]);
    expect([a.guard.holds(), b.guard.holds()]).toEqual([true, false]);
  });

  test("切り替えを頼むと、相手が保存してから譲る", async () => {
    const { open } = browser();
    const save = vi.fn(() => true);
    const [a, b] = [open(save), open()];
    a.guard.start();
    b.guard.start();
    b.guard.take();
    await settle();
    expect(save).toHaveBeenCalledTimes(1);
    expect([a.log, b.log]).toEqual([
      ["own", "taken"],
      ["busy", "own"],
    ]);
    expect([a.guard.holds(), b.guard.holds()]).toEqual([false, true]);
    // 待ち時間が過ぎても、もう一度奪わない。元のタブにも戻せる。
    await vi.advanceTimersByTimeAsync(10_000);
    expect(b.log).toHaveLength(2);
    a.guard.take();
    await settle();
    expect([a.guard.holds(), b.guard.holds()]).toEqual([true, false]);
  });

  test("相手が街を保存できなければ、奪わない", async () => {
    const { open } = browser();
    const [a, b] = [open(() => false), open()];
    a.guard.start();
    b.guard.start();
    b.guard.take();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([a.log, b.log]).toEqual([["own"], ["busy", "refused"]]);
    expect([a.guard.holds(), b.guard.holds()]).toEqual([true, false]);
  });

  test("相手が止まっていれば、待ってから奪う。相手は、知らせが届く前でも保存できない", async () => {
    const { open } = browser();
    const [a, b] = [open(), open()];
    a.guard.start();
    b.guard.start();
    a.channel.frozen = true;
    b.guard.take();
    await vi.advanceTimersByTimeAsync(2900);
    expect(b.guard.holds()).toBe(false);
    vi.advanceTimersByTime(200);
    expect(b.guard.holds()).toBe(true);
    expect(a.log).toEqual(["own"]);
    expect(a.guard.holds()).toBe(false);
    await settle();
    expect(a.log).toEqual(["own", "taken"]);
  });

  test("閉じたタブの後は、次のタブがすぐ使える", async () => {
    const { open } = browser();
    const [a, b] = [open(), open()];
    a.guard.start();
    a.guard.leave();
    await settle();
    b.guard.start();
    expect(b.log).toEqual(["own"]);
    expect(a.log).toEqual(["own"]);
    expect(a.guard.holds()).toBe(false);
  });

  test("目印を書く空きがなくても保存を止めない。機能のないブラウザでは、いつでも保存できる", () => {
    const { open, storage } = browser();
    storage.setItem = () => {
      throw new Error("quota");
    };
    const a = open();
    a.guard.start();
    expect(a.guard.holds()).toBe(true);
    const onOwn = vi.fn();
    const old = guardTab({ handOver: () => true, onOwn, onAway: () => {} }, null);
    old.start();
    expect(onOwn).toHaveBeenCalledTimes(1);
    expect(old.holds()).toBe(true);
  });
});

describe("街の保存", () => {
  test("保存できないタブは、保存も、街の入れ替えも、退避もしない", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { storage, items } = browser();
    vi.stubGlobal("localStorage", storage);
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
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { storage } = browser();
    vi.stubGlobal("localStorage", storage);
    const city = new City(true, "small");
    city.save();
    expect(City.changedElsewhere).toBe(false);
    storage.setItem(KEY, "{}");
    expect(City.changedElsewhere).toBe(true);
    City.load();
    expect(City.changedElsewhere).toBe(false);
    city.save();
  });
});

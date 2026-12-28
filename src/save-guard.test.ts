import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";

const KEY = "easy-cities-3d-v2";
const BACKUP = "easy-cities-3d-v2-unreadable";

/**
 * 保存先の代わり。full は空き容量がないときと同じく書き込みを、
 * locked は保存領域を使えないときと同じく読み取りを拒む。
 */
function stubStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  const storage = { items, full: false, locked: false };
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => {
      if (storage.locked) throw new Error("SecurityError");
      return items.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (storage.full) throw new Error("QuotaExceededError");
      items.set(key, value);
    },
  });
  return storage;
}

function savedCity(): string {
  const { items } = stubStorage();
  new City(true, "small").save();
  return items.get(KEY) ?? "";
}

describe("読めないセーブの保護", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    // 保護の状態はページごとに1つなので、前のテストの分を解く。
    stubStorage();
    City.setAside();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("壊れたデータと知らない形のデータを、保存で上書きしない", () => {
    const good = savedCity();
    const data = JSON.parse(good);
    const cases: [string, string][] = [
      ["途中で切れたJSON", good.slice(0, -20)],
      ["JSONではない文字", "都市"],
      ["null", "null"],
      ["空の文字列", ""],
      ["知らないサイズ", JSON.stringify({ ...data, size: "huge" })],
      ["地図がない", JSON.stringify({ ...data, state: undefined })],
      ["範囲外の税率", JSON.stringify({ ...data, tax: 99 })],
    ];
    for (const [name, raw] of cases) {
      const { items } = stubStorage({ [KEY]: raw });
      expect(City.load(), name).toBeNull();
      expect(City.unreadable, name).toBe(raw);
      expect(City.saveBlocked, name).toBe(true);
      const city = new City(true, "small");
      expect(city.save(), name).toBe(false);
      for (let i = 0; i < 3; i++) city.tick();
      expect(city.save(), name).toBe(false);
      expect([...items], name).toEqual([[KEY, raw]]);
    }
  });

  test("保存がないときと、読めたときは、これまでどおり保存する", () => {
    const good = savedCity();
    const { items } = stubStorage();
    expect(City.load()).toBeNull();
    expect(City.unreadable).toBeNull();
    expect(new City(true, "small").save()).toBe(true);

    items.set(KEY, "壊れた");
    expect(City.load()).toBeNull();
    expect(City.unreadable).toBe("壊れた");
    // 別のタブなどで読める都市に戻れば、保護を解く。
    items.set(KEY, good);
    const city = City.load();
    expect(city).not.toBeNull();
    expect(City.unreadable).toBeNull();
    expect(city?.save()).toBe(true);
    expect(items.has(BACKUP)).toBe(false);
  });

  test("元のデータを別の場所に残してから、保存を再開する", () => {
    const { items } = stubStorage({ [KEY]: "壊れた", [BACKUP]: "前回の分" });
    City.load();
    expect(City.hasBackup).toBe(true);
    expect(City.setAside()).toBe(true);
    expect(items.get(BACKUP)).toBe("壊れた");
    expect(City.unreadable).toBeNull();
    const city = new City(true, "small");
    expect(city.save()).toBe(true);
    expect(City.load()?.engine.state.map).toEqual(city.engine.state.map);
    expect(items.get(BACKUP)).toBe("壊れた");
  });

  test("残せなかったときは、保存を止めたままにする", () => {
    const storage = stubStorage({ [KEY]: "壊れた", [BACKUP]: "前回の分" });
    City.load();
    storage.full = true;
    expect(City.setAside()).toBe(false);
    storage.full = false;
    expect(City.unreadable).toBe("壊れた");
    expect(new City(true, "small").save()).toBe(false);
    expect([...storage.items]).toEqual([
      [KEY, "壊れた"],
      [BACKUP, "前回の分"],
    ]);
  });

  test("保存領域を読めなかったときは、あるかもしれない都市を上書きしない", () => {
    const good = savedCity();
    const storage = stubStorage({ [KEY]: good });
    storage.locked = true;
    expect(City.load()).toBeNull();
    expect([City.saveBlocked, City.unreadable]).toEqual([true, null]);
    // 退避先も確かめられないため、置き換わるおそれがあると知らせる。
    expect(City.hasBackup).toBe(true);
    expect(City.setAside()).toBe(false);
    storage.locked = false;
    expect(new City(true, "small").save()).toBe(false);
    expect(storage.items.get(KEY)).toBe(good);
    // 読み直せれば、元の都市を開いて保存を再開する。
    expect(City.load()?.save()).toBe(true);
    expect(City.saveBlocked).toBe(false);
  });

  test("読み直して保存がないと分かれば、保存を再開する", () => {
    const storage = stubStorage();
    storage.locked = true;
    expect(City.load()).toBeNull();
    expect(City.saveBlocked).toBe(true);
    storage.locked = false;
    expect(City.load()).toBeNull();
    expect(City.saveBlocked).toBe(false);
    expect(new City(true, "small").save()).toBe(true);
  });

  test("読めないデータを見つけた後は、読み直しに失敗しても保護を続ける", () => {
    const storage = stubStorage({ [KEY]: "壊れた" });
    City.load();
    storage.locked = true;
    expect(City.load()).toBeNull();
    storage.locked = false;
    expect(City.unreadable).toBe("壊れた");
    expect(new City(true, "small").save()).toBe(false);
    expect(storage.items.get(KEY)).toBe("壊れた");
  });

  test("元のデータが保存先から消えていても、手元の分を残してから再開する", () => {
    const { items } = stubStorage({ [KEY]: "壊れた" });
    City.load();
    items.clear();
    expect(City.load()).toBeNull();
    expect(City.unreadable).toBe("壊れた");
    expect(City.setAside()).toBe(true);
    expect([...items]).toEqual([[BACKUP, "壊れた"]]);
    expect(new City(true, "small").save()).toBe(true);
  });

  test("退避した後の保存だけに失敗しても、元のデータは退避先に残る", () => {
    const storage = stubStorage({ [KEY]: "壊れた" });
    City.load();
    expect(City.setAside()).toBe(true);
    storage.full = true;
    expect(new City(true, "small").save()).toBe(false);
    expect([...storage.items]).toEqual([
      [KEY, "壊れた"],
      [BACKUP, "壊れた"],
    ]);
  });

  test("選ぶ前に別のタブが保存し直していたら、その新しい内容を残す", () => {
    const { items } = stubStorage({ [KEY]: "壊れた" });
    City.load();
    items.set(KEY, "別のタブの内容");
    expect(City.setAside()).toBe(true);
    expect(items.get(BACKUP)).toBe("別のタブの内容");
  });
});

import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { TileType } from "./constants";
import { mulberry32 } from "./rng";
import { compareCities, fileName } from "./save-file";

const KEY = "easy-cities-3d-v2";
const PREVIOUS = "easy-cities-3d-v2-previous";
const NOW = new Date("2026-12-29T03:04:05.000Z");

/** 保存先の代わり。allow が false を返した書き込みは、空き容量がないときと同じく拒む。 */
function stubStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  const storage = { items, allow: (_key: string) => true, locked: false };
  const read = <R>(run: () => R) => {
    if (storage.locked) throw new Error("SecurityError");
    return run();
  };
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => read(() => items.get(key) ?? null),
    removeItem: (key: string) => read(() => items.delete(key)),
    setItem: (key: string, value: string) =>
      read(() => {
        if (!storage.allow(key)) throw new Error("QuotaExceededError");
        items.set(key, value);
      }),
  });
  return storage;
}

function grown(size: "small" | "medium" | "large", months: number, money: number): City {
  const city = new City(true, size);
  for (let i = 0; i < months; i++) city.tick();
  city.engine.state.money = money;
  return city;
}
type FileData = {
  version?: number;
  city?: {
    state: { version: unknown; month: unknown; map: number[] };
    rail: { version: number };
    inventory: { version: number };
  };
};
/** 保存する内容。都市が同じかを比べる。 */
const contents = (city: City) => JSON.parse(city.toFile(NOW)).city as Record<string, unknown>;
function opened(text: string): City {
  const result = City.fromFile(text);
  if ("fault" in result) throw new Error(`読めません ${result.fault}`);
  return result.city;
}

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

describe("セーブファイル", () => {
  test.each(["small", "medium", "large"] as const)(
    "%s の街を書き出して読み込むと、同じ街になり、続きも同じになる",
    (size) => {
      const city = grown(size, 5, 123_456);
      const text = city.toFile(NOW);
      const result = City.fromFile(text);
      if ("fault" in result) throw new Error("読めません");
      expect(result.savedAt).toEqual(NOW);
      expect(contents(result.city)).toEqual(contents(city));
      expect(contents(city).inventory).toMatchObject({ version: 2 });
      // 商品を輸送している途中でも、続きが変わらない。
      expect(city.engine.inventory?.transit.length).toBeGreaterThan(0);
      vi.spyOn(Math, "random").mockReturnValue(0.5);
      for (const each of [city, result.city]) for (let i = 0; i < 3; i++) each.tick();
      expect(contents(result.city)).toEqual(contents(city));
    },
    30_000,
  );

  test("駅、学校、警察の相乗効果がある街も、読み込んだ月から同じように育つ", () => {
    const city = new City(false, "small");
    const { state } = city.engine;
    state.settings.disastersEnabled = false;
    city.autoStreets = false;
    state.money = 1e9;
    const place = (kind: "station" | "school" | "police", x: number, z: number) => {
      state.buildMode = "infrastructure";
      state.selectedInfrastructure = kind;
      expect(city.engine.build(x, z)).toBe(true);
    };
    place("station", 10, 10);
    place("school", 14, 10);
    place("police", 18, 10);
    // 客の来ない店は育たないため、店の前に道路を通し、向かいに住宅を並べる。
    for (let z = 20; z < 50; z += 3) {
      state.map[z].fill(TileType.ROAD, 10, 50);
      state.map[z + 1].fill(TileType.RESIDENTIAL_L2, 10, 50);
    }
    city.engine.calculatePopulation();
    state.buildMode = "commercial";
    for (let z = 19; z < 49; z += 3) for (let x = 10; x < 50; x++) city.engine.build(x, z);
    const next = (from: City, seed: number) => {
      // 設備のない街では店が育つ確率が低いので、乱数を小さくして育つ店を増やす。
      const random = mulberry32(seed);
      vi.spyOn(Math, "random").mockImplementation(() => random() / 200);
      from.tick();
      return from.engine.state.map;
    };
    next(city, 1);
    for (let seed = 2; seed < 8; seed++) {
      const reopened = opened(city.toFile(NOW));
      expect(next(reopened, seed)).toEqual(next(city, seed));
    }
    expect(state.map.flat()).toContain(TileType.COMMERCIAL_L2);
  });

  test("書き出しと読み込みでは、保存先と今の街に触れない", () => {
    const storage = stubStorage({ [KEY]: "元の街" });
    const city = grown("small", 1, 1000);
    const before = contents(city);
    opened(city.toFile(NOW));
    City.fromFile("壊れたファイル");
    expect([...storage.items]).toEqual([[KEY, "元の街"]]);
    expect(contents(city)).toEqual(before);
    expect(City.saveBlocked).toBe(false);
  });

  test("ブラウザの保存データをそのまま書き出したファイルも読める", () => {
    const storage = stubStorage();
    const city = grown("small", 2, 5000);
    city.save();
    const result = City.fromFile(storage.items.get(KEY) ?? "");
    if ("fault" in result) throw new Error("読めません");
    expect(result.savedAt).toBeNull();
    expect(contents(result.city)).toEqual(contents(city));
  });

  test("壊れたファイル、別のファイル、新しい版のファイルを、理由を分けて断る", () => {
    const text = grown("small", 1, 1000).toFile(NOW);
    const edit = (change: (file: FileData) => void) => {
      const file: FileData = JSON.parse(text);
      change(file);
      return JSON.stringify(file);
    };
    const cases: [string, string, "broken" | "newer"][] = [
      ["空", "", "broken"],
      ["途中まで", text.slice(0, -100), "broken"],
      ["null", "null", "broken"],
      ["配列", "[]", "broken"],
      ["文字列", '"街"', "broken"],
      ["別のJSON", '{"name":"easy-cities"}', "broken"],
      ["版がない", edit((f) => delete f.version), "broken"],
      ["中身がない", edit((f) => delete f.city), "broken"],
      ["地図が欠けている", edit((f) => f.city?.state.map.pop()), "broken"],
      ["知らない建物", edit((f) => f.city?.state.map.fill(999, 0, 1)), "broken"],
      ["小数の建物", edit((f) => f.city?.state.map.fill(1.5, 0, 1)), "broken"],
      ...[1.5, -1, 1e300, null, "5", undefined].map((month): [string, string, "broken"] => [
        `年月が ${month}`,
        edit(({ city }) => city && (city.state.month = month)),
        "broken",
      ]),
      ...["3", null, 1.5, 0, -1, 99.5, undefined].map((version): [string, string, "broken"] => [
        `街の版が ${version}`,
        edit(({ city }) => city && (city.state.version = version)),
        "broken",
      ]),
      ["ファイルの版が新しい", edit((f) => (f.version = 2)), "newer"],
      ["街の版が新しい", edit(({ city }) => city && (city.state.version = 99)), "newer"],
      ["鉄道の版が新しい", edit(({ city }) => city && city.rail.version++), "newer"],
      ["在庫の版が新しい", edit(({ city }) => city && city.inventory.version++), "newer"],
    ];
    for (const [name, file, fault] of cases)
      expect([name, City.fromFile(file)]).toEqual([name, { fault }]);
  });

  test("日時を読めなくても、街は読める", () => {
    for (const savedAt of [undefined, "いつか", 5]) {
      const file = { ...JSON.parse(grown("small", 0, 1000).toFile(NOW)), savedAt };
      expect(City.fromFile(JSON.stringify(file))).toMatchObject({ savedAt: null });
    }
  });

  test("在庫を読めずに止めた街も、元のデータごと持ち運べる", () => {
    const file = JSON.parse(grown("small", 0, 1000).toFile(NOW));
    file.city.inventory = { version: 1, 壊れた: true };
    const moved = opened(opened(JSON.stringify(file)).toFile(NOW));
    expect(moved.inventoryLocked).toBe(true);
    expect(contents(moved).inventory).toEqual(file.city.inventory);
  });
});

describe("街の入れ替え", () => {
  test("今の街を残して新しい街を保存し、もう一度替えると元に戻る", () => {
    stubStorage();
    const [first, second] = [grown("small", 1, 1111), grown("medium", 2, 2222)];
    first.save();
    expect([City.hasPrevious, City.previous()]).toEqual([false, null]);
    expect(City.swap(first, second)).toEqual({ done: true });
    const [stored, kept] = [City.load(), City.previous()];
    if (!stored || !kept) throw new Error("街がありません");
    expect(contents(stored)).toEqual(contents(second));
    expect(contents(kept)).toEqual(contents(first));

    expect(City.swap(stored, kept)).toEqual({ done: true });
    expect(City.load()?.engine.state.money).toBe(1111);
    expect(City.previous()?.engine.state.money).toBe(2222);
  });

  test("残すのは保存した時点ではなく、画面の街", () => {
    stubStorage();
    const city = grown("small", 0, 1000);
    city.save();
    city.engine.state.money = 777;
    City.swap(city, grown("small", 0, 2000));
    expect(City.previous()?.engine.state.money).toBe(777);
  });

  test.each([
    ["今の街を残せない", PREVIOUS],
    ["新しい街を保存できない", KEY],
  ])("%sときは、保存先を元のままにする", (_, refused) => {
    for (const older of [undefined, "以前に残した街"]) {
      const storage = stubStorage(older === undefined ? {} : { [PREVIOUS]: older });
      const city = grown("small", 0, 1000);
      city.save();
      const before = new Map(storage.items);
      storage.allow = (key) => key !== refused;
      expect(City.swap(city, grown("small", 0, 2000))).toEqual({ done: false });
      expect(storage.items).toEqual(before);
    }
  });

  test("元に戻すこともできなければ、消えた街を書き出せるように返す", () => {
    for (const older of [undefined, "以前に残した街"]) {
      const storage = stubStorage(older === undefined ? {} : { [PREVIOUS]: older });
      let writes = 0;
      storage.allow = () => ++writes === 1;
      const result = City.swap(grown("small", 0, 1000), grown("small", 0, 2000));
      expect(result).toEqual(older === undefined ? { done: false } : { done: false, lost: older });
    }
  });

  test("保存領域を使えないときは、残せなかったことを返す", () => {
    const storage = stubStorage();
    storage.locked = true;
    expect(City.hasPrevious).toBe(false);
    expect(City.previous()).toBeNull();
    expect(City.swap(grown("small", 0, 1), grown("small", 0, 2))).toEqual({ done: false });
  });

  test("読めないデータを守っている間は、そのデータを上書きしない", () => {
    const storage = stubStorage({ [KEY]: "壊れた街" });
    expect(City.load()).toBeNull();
    expect(City.swap(grown("small", 0, 1000), grown("small", 0, 2000))).toEqual({ done: true });
    expect(storage.items.get(KEY)).toBe("壊れた街");
    expect(City.unreadable).toBe("壊れた街");
    expect(City.previous()?.engine.state.money).toBe(1000);
  });

  test("残した街を読めなくても、データは消さない", () => {
    const storage = stubStorage({ [PREVIOUS]: "壊れた街" });
    expect(City.hasPrevious).toBe(true);
    expect(City.previous()).toBeNull();
    expect(storage.items.get(PREVIOUS)).toBe("壊れた街");
  });
});

test("ファイルの名前は、ゲーム内の年月の順に並ぶ", () => {
  expect([0, 1, 2, 13, 24].map(fileName)).toEqual([
    "easy-cities-3d-2026-01.json",
    "easy-cities-3d-2026-01.json",
    "easy-cities-3d-2026-02.json",
    "easy-cities-3d-2027-01.json",
    "easy-cities-3d-2027-12.json",
  ]);
});

test("今の街と替える先の街の、人口、資金、年月、地図を並べる", () => {
  const [now, next] = [grown("small", 0, 1000), grown("large", 0, -2500)];
  now.engine.state.population = 1500;
  next.engine.state.population = 23_456;
  next.engine.state.month = 15;
  expect(compareCities(now, next)).toEqual([
    ["人口", "1,500人", "23,456人"],
    ["資金", "¥1,000", "¥-2,500"],
    ["年月", "2026年 1月", "2027年 3月"],
    ["地図", "小 64 × 64", "大 256 × 256"],
  ]);
});

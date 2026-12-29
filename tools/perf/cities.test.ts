import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { City } from "../../src/city";
import { planCommute } from "../../src/commute";
import { TileType as T } from "../../src/constants";
import { mulberry32 } from "../../src/rng";
import {
  createFixture,
  crowdedLine,
  FIXTURES,
  MONTH_SEED,
  openCity,
  outcome,
  roadStrip,
  saveCity,
  settle,
  violations,
  withRandom,
  withStorage,
} from "./cities";
import { digest, play, saveMonthEve, saveMonthMatches, summarize } from "./measure";

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("比較用の都市", () => {
  // 256マスは重く、ほかの負荷があると標準の5秒を超える。
  test.each(FIXTURES)("$id は建設規則に合い、保存しても変わらない", { timeout: 30_000 }, (spec) => {
    const { saved } = createFixture(spec);
    expect(createFixture(spec).saved).toBe(saved);
    const city = openCity(saved);
    expect(violations(city)).toEqual([]);
    expect(saveCity(city)).toBe(saved);
    if (spec.kind === "initial") return;
    const { map, gridSize } = city.engine.state;
    const { from, to } = roadStrip(gridSize);
    expect(map[from.z].slice(from.x, to.x + 1).every((tile) => tile === T.EMPTY)).toBe(true);
    expect(city.engine.rail.lines).toHaveLength(gridSize / 8);
    const crowded = crowdedLine(city.engine.rail, (rail) => city.commute(rail));
    expect(crowded?.denied).toBeGreaterThan(0);
  });

  test("規則に反する配置を見つける", () => {
    const city = openCity(createFixture(FIXTURES[3]).saved);
    const { map } = city.engine.state;
    const [{ stops }] = city.engine.rail.lines;
    map[stops[0].z][stops[0].x] = T.EMPTY;
    const found = violations(city).join();
    expect(found).toContain("欠けた施設");
    expect(found).toContain("線形の不備");
  });

  test("復元時に鉄道が修復される都市は、使わずに失敗させる", () => {
    const { saved } = createFixture(FIXTURES[3]);
    expect(settle(saved)).toBe(saved);
    const data = JSON.parse(saved);
    data.rail.lines[0].service = 9;
    expect(() => settle(JSON.stringify(data))).toThrow("復元時に鉄道が修復された");
  });

  // 256マスは時間が掛かるため、計測の中で確かめる。
  test.each(FIXTURES.filter(({ size }) => size !== "large"))(
    "$id の保存月は、開き直しても連続実行と同じ都市になる",
    (spec) => {
      const { saved } = createFixture(spec);
      expect(saveMonthMatches(saved)).toBe(true);
      // 乱数列を先頭から使い直すと、別の都市になる。
      const eve = saveMonthEve(saved);
      const restart = { ...eve, resume: () => mulberry32(MONTH_SEED) };
      expect(saveMonthMatches(saved, restart)).toBe(false);
    },
  );

  test("同じ乱数列なら12か月後も同じになり、乱数列が違えば変わる", () => {
    const { saved } = createFixture(FIXTURES[0]);
    const end = outcome(play(saved, (city) => city.tick()));
    expect(outcome(play(saved, (city) => city.tick()))).toBe(end);
    const other = openCity(saved);
    withRandom(mulberry32(12), () => {
      for (let i = 0; i < 12; i++) other.tick();
    });
    expect(outcome(other)).not.toBe(end);
  });
});

/** 店の売れ行きを、税収と店の成長に渡さない。何度呼んでもよい。 */
const ignoreSales = (city: City) => {
  Object.defineProperty(city.engine, "salesFactors", {
    configurable: true,
    get: () => undefined,
    set: () => {},
  });
  return city;
};
const hash = async (city: City) => (await digest(outcome(city))).slice(0, 16);

describe("売れ行きを反映しない都市との比較", () => {
  /** 売れ行きを反映する前（4073739）の、12か月後の照合値。先頭16桁。 */
  const BEFORE: Record<string, string> = {
    "initial-64": "6285b76e110f1e51",
    "initial-128": "526d5d6fab660098",
    "initial-256": "4b38b983e8b49e0c",
    "dense-64": "2bfbb29dbf6e3a2d",
    "dense-128": "ee891e64b765bb75",
    "dense-256": "6ca024c606f1729e",
  };

  test.each(FIXTURES)(
    "$id は、店の売れ行きを渡さなければ12か月後も導入前と一致する",
    { timeout: 30_000 },
    async (spec) => {
      const { saved } = createFixture(spec);
      const city = play(saved, (each) => ignoreSales(each).tick());
      expect(await hash(city)).toBe(BEFORE[spec.id]);
      expect(city.lostSalesTax).toBe(0);
    },
  );
});

describe("配送のない都市との比較", () => {
  /** 自動配送を入れる前（c7fe1a7）の、開始時と12か月後の照合値。先頭16桁。 */
  const BEFORE: Record<string, [start: string, end: string]> = {
    "initial-64": ["8fea476b3f8e5b81", "6285b76e110f1e51"],
    "initial-128": ["b4982da4bd7cdab1", "526d5d6fab660098"],
    "initial-256": ["4f9d6f0f1d272138", "4b38b983e8b49e0c"],
    "dense-64": ["258741d572dc0660", "f6205c4fffe699a4"],
    "dense-128": ["9b82171bb3f69f78", "762b1b06833f9bd6"],
    "dense-256": ["fd75280789aafa82", "d2f92c77fc81021e"],
  };
  /** 在庫と配送は動かしたまま、トラックの負荷を通勤に、店の売れ行きを税収と成長に渡さない。 */
  const ignoreTrucks = (city: City) => {
    ignoreSales(city);
    const { engine } = city;
    city.commute = (rail = engine.rail) =>
      planCommute({ map: engine.state.map, allowed: engine.canDevelop, rail });
    return city;
  };

  test.each(FIXTURES)(
    "$id は、トラックの負荷と店の売れ行きを渡さなければ12か月後も導入前と一致する",
    { timeout: 30_000 },
    async (spec) => {
      const { saved } = createFixture(spec);
      const [start, end] = BEFORE[spec.id];
      expect(await hash(openCity(saved))).toBe(start);
      const city = play(saved, (each) => ignoreTrucks(each).tick());
      expect(await hash(city)).toBe(end);
      // 配送そのものは動いている。
      expect(city.engine.inventory?.transit.length).toBeGreaterThan(0);
    },
  );
});

test.each(["dense-64", "dense-128"])(
  "%s は、地図と用途を固定すると、12か月のうちに混雑の判定が止まる",
  { timeout: 30_000 },
  (id) => {
    const spec = FIXTURES.find((fixture) => fixture.id === id);
    if (!spec) throw new Error("都市がありません");
    const city = openCity(createFixture(spec).saved);
    const { engine } = city;
    engine.grow = () => {};
    city.autoStreets = false;
    const map = engine.state.map.join();
    /** 月次処理の中で決まった判定。 */
    const levels: string[] = [];
    const commute = city.commute.bind(city);
    city.commute = (rail) => {
      const result = commute(rail);
      levels.push(result.levels.join(""));
      return result;
    };
    withRandom(mulberry32(MONTH_SEED), () => {
      for (let i = 0; i < 12; i++) city.tick();
    });
    expect(engine.state.map.join()).toBe(map);
    // トラックの負荷で判定が変わる月のあと、7か月目からは同じままになる。
    // 13か月目より後は、需要の余りを配る店が月ごとにずれるため、容量の境目の数マスが入れ替わることがある。
    expect(new Set(levels.slice(0, 7)).size).toBeGreaterThan(1);
    expect(new Set(levels.slice(6)).size).toBe(1);
  },
);

test("失敗しても、乱数と保存先を元に戻す", () => {
  const random = Math.random;
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const fail = () => {
    throw new Error("失敗");
  };
  expect(() => withRandom(mulberry32(1), fail)).toThrow("失敗");
  expect(() => withStorage(null, fail)).toThrow("失敗");
  expect(Math.random).toBe(random);
  expect(Object.getOwnPropertyDescriptor(globalThis, "localStorage")).toEqual(storage);
});

test("中央値、p95、最大を順位で求める", () => {
  const twenty = Array.from({ length: 20 }, (_, i) => 20 - i);
  expect(summarize("", twenty)).toMatchObject({ count: 20, median: 10.5, p95: 19, max: 20 });
  expect(summarize("", [3, 1, 2])).toMatchObject({ median: 2, p95: 3, max: 3 });
  expect(() => summarize("", [])).toThrow();
});

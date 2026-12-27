import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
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
import { play, saveMonthEve, saveMonthMatches, summarize } from "./measure";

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

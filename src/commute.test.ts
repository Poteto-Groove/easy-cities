import { describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { commuteRate, CommuteState as S, planCommute, type Commute } from "./commute";
import { JOB_CAPACITY, POPULATION_TABLE, TileType as T } from "./constants";
import { mulberry32 } from "./rng";

const N = 64;
const id = (x: number, z: number) => z * N + x;
const blank = () => Array.from({ length: N }, () => Array<number>(N).fill(T.EMPTY));
/** z=10 に東西の道路を引き、x=2 に住宅、x=2+distance に職場を置く。 */
function line(distance: number, road = T.ROAD, job = T.OFFICE_L4) {
  const map = blank();
  map[10].fill(road, 2, 3 + distance);
  map[9][2] = T.RESIDENTIAL_L1;
  map[9][2 + distance] = job;
  return map;
}
const homeState = (map: number[][], allowed?: (x: number, z: number) => boolean) =>
  planCommute({ map, allowed }).states[id(2, 9)];

function checkTotals(map: number[][], result: Commute) {
  const seats = new Map<number, number>();
  const people = new Map<number, number>();
  for (const { home, job, workers, time } of result.flows) {
    expect(Number.isInteger(workers)).toBe(true);
    expect(workers).toBeGreaterThan(0);
    expect(time).toBeLessThanOrEqual(40);
    seats.set(job, (seats.get(job) ?? 0) + workers);
    people.set(home, (people.get(home) ?? 0) + workers);
  }
  const sum = (table: Record<number, number>) => map.flat().reduce((a, t) => a + (table[t] ?? 0), 0);
  expect(result.workers).toBe(sum(POPULATION_TABLE) / 2);
  expect(result.commuters).toBeLessThanOrEqual(result.workers);
  expect(result.commuters).toBeLessThanOrEqual(sum(JOB_CAPACITY) * 1.25);
  expect(result.commuters).toBe([...seats.values()].reduce((a, b) => a + b, 0));
}

describe("通勤圏", () => {
  test("幹線は1マス1、細街路は1マス2で測り、20と40で区分が変わる", () => {
    expect(homeState(line(20))).toBe(S.NEAR);
    expect(homeState(line(21))).toBe(S.FAR);
    expect(homeState(line(40))).toBe(S.FAR);
    expect(homeState(line(41))).toBe(S.NO_JOBS);
    expect(homeState(line(10, T.LOCAL_ROAD))).toBe(S.NEAR);
    expect(homeState(line(11, T.LOCAL_ROAD))).toBe(S.FAR);
    expect(homeState(line(21, T.LOCAL_ROAD))).toBe(S.NO_JOBS);
    const { factors, flows } = planCommute({ map: line(21) });
    expect(factors[id(2, 9)]).toBeCloseTo(0.6);
    expect(flows).toEqual([{ home: id(2, 10), job: id(23, 10), workers: 5, riders: 0, time: 21 }]);
  });

  test("近い職場が満員なら次の職場へ回り、すべて埋まると満員になる", () => {
    const map = line(30, T.ROAD, T.OFFICE_L1); // 求人20、余裕込み25
    map[9][2] = T.RESIDENTIAL_L2; // 働き手25
    map[9][8] = T.COMMERCIAL_L1; // 求人5、余裕込み6
    const spread = planCommute({ map });
    expect(spread.flows.map(({ workers, time }) => [workers, time])).toEqual([
      [6, 6],
      [19, 30],
    ]);
    expect(spread.commuters).toBe(25);
    expect(spread.states[id(2, 9)]).toBe(S.FAR);

    map[9][2] = T.RESIDENTIAL_L3; // 働き手100
    const full = planCommute({ map });
    checkTotals(map, full);
    expect(full.commuters).toBe(31);
    expect(full.states[id(2, 9)]).toBe(S.FULL);
    expect(full.factors[id(2, 9)]).toBeCloseTo(0.2);
  });

  test("小さな職場が続いても、通える空きがなくなるまで割り当てる", () => {
    const map = blank();
    map[10].fill(T.ROAD, 4, 24);
    map[11][5] = map[12][5] = T.RESIDENTIAL_L3;
    map[9].fill(T.COMMERCIAL_L1, 6, 22);
    map[9][22] = T.OFFICE_L2;
    const result = planCommute({ map });
    checkTotals(map, result);
    expect(result.workers).toBe(200);
    expect(result.commuters).toBe(200);
    expect(result.states[id(5, 11)]).toBe(S.FULL);
  });

  test("職場が何十か所続いても、空きが残る職場まで順に回る", () => {
    const map = blank();
    map[10].fill(T.ROAD, 0, 41);
    map[11][0] = T.RESIDENTIAL_L4; // 働き手250
    map[9].fill(T.COMMERCIAL_L1, 1, 40); // 39か所、余裕込み243
    map[9][40] = T.OFFICE_L1; // 残り7人を受け入れても空く
    const result = planCommute({ map });
    checkTotals(map, result);
    expect(result.commuters).toBe(250);
    expect(result.flows).toHaveLength(40);
    expect(result.flows.map(({ time }) => time)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    expect(result.states[id(0, 11)]).toBe(S.FAR);
  });

  test("空きを複数の住宅で分けても人数は整数で、全員が通えれば100%になる", () => {
    const map = blank();
    map[10].fill(T.ROAD, 4, 24);
    for (const x of [4, 5, 6, 7, 8, 9]) map[11][x] = T.RESIDENTIAL_L2; // 働き手150
    for (const x of [10, 11, 13, 14, 16]) map[9][x] = T.COMMERCIAL_L1;
    map[9][12] = map[9][15] = T.INDUSTRIAL_L1;
    map[9][20] = T.OFFICE_L3;
    const all = planCommute({ map });
    checkTotals(map, all);
    expect(all.commuters).toBe(150);
    expect(commuteRate(all)).toBe(100);

    map[9][20] = T.EMPTY; // 求人は余裕込みで68人分
    const some = planCommute({ map });
    checkTotals(map, some);
    expect(some.commuters).toBe(68);
    expect(commuteRate(some)).toBe(45);
    // 1人でも通えなければ100%にしない。
    expect(commuteRate({ workers: 100000, commuters: 99999 })).toBe(99);
    expect(commuteRate({ workers: 0, commuters: 0 })).toBeNull();
  });

  test("つながっていない地域に職場を足しても、既存の地域の判定は変わらない", () => {
    const map = blank();
    for (let z = 8; z <= 16; z++) map[z][5] = map[z][15] = T.ROAD;
    for (let z = 8; z <= 10; z++) map[z][16] = T.RESIDENTIAL_L2;
    for (let z = 8; z <= 11; z++) map[z][14] = T.INDUSTRIAL_L1;
    const homes = [8, 9, 10].map((z) => id(16, z));
    const judge = () => {
      const { states, factors } = planCommute({ map });
      return homes.map((home) => [states[home], factors[home]]);
    };
    const before = judge();
    for (let z = 8; z <= 11; z++) map[z][4] = T.COMMERCIAL_L1;
    expect(judge()).toEqual(before);
    for (let z = 8; z <= 11; z++) map[z][4] = T.EMPTY;
    expect(judge()).toEqual(before);
  });

  test("独立した2つの地域は、片方だけの都市と同じ結果になる", () => {
    const tiles = [T.EMPTY, T.ROAD, T.ROAD, T.LOCAL_ROAD, T.RESIDENTIAL_L1, T.RESIDENTIAL_L2];
    const works = [T.COMMERCIAL_L1, T.INDUSTRIAL_L1, T.OFFICE_L1];
    const pick = [...tiles, ...works];
    for (let seed = 1; seed <= 30; seed++) {
      const random = mulberry32(seed);
      const west = blank();
      const east = blank();
      const both = blank();
      // 間を10マス空け、どちらの道路にも歩いて届かないようにする。
      for (let z = 0; z < both.length; z++)
        for (let x = 0; x < 50; x++) {
          if (x >= 20 && x < 30) continue;
          both[z][x] = (x < 20 ? west : east)[z][x] = pick[Math.floor(random() * pick.length)];
        }
      const all = planCommute({ map: both });
      const parts = [planCommute({ map: west }), planCommute({ map: east })];
      expect(all.commuters).toBe(parts[0].commuters + parts[1].commuters);
      for (let z = 0; z < both.length; z++)
        for (let x = 0; x < 50; x++) {
          if (x >= 20 && x < 30) continue;
          const part = parts[x < 20 ? 0 : 1];
          expect(all.states[id(x, z)]).toBe(part.states[id(x, z)]);
          expect(all.factors[id(x, z)]).toBe(part.factors[id(x, z)]);
        }
    }
    // 60枚の地図を1マスずつ比べるため、ほかのテストと並ぶと5秒を超えることがある。
  }, 30_000);

  test("道路を切ると通えず、斜めの接触ではつながらず、つなぎ直すと戻る", () => {
    const map = line(10);
    map[10][7] = T.EMPTY;
    expect(homeState(map)).toBe(S.NO_JOBS);
    map[11][6] = map[11][8] = T.ROAD;
    expect(homeState(map)).toBe(S.NO_JOBS);
    map[10][7] = T.LOCAL_ROAD;
    expect(homeState(map)).toBe(S.NEAR);
  });

  test("道路まで2マス歩けるが、3マス先と川の向こうは道路なしになる", () => {
    const map = line(10);
    map[9][2] = T.EMPTY;
    map[8][2] = map[7][5] = T.RESIDENTIAL_L1;
    const walk = planCommute({ map });
    expect(walk.states[id(2, 8)]).toBe(S.NEAR);
    expect(walk.states[id(5, 7)]).toBe(S.NO_ROAD);
    expect(walk.counts[S.NO_ROAD]).toBe(1);
    const river = planCommute({ map, allowed: (_, z) => z !== 9 });
    expect(river.states[id(2, 8)]).toBe(S.NO_ROAD);
    expect(river.states[id(4, 9)]).toBe(S.NONE);
  });

  test("何もない都市は成長を妨げず、道路や職場がない住宅は通えない", () => {
    const empty = planCommute({ map: blank() });
    expect(empty.factors.every((f) => f === 1)).toBe(true);
    expect(empty.counts.every((c) => c === 0)).toBe(true);
    const map = blank();
    map[0][0] = map[N - 1][N - 1] = T.RESIDENTIAL_L1;
    map[0][1] = T.ROAD;
    const edge = planCommute({ map });
    expect(edge.states[id(0, 0)]).toBe(S.NO_JOBS);
    expect(edge.states[id(N - 1, N - 1)]).toBe(S.NO_ROAD);
    expect(edge.commuters).toBe(0);
  });

  test("ばらばらな地図でも人数と求人を二重に数えず、同じ結果になり、地図を変えない", () => {
    const tiles = [T.ROAD, T.ROAD, T.ROAD, T.LOCAL_ROAD, T.EMPTY, 1, 2, 3, 4, 11, 12, 13, 21, 31, 32];
    for (let seed = 1; seed <= 20; seed++) {
      const random = mulberry32(seed);
      const map = blank().map((row) => row.map(() => tiles[Math.floor(random() * tiles.length)]));
      const before = structuredClone(map);
      const result = planCommute({ map });
      checkTotals(map, result);
      expect(planCommute({ map })).toEqual(result);
      expect(map).toEqual(before);
    }
  });
});

describe("都市への反映", () => {
  test("倍率は住宅の新築と高層化だけに掛かり、手動の指定は妨げない", () => {
    const { engine } = new City(false, "small");
    const s = engine.state;
    s.map[10].fill(T.ROAD, 5, 15);
    s.map[9][6] = s.map[9][12] = T.RESIDENTIAL_L1;
    s.map[9][7] = T.COMMERCIAL_L1;
    const factors = Array<number>(64 * 64).fill(1);
    for (let z = 0; z < 64; z++) for (let x = 0; x < 10; x++) factors[z * 64 + x] = 0;
    engine.housingFactors = factors;
    engine.setGrowthRate(10000);
    s.residentialDemand = 50;
    engine.grow();
    expect(s.map[9][6]).toBe(T.RESIDENTIAL_L1);
    expect(s.map[9][12]).toBe(T.RESIDENTIAL_L2);
    expect(s.map[11][6]).toBe(T.EMPTY);
    expect(s.map[11][12]).toBeGreaterThanOrEqual(T.RESIDENTIAL_L1);
    expect(s.map[9][7]).toBe(T.COMMERCIAL_L2);
    s.buildMode = "residential";
    expect(engine.build(6, 11)).toBe(true);
  });

  test("同じ求人数でも、近い職場の方が住宅地が育つ", () => {
    const homes = (office: number) => {
      vi.spyOn(Math, "random").mockImplementation(mulberry32(3));
      const city = new City(false, "medium");
      const s = city.engine.state;
      s.settings.disastersEnabled = false;
      s.map[64].fill(T.ROAD, 40, 120);
      s.map[63].fill(T.RESIDENTIAL_L1, 60, 70);
      s.map[63].fill(T.OFFICE_L2, office, office + 5);
      s.map[60][65] = T.POWER_PLANT;
      s.map[60][66] = T.WATER_TREATMENT;
      city.autoStreets = false;
      city.engine.calculatePopulation();
      for (let i = 0; i < 36; i++) city.tick();
      const count = s.map.reduce(
        (sum, row) => sum + row.slice(50, 71).filter((t) => t > 0 && t < 5).length,
        0,
      );
      vi.restoreAllMocks();
      return count;
    };
    expect(homes(72)).toBeGreaterThan(homes(115) * 1.3);
  });

  test("育った都市でも人数が合い、確認だけでは都市が変わらない", () => {
    vi.spyOn(Math, "random").mockImplementation(mulberry32(1));
    const city = new City(true, "medium");
    const s = city.engine.state;
    for (let x = 60; x < 70; x++) s.map[73][x] = T.OFFICE_L2;
    for (let i = 0; i < 48; i++) city.tick();
    vi.restoreAllMocks();
    const before = structuredClone(s);
    const result = city.commute();
    expect(s).toEqual(before);
    checkTotals(s.map, result);
    expect(result.commuters).toBeGreaterThan(0);
  });
});

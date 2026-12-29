import { describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { CommuteState as S, planCommute, trafficKey, type Commute } from "./commute";
import { COMMUTE_MODEL, TileType as T } from "./constants";
import { mulberry32 } from "./rng";
import { Traffic } from "./traffic";

const N = 64;
const id = (x: number, z: number) => z * N + x;
const blank = () => Array.from({ length: N }, () => Array<number>(N).fill(T.EMPTY));
const red = ({ counts }: Commute) =>
  counts[S.NO_ROAD] + counts[S.NO_JOBS] + counts[S.FULL] + counts[S.JAMMED];
const riders = ({ flows }: Commute) => flows.reduce((sum, flow) => sum + flow.riders, 0);

/** z=10 の幹線の西端に住宅、東に職場を置く。people は250人単位の働き手。 */
function corridor(homes: number, road = T.ROAD) {
  const map = blank();
  map[10].fill(road, 2, 31);
  map[9].fill(T.RESIDENTIAL_L4, 2, 2 + homes);
  map[9].fill(T.OFFICE_L4, 26, 31); // 余裕込み3,750人
  return map;
}
/** 128マス四方の南北の幹線と、その途中の住宅3軒（働き手750人）。 */
function avenue() {
  const map = Array.from({ length: 128 }, () => Array<number>(128).fill(T.EMPTY));
  for (let z = 12; z <= 95; z++) map[z][15] = T.ROAD;
  for (let z = 45; z <= 47; z++) map[z][16] = T.RESIDENTIAL_L4;
  return map;
}
const station = (map: number[][], x: number, z: number) => {
  for (const row of [z, z + 1]) map[row].fill(T.STATION, x, x + 2);
};

describe("渋滞", () => {
  test("容量を超えると時間が2倍、容量の2倍を超えると3倍になる", () => {
    const at = (homes: number, road?: T) => {
      const { levels, jams } = planCommute({ map: corridor(homes, road) });
      return [levels[id(15, 10)], jams.trunk > 0, jams.local > 0];
    };
    expect(at(1)).toEqual([1, false, false]); // 250人
    expect(at(2)).toEqual([2, true, false]); // 500人
    expect(at(4)).toEqual([3, true, false]); // 1,000人
    expect(planCommute({ map: corridor(1) }).levels[id(15, 9)]).toBe(0);
  });

  test("細街路は幹線より少ない人数で混む", () => {
    const map = blank();
    map[10].fill(T.LOCAL_ROAD, 2, 9);
    map[9][2] = T.RESIDENTIAL_L3; // 100人は容量ちょうど
    map[9][8] = T.OFFICE_L4;
    expect(planCommute({ map }).jams).toEqual({ trunk: 0, local: 0 });
    map[11][2] = T.RESIDENTIAL_L1;
    expect(planCommute({ map }).jams.local).toBeGreaterThan(0);
  });

  test("渋滞だけが原因で通えない場所を、職場がない場所と分ける", () => {
    const result = planCommute({ map: corridor(4) });
    expect(result.states[id(2, 9)]).toBe(S.JAMMED);
    expect(result.factors[id(2, 9)]).toBeCloseTo(0.2);
    expect(planCommute({ map: corridor(1) }).states[id(2, 9)]).toBe(S.FAR);
  });

  test("トラックの分を除けば空く道路を、混雑を避けた後の交通量で数える", () => {
    const map = blank();
    map[10].fill(T.ROAD, 2, 33);
    map[9].fill(T.RESIDENTIAL_L4, 2, 5); // 750人
    map[9].fill(T.OFFICE_L4, 30, 33);
    map[14].fill(T.ROAD, 6, 30);
    for (const x of [6, 17, 29]) for (let z = 11; z < 14; z++) map[z][x] = T.ROAD;
    const plain = planCommute({ map });
    expect(plain.jams.trunk).toBeGreaterThan(0);
    expect(plain.truckJams).toBe(0);
    // (9,10) は、空いた道では750人が通るが、迂回を入れた平均では375人。(4,10) は迂回できない。
    const load = new Float64Array(N * N);
    load[id(9, 10)] = load[id(4, 10)] = 30;
    const loaded = planCommute({ map, load });
    expect([plain, loaded].map(({ levels }) => levels[id(9, 10)])).toEqual([1, 2]);
    expect(loaded.levels[id(4, 10)]).toBe(2);
    expect(loaded.jams.trunk).toBe(plain.jams.trunk + 1);
    expect(loaded.truckJams).toBe(1);
  });

  test("交通レイヤーの凡例に、混雑と、トラックがなければ空くマス数を示す", () => {
    const text = trafficKey({
      jams: { trunk: 1200, local: 34 },
      truckJams: 1056,
      riders: 1300,
      seats: 2000,
    });
    expect(text.split("\n")).toEqual([
      "交通　🟢 空いている　🟡 混雑　🔴 渋滞",
      "混雑した道路 1,234 マス（トラックがなければ空く 1,056 マス）",
      "バス 1,300 / 定員 2,000人",
    ]);
  });

  test("同じ地図なら何度計算しても同じ結果になる", () => {
    const map = corridor(4);
    const first = planCommute({ map });
    for (let i = 0; i < 5; i++) expect(planCommute({ map })).toEqual(first);
  });

  test("途中もつないだ平行な幹線で、車が分かれる", () => {
    // 1本の幹線の途中を、別の幹線へ迂回できるようにする。
    const map = blank();
    map[10].fill(T.ROAD, 2, 33);
    map[9].fill(T.RESIDENTIAL_L4, 2, 5); // 750人
    map[9].fill(T.OFFICE_L4, 30, 33);
    const before = planCommute({ map });
    map[14].fill(T.ROAD, 6, 30);
    for (const x of [6, 17, 29]) for (let z = 11; z < 14; z++) map[z][x] = T.ROAD;
    const after = planCommute({ map });
    expect(before.levels[id(9, 10)]).toBeGreaterThan(1);
    expect(after.levels[id(9, 10)]).toBe(1);
    expect(after.levels[id(9, 14)]).toBe(1);
    expect(after.jams.trunk).toBeLessThan(before.jams.trunk);
    expect(red(before)).toBeGreaterThan(0);
    expect(red(after)).toBeLessThan(red(before));
  });

  test("空いていても通えない距離の職場を足しても、混雑と通勤者は変わらない", () => {
    const map = avenue();
    map[12][16] = T.OFFICE_L4;
    const before = planCommute({ map });
    expect(before.jams.trunk).toBeGreaterThan(0);
    map[95][16] = T.OFFICE_L4; // 住宅から48マス以上
    const after = planCommute({ map });
    expect(after.commuters).toBe(before.commuters);
    expect(after.flows).toEqual(before.flows);
    expect(after.levels).toEqual(before.levels);
  });

  test("混んだ道路では車が遅くなり、歩く人は変わらない", () => {
    const engine = new City(false, "small").engine;
    engine.state.map = corridor(4);
    const travel = (level: number) => {
      const traffic = new Traffic();
      traffic.rebuild(engine, new Uint8Array(N * N).fill(level));
      const from = traffic.agents.map(({ x, z }) => [x, z]);
      traffic.update(0.05);
      return (["car", "person"] as const).map((kind) =>
        traffic.agents.reduce(
          (sum, a, i) => sum + (a.kind === kind ? Math.abs(a.x - from[i][0]) : 0),
          0,
        ),
      );
    };
    const [car, person] = travel(1);
    const [slowCar, samePerson] = travel(3);
    expect(car).toBeGreaterThan(0);
    expect(slowCar).toBeLessThan(car * 0.6);
    expect(samePerson).toBeCloseTo(person);
  });
});

describe("通勤のバス", () => {
  test("定員まで乗り、あふれた人は車になって道路を通る", () => {
    const map = corridor(2); // 500人
    station(map, 4, 11);
    const single = planCommute({ map });
    expect([single.riders, single.seats]).toEqual([0, 200]); // 職場側に駅がない
    expect(single.levels[id(15, 10)]).toBe(2);
    station(map, 27, 11);
    const both = planCommute({ map });
    expect([both.riders, both.seats]).toEqual([200, 400]);
    expect(riders(both)).toBe(200);
    expect(both.commuters).toBe(500);
    expect(both.levels[id(15, 10)]).toBe(1); // 車は300人
  });

  test("道路に接しない駅、遠い駅、途切れた道路ではバスを使わない", () => {
    const map = corridor(2);
    station(map, 4, 12); // 1マス離れている
    station(map, 27, 11);
    expect([planCommute({ map }).riders, planCommute({ map }).seats]).toEqual([0, 200]);
    const far = corridor(1);
    station(far, 12, 11); // 住宅から10マス
    station(far, 27, 11);
    expect(planCommute({ map: far }).riders).toBe(0);
    const cut = corridor(1);
    station(cut, 4, 11);
    station(cut, 27, 11);
    cut[10][15] = T.EMPTY;
    const result = planCommute({ map: cut });
    expect([result.riders, result.commuters]).toEqual([0, 0]);
  });

  test("住宅と職場の間に駅を足しても、バスの利用者は減らない", () => {
    const map = avenue();
    map[55][16] = T.OFFICE_L4;
    station(map, 13, 38);
    station(map, 13, 62);
    const before = planCommute({ map }).riders;
    expect(before).toBe(200);
    station(map, 13, 50); // 住宅と職場の両方から最寄りになる
    const result = planCommute({ map });
    expect(result.riders).toBeGreaterThanOrEqual(before);
    expect(result.riders).toBe(riders(result));
  });

  test("席が足りないときは、遠くへ通う人から乗る", () => {
    const map = avenue();
    map[45][16] = map[46][16] = T.RESIDENTIAL_L3; // 働き手は2軒で200人、残る1軒が250人
    map[52][16] = T.OFFICE_L2; // 近い職場。余裕込み100人
    map[64][16] = T.OFFICE_L4;
    station(map, 13, 45);
    station(map, 13, 56); // 住宅からは遠く、両方の職場に近い
    const { flows } = planCommute({ map });
    const near = flows.filter(({ job }) => job < 60 * 128);
    const far = flows.filter(({ job }) => job >= 60 * 128);
    expect(near.reduce((sum, flow) => sum + flow.workers, 0)).toBe(100);
    expect(near.reduce((sum, flow) => sum + flow.riders, 0)).toBe(0);
    expect(far.reduce((sum, flow) => sum + flow.riders, 0)).toBe(200);
  });

  test("駅が1つだけなら、住宅と職場の両方に近くてもバスは走らない", () => {
    const map = avenue();
    map[55][16] = T.OFFICE_L4;
    station(map, 13, 50);
    expect(planCommute({ map }).riders).toBe(0);
  });

  test("隣り合う2つの駅は別々の定員を持つ", () => {
    const map = corridor(4);
    station(map, 2, 11);
    station(map, 4, 11);
    station(map, 27, 11);
    expect(planCommute({ map }).seats).toBe(600);
  });
});

describe("渋滞とバスを含む都市", () => {
  test("独立した2つの地域は、混雑とバスも片方だけの都市と一致する", () => {
    const pick = [T.EMPTY, T.ROAD, T.ROAD, T.ROAD, T.LOCAL_ROAD, T.RESIDENTIAL_L4, T.RESIDENTIAL_L3];
    const works = [T.OFFICE_L3, T.OFFICE_L4, T.COMMERCIAL_L3];
    let jammed = 0;
    let boarded = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const random = mulberry32(seed);
      const tiles = [...pick, ...works];
      const [west, east, both] = [blank(), blank(), blank()];
      for (let z = 0; z < N; z++)
        for (let x = 0; x < 50; x++)
          if (x < 20 || x >= 30)
            both[z][x] = (x < 20 ? west : east)[z][x] = tiles[Math.floor(random() * tiles.length)];
      for (let i = 0; i < 8; i++) {
        const x = 1 + Math.floor(random() * 16);
        const z = i * 7 + 2;
        for (const map of [both, west]) station(map, x, z);
        for (const map of [both, east]) station(map, x + 31, z);
      }
      const all = planCommute({ map: both });
      const parts = [planCommute({ map: west }), planCommute({ map: east })];
      jammed += all.jams.trunk;
      boarded += all.riders;
      expect(all.riders).toBe(parts[0].riders + parts[1].riders);
      expect(all.riders).toBe(riders(all));
      expect(all.riders).toBeLessThanOrEqual(all.seats);
      expect(all.jams.trunk).toBe(parts[0].jams.trunk + parts[1].jams.trunk);
      const join = (key: "states" | "factors" | "levels") =>
        both.flatMap((row, z) =>
          row.map((_, x) => parts[x < 25 ? 0 : 1][key][id(x, z)]),
        );
      for (const key of ["states", "levels", "factors"] as const)
        expect([...all[key]]).toEqual(join(key));
    }
    expect(jammed).toBeGreaterThan(0);
    expect(boarded).toBeGreaterThan(0);
  }, 30_000);

  test("混雑した幹線の分だけ維持費が増え、公共予算の割合もかかる", () => {
    const settle = (upkeep: number, budget: number) => {
      vi.spyOn(Math, "random").mockImplementation(mulberry32(1));
      const original = COMMUTE_MODEL.jamUpkeep;
      COMMUTE_MODEL.jamUpkeep = upkeep;
      try {
        const city = new City(false, "small");
        city.engine.state.settings.disastersEnabled = false;
        corridor(4).forEach((row, z) => row.forEach((t, x) => (city.engine.state.map[z][x] = t)));
        city.autoStreets = false;
        city.budget = budget;
        const { trunk } = city.commute().jams;
        city.tick();
        return { trunk, ...city.engine.state.lastReport };
      } finally {
        COMMUTE_MODEL.jamUpkeep = original;
        vi.restoreAllMocks();
      }
    };
    const plain = settle(0, 100);
    const worn = settle(20, 100);
    expect(worn.trunk).toBeGreaterThan(0);
    expect(worn.maintenance - plain.maintenance).toBe(worn.trunk * 20);
    expect(settle(20, 150).maintenance - settle(0, 150).maintenance).toBe(worn.trunk * 30);
    expect(worn.net).toBe(worn.revenue - worn.maintenance - worn.disaster);
  });

  test("初期都市は渋滞とバスを含めて60か月進めても赤字が続かない", () => {
    vi.spyOn(Math, "random").mockImplementation(mulberry32(1));
    try {
      const city = new City(true, "medium");
      const start = city.engine.state.population;
      for (let i = 0; i < 60; i++) city.tick();
      expect(city.engine.state.population).toBeGreaterThan(start);
      expect(city.history.filter(({ net }) => net > 0).length).toBeGreaterThan(50);
    } finally {
      vi.restoreAllMocks();
    }
  }, 30_000);
});

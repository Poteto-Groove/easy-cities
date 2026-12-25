import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { TileType as T } from "./constants";
import { mulberry32 } from "./rng";
import { planStreets } from "./streets";
import { Traffic } from "./traffic";
import { river } from "./world";

const N = 40;
const NONE = new Set<number>();
const id = (x: number, z: number, n = N) => z * n + x;

/** z=20 に東西の幹線を引き、x=20 の南側に住宅を3軒置く。 */
function suburb() {
  const map = Array.from({ length: N }, () => Array<number>(N).fill(T.EMPTY));
  map[20].fill(T.ROAD);
  map[21].fill(T.RESIDENTIAL_L1, 19, 22);
  return map;
}
/** 生成結果を地図へ反映しながら指定月数だけ進める。 */
function advance(map: number[][], months: number, options = {}) {
  const added: number[][] = [];
  for (let month = 0; month < months; month++) {
    const cells = planStreets({ map, blocked: NONE, ...options }, mulberry32(month));
    for (const cell of cells) map[Math.floor(cell / N)][cell % N] = T.LOCAL_ROAD;
    added.push(cells);
  }
  return added;
}

describe("細街路の生成", () => {
  test("住宅のある幹線から月1本だけ延び、同じ条件なら同じ結果で、元の地図は変えない", () => {
    const map = suburb();
    const before = structuredClone(map);
    const cells = planStreets({ map, blocked: NONE }, mulberry32(1));
    expect(cells).toHaveLength(4);
    expect(new Set(cells).size).toBe(4);
    expect(planStreets({ map, blocked: NONE }, mulberry32(1))).toEqual(cells);
    expect(map).toEqual(before);

    // 2軒では足りず、住宅以外は数えない。
    map[21][20] = T.EMPTY;
    expect(planStreets({ map, blocked: NONE }, mulberry32(1))).toEqual([]);
    map[21][20] = T.OFFICE_L1;
    expect(planStreets({ map, blocked: NONE }, mulberry32(1))).toEqual([]);
  });

  test("幹線から8マス以内で、2×2の道路の塊を作らず、建物と幹線を上書きしない", () => {
    const map = suburb();
    for (let x = 0; x < N; x += 2) map[19][x] = T.RESIDENTIAL_L1;
    map[25].fill(T.OFFICE_L1, 10, 30);
    const before = structuredClone(map);
    const added = advance(map, 60).flat();
    expect(added.length).toBeGreaterThan(40);
    expect(new Set(added).size).toBe(added.length);
    for (let z = 0; z < N; z++)
      for (let x = 0; x < N; x++) {
        if (before[z][x] !== T.EMPTY) expect(map[z][x]).toBe(before[z][x]);
        if (map[z][x] === T.LOCAL_ROAD) expect(Math.abs(z - 20)).toBeLessThanOrEqual(8);
        const block = [map[z][x], map[z][x + 1], map[z + 1]?.[x], map[z + 1]?.[x + 1]];
        expect(block.every((t) => t === T.ROAD || t === T.LOCAL_ROAD)).toBe(false);
      }
  });

  test("同じ月に敷いた細街路から枝を伸ばさない", () => {
    const map = suburb();
    for (const cells of advance(map, 1)) {
      for (const cell of cells) expect(Math.abs(Math.floor(cell / N) - 20)).toBeLessThanOrEqual(4);
    }
  });

  test("幹線の終端を勝手に延長しない", () => {
    const map = suburb();
    map[20].fill(T.EMPTY, 24);
    advance(map, 30);
    expect(map[20].slice(24, 28)).not.toContain(T.LOCAL_ROAD);
  });

  test("幹線の終端に細街路がつながっていても、幹線の先へは延ばさない", () => {
    const map = suburb();
    map[20].fill(T.EMPTY, 24);
    map[21].fill(T.RESIDENTIAL_L1, 20, 23);
    for (let z = 21; z <= 24; z++) map[z][23] = T.LOCAL_ROAD;
    for (let seed = 0; seed < 100; seed++)
      expect(planStreets({ map, blocked: NONE }, mulberry32(seed))).not.toContain(id(24, 20));
  });

  test("地図の端と開発できない場所では範囲外へ出ず、禁止マスを使わない", () => {
    const map = suburb();
    map[20].fill(T.EMPTY);
    map[21].fill(T.EMPTY);
    map[1].fill(T.ROAD);
    for (let x = 0; x < N; x += 2) map[2][x] = T.RESIDENTIAL_L1;
    const allowed = (x: number, z: number) => x < 15 && z !== 9;
    const added = advance(map, 30, { allowed }).flat();
    expect(added.length).toBeGreaterThan(0);
    for (const cell of added) expect(allowed(cell % N, Math.floor(cell / N))).toBe(true);
    expect(map).toHaveLength(N);
    expect(map.every((row) => row.length === N)).toBe(true);
  });

  test.each([18, 16])("撤去地点の両脇1マスだけを、先端のマスも含めて保護する（z=%i）", (z) => {
    const map = suburb();
    const columns = new Set<number>();
    for (let seed = 0; seed < 100; seed++)
      for (const cell of planStreets({ map, blocked: new Set([id(21, z)]) }, mulberry32(seed)))
        if (cell < id(0, 20)) columns.add(cell % N);
    // 起点になれる x=18〜22 のうち、撤去した x=21 と両脇を除く。
    expect([...columns].sort()).toEqual([18, 19]);
  });

  test("撤去したマスとそのすぐ隣には敷かない", () => {
    const map = suburb();
    const blocked = new Set([id(18, 18), id(22, 23)]);
    const added = advance(map, 60, { blocked }).flat();
    expect(added.length).toBeGreaterThan(0);
    for (const cell of blocked) {
      expect(added).not.toContain(cell);
      expect(added).not.toContain(cell - 1);
      expect(added).not.toContain(cell + 1);
    }
  });
});

describe("都市への反映", () => {
  const slots = new Map<string, string>();
  beforeEach(() => {
    slots.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => slots.get(key) ?? null,
      setItem: (key: string, data: string) => slots.set(key, data),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const count = (city: City, tile: T) =>
    city.engine.state.map.flat().filter((t) => t === tile).length;
  /** 幹線沿いに住宅が3軒ある都市。成長と災害は止める。 */
  function village() {
    const city = new City(false, "small");
    const s = city.engine.state;
    s.settings.disastersEnabled = false;
    s.map[20].fill(T.ROAD, 5, 35);
    s.map[21].fill(T.RESIDENTIAL_L1, 19, 22);
    s.map[40].fill(T.OFFICE_L1, 5, 8);
    city.engine.calculatePopulation();
    vi.spyOn(city.engine, "grow").mockImplementation(() => {});
    s.lastReport.net = 100;
    return city;
  }

  test("需要不足・前月赤字・OFF・一時停止・破産では敷かない", () => {
    const stops: ((city: City) => void)[] = [
      (city) => (city.engine.state.residentialDemand = 39),
      (city) => (city.engine.state.lastReport.net = -1),
      (city) => (city.autoStreets = false),
      (city) => (city.engine.state.paused = true),
      (city) => (city.engine.state.gameOver = true),
    ];
    for (const stop of stops) {
      const city = village();
      stop(city);
      city.tick();
      expect(count(city, T.LOCAL_ROAD)).toBe(0);
    }
    const city = village();
    city.engine.state.residentialDemand = 40;
    city.engine.state.lastReport.net = 0;
    city.tick();
    expect(count(city, T.LOCAL_ROAD)).toBe(4);
  });

  test("建設費は取らず、維持費は1マス月3円、幹線は10円のまま", () => {
    const run = (auto: boolean) => {
      const city = village();
      city.autoStreets = auto;
      const opening = city.engine.state.money;
      city.tick();
      const { money, lastReport } = city.engine.state;
      expect(money).toBe(opening + lastReport.net);
      return lastReport.maintenance;
    };
    expect(run(false)).toBe(300);
    expect(run(true)).toBe(300 + 4 * 3);
  });

  test("撤去した細街路は、保存と読み込みの後も同じ場所に戻らない", () => {
    const city = village();
    city.tick();
    const s = city.engine.state;
    const n = s.gridSize;
    const removed = s.map.flat().findIndex((t) => t === T.LOCAL_ROAD);
    s.buildMode = "demolish";
    expect(city.engine.build(removed % n, Math.floor(removed / n))).toBe(true);
    expect(city.save()).toBe(true);

    const loaded = City.load();
    if (!loaded) throw new Error("読み込めません");
    expect(loaded.engine.state.map).toEqual(s.map);
    expect(loaded.engine.state.money).toBe(s.money);
    expect(loaded.autoStreets).toBe(true);
    expect([...loaded.engine.streetBlocks]).toEqual([removed]);
    vi.spyOn(loaded.engine, "grow").mockImplementation(() => {});
    for (let i = 0; i < 24; i++) {
      loaded.engine.state.lastReport.net = 1;
      loaded.engine.state.residentialDemand = 50;
      loaded.tick();
    }
    expect(loaded.engine.state.map.flat()[removed]).toBe(T.EMPTY);
    // 幹線の撤去は対象にしない。
    loaded.engine.state.buildMode = "demolish";
    loaded.engine.build(5, 20);
    expect(loaded.engine.streetBlocks.size).toBe(1);
  });

  test("項目のない旧v2はOFFで開き、翌月も道路が増えない。不正値でも都市を失わない", () => {
    const city = village();
    city.save();
    const key = "easy-cities-3d-v2";
    const data = JSON.parse(slots.get(key) ?? "{}");
    delete data.autoStreets;
    delete data.streetBlocks;
    slots.set(key, JSON.stringify(data));
    const old = City.load();
    expect(old?.autoStreets).toBe(false);
    expect(old?.engine.state.map).toEqual(city.engine.state.map);
    old?.tick();
    expect(old && count(old, T.LOCAL_ROAD)).toBe(0);
    expect(old && count(old, T.ROAD)).toBe(30);

    slots.set(key, JSON.stringify({ ...data, autoStreets: "yes", streetBlocks: [-1, 1.5, "a", 1e9, 7] }));
    const broken = City.load();
    expect(broken?.autoStreets).toBe(false);
    expect([...(broken?.engine.streetBlocks ?? [])]).toEqual([7]);
  });

  test("細街路を車とバスが通り、切ると路線が消え、つなぎ直すと戻る", () => {
    const { engine } = new City(false, "small");
    const { map } = engine.state;
    for (const x of [10, 20]) for (const z of [8, 9]) map[z].fill(T.STATION, x, x + 2);
    map[10].fill(T.ROAD, 8, 13);
    map[10].fill(T.LOCAL_ROAD, 13, 18);
    map[10].fill(T.ROAD, 18, 24);
    // 住宅と職場を細街路だけで結ぶ、別の道路網。
    map[30].fill(T.ROAD, 5, 8);
    map[30].fill(T.LOCAL_ROAD, 8, 12);
    map[30].fill(T.ROAD, 12, 15);
    map[31][5] = T.RESIDENTIAL_L1;
    map[31][14] = T.OFFICE_L1;
    const traffic = new Traffic();
    traffic.rebuild(engine);
    expect(traffic.busLines).toBe(1);
    // 別の道路網の車も、細街路の区間を通る。
    let crossed = false;
    for (let i = 0; i < 200 && !crossed; i++) {
      traffic.update(0.1);
      crossed = traffic.agents.some(
        ({ kind, x, z }) => kind === "car" && Math.abs(z - 30) < 0.5 && x > 8.5 && x < 11.5,
      );
    }
    expect(crossed).toBe(true);
    map[10][15] = T.EMPTY;
    map[11][14] = map[11][16] = T.LOCAL_ROAD;
    traffic.rebuild(engine);
    expect(traffic.busLines).toBe(0);
    map[10][15] = T.LOCAL_ROAD;
    traffic.rebuild(engine);
    expect(traffic.busLines).toBe(1);
  });

  test("初期都市を育てても川に細街路ができず、駅と用途地区を壊さない", () => {
    vi.spyOn(Math, "random").mockImplementation(mulberry32(1));
    try {
      const city = new City(true, "small");
      const s = city.engine.state;
      s.settings.disastersEnabled = false;
      city.engine.canDevelop = (x, z) => !river(x, z, s.gridSize);
      const before = structuredClone(s.map);
      for (let i = 0; i < 24; i++) city.tick();
      expect(count(city, T.LOCAL_ROAD)).toBeGreaterThan(0);
      for (let z = 0; z < s.gridSize; z++)
        for (let x = 0; x < s.gridSize; x++) {
          if (s.map[z][x] !== T.LOCAL_ROAD) continue;
          expect(river(x, z, s.gridSize)).toBe(false);
          expect(before[z][x]).toBe(T.EMPTY);
        }
      expect(count(city, T.STATION)).toBe(8);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

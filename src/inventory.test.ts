import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { planCommute, type CommuteFlow } from "./commute";
import {
  DISASTER_BALANCE,
  INVENTORY_MODEL,
  POPULATION_TABLE,
  RAIL_MODEL,
  TileType as T,
} from "./constants";
import {
  businessSpec,
  closeBusiness,
  closeMonth,
  createInventory,
  openBusiness,
  runMonth,
  writeInventory,
  type Inventory,
  type MonthReport,
} from "./inventory";
import { emptyRail, type RailPoint } from "./rail";
import { mulberry32 } from "./rng";

const KEY = "easy-cities-3d-v2";
const N = 64;
const id = (x: number, z: number) => z * N + x;
const blank = () => Array.from({ length: N }, () => Array<number>(N).fill(T.EMPTY));
const flow = (job: number, workers: number, more: Partial<CommuteFlow> = {}): CommuteFlow => ({
  home: job,
  job,
  workers,
  riders: 0,
  time: 1,
  ...more,
});
const sum = (values: Iterable<number>) => [...values].reduce((a, b) => a + b, 0);
const residents = (map: readonly number[][]) =>
  map.flat().reduce((total, tile) => total + (POPULATION_TABLE[tile] ?? 0), 0);

type Site = { allowed?: (x: number, z: number) => boolean; flows?: CommuteFlow[]; month?: number };
/** 災害も操作もない1か月。 */
const month = (inventory: Inventory, map: number[][], { flows = [], ...site }: Site = {}) =>
  closeMonth(inventory, runMonth(inventory, { map, flows, month: 1, ...site }));
const rowAt = (inventory: Inventory, report: MonthReport, x: number, z: number) => {
  const row = report.rows.get(inventory.at.get(id(x, z)) ?? 0);
  if (!row) throw new Error(`事業所がありません ${x},${z}`);
  return row;
};
const stockAt = ({ at, businesses }: Inventory, x: number, z: number) =>
  businesses.get(at.get(id(x, z)) ?? 0)?.stock;

/** 都市の台帳。読めないデータで止まっていれば失敗させる。 */
function ledger(city: City): Inventory {
  const { inventory } = city.engine;
  if (!inventory) throw new Error("在庫が止まっています");
  return inventory;
}
function reported(city: City): MonthReport {
  if (!city.stockReport) throw new Error("月報がありません");
  return city.stockReport;
}
function reportedAfterTick(city: City): MonthReport {
  city.tick();
  return reported(city);
}
function build(city: City, mode: "commercial" | "industrial" | "demolish", x: number, z: number) {
  city.engine.state.buildMode = mode;
  expect(city.engine.build(x, z)).toBe(true);
}

/** 需要の内訳と、在庫の増減の釣り合い。住民は計算した時点の人数。 */
function checkBooks(report: MonthReport, people: number) {
  for (const row of report.rows.values()) {
    const { opening, broughtIn, produced, sold, discarded, closing } = row;
    const { arrived, returned, shipped } = row;
    for (const value of [opening, produced, sold, discarded, closing, arrived, returned, shipped])
      expect(Number.isSafeInteger(value) && value >= 0).toBe(true);
    expect(row.sold + row.lackOfShops + row.lackOfStaff + row.lackOfStock).toBe(row.demand);
    if (row.kind === "factory") {
      expect(opening + returned + produced - shipped - discarded).toBe(closing);
      expect([broughtIn, arrived, sold]).toEqual([0, 0, 0]);
    } else {
      expect(opening + broughtIn + arrived - sold - discarded).toBe(closing);
      expect([produced, returned, shipped]).toEqual([0, 0, 0]);
    }
  }
  const { totals } = report;
  expect(totals.demand + totals.outside).toBe(people);
  const { sold, lackOfShops, lackOfStaff, lackOfStock, outside } = totals;
  expect(sold + lackOfShops + lackOfStaff + lackOfStock + outside).toBe(people);
  const { opening, carried, broughtIn, produced, discarded, lost, closing, inTransit } = totals;
  expect(opening + carried + broughtIn + produced - sold - discarded - lost).toBe(
    closing + inTransit,
  );
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("1か月の計算", () => {
  /** 工場Lv.1と商店Lv.1が同じ道路のマスに接する。住宅は同じ道路沿い。 */
  function example(homes = [T.RESIDENTIAL_L1, T.RESIDENTIAL_L1, T.RESIDENTIAL_L1]) {
    const map = blank();
    map[10].fill(T.ROAD, 4, 12);
    map[9][4] = T.INDUSTRIAL_L1;
    map[11][4] = T.COMMERCIAL_L1;
    homes.forEach((tile, i) => (map[9][6 + i] = tile));
    return map;
  }
  const eight = [flow(id(4, 10), 8)];

  test("検算例の16か月。商店は5か月目に売り切れ、工場は16か月目に止まる", () => {
    const map = example();
    const inventory = createInventory(map);
    const table = Array.from({ length: 16 }, (_, i) => {
      const report = month(inventory, map, { flows: eight, month: i + 1 });
      checkBooks(report, 30);
      const factory = rowAt(inventory, report, 4, 9);
      const shop = rowAt(inventory, report, 4, 11);
      expect([factory.rate, shop.rate, shop.lackOfShops]).toEqual([0.4, 0.4, 0]);
      return [
        factory.produced,
        factory.closing,
        shop.sold,
        shop.closing,
        shop.lackOfStaff,
        shop.lackOfStock,
      ];
    });
    for (const [at, row] of [
      [1, [60, 60, 20, 80, 10, 0]],
      [5, [60, 300, 20, 0, 10, 0]],
      [6, [60, 360, 0, 0, 10, 20]],
      [15, [60, 900, 0, 0, 10, 20]],
      [16, [0, 900, 0, 0, 10, 20]],
    ] as const)
      expect(table[at - 1]).toEqual(row);
  });

  test("需要が定格を超えると、店・人手・欠品の順に理由を分ける", () => {
    const map = example([T.RESIDENTIAL_L2, T.RESIDENTIAL_L1, T.RESIDENTIAL_L1]); // 住民70人
    const inventory = createInventory(map);
    const report = month(inventory, map, { flows: eight });
    expect(rowAt(inventory, report, 4, 11)).toMatchObject({
      demand: 70,
      sold: 20,
      lackOfShops: 20,
      lackOfStaff: 30,
      lackOfStock: 0,
    });
    checkBooks(report, 70);
  });

  test("同じ道路に業務を加えると、到着が同じでも稼働率が下がる", () => {
    const map = example();
    map[10][3] = T.OFFICE_L1;
    const inventory = createInventory(map);
    const report = month(inventory, map, { flows: eight });
    expect(rowAt(inventory, report, 4, 9)).toMatchObject({ rate: 0.2, produced: 30 });
    expect(rowAt(inventory, report, 4, 11)).toMatchObject({ rate: 0.2, sold: 10 });
  });

  test("求人を超えて到着しても100%を超えない", () => {
    const map = example();
    const inventory = createInventory(map);
    const report = month(inventory, map, { flows: [flow(id(4, 10), 25)] });
    expect(rowAt(inventory, report, 4, 9)).toMatchObject({ rate: 1, produced: 150 });
    expect(rowAt(inventory, report, 4, 11)).toMatchObject({ rate: 1, staffed: 50, sold: 30 });
  });

  test("途中で丸めず、最後に一度だけ切り捨てる", () => {
    const map = example();
    const inventory = createInventory(map);
    // 15×10×7÷20＝52.5、5×10×7÷20＝17.5
    const report = month(inventory, map, { flows: [flow(id(4, 10), 7)] });
    expect(rowAt(inventory, report, 4, 9).produced).toBe(52);
    expect(rowAt(inventory, report, 4, 11).sold).toBe(17);
  });

  test("満庫と人手不足を、稼働率で決まる能力と生産の差で区別できる", () => {
    const map = example();
    const inventory = createInventory(map);
    const short = month(inventory, map);
    expect(rowAt(inventory, short, 4, 9)).toMatchObject({ rate: 0, staffed: 0, produced: 0 });
    const factory = inventory.businesses.get(inventory.at.get(id(4, 9)) ?? 0);
    if (!factory) throw new Error("工場がありません");
    factory.stock = 870;
    const almost = month(inventory, map, { flows: eight });
    expect(rowAt(inventory, almost, 4, 9)).toMatchObject({ staffed: 60, produced: 30 });
    const full = month(inventory, map, { flows: eight });
    expect(rowAt(inventory, full, 4, 9)).toMatchObject({ staffed: 60, produced: 0, closing: 900 });
  });

  test("乗換客と、満員で別の経路に回った人を一度だけ数える", () => {
    // 住宅は (9,5〜8) の道路、工場は (12,50〜51) の道路。鉄道だけがつなぐ。
    const map = blank();
    const stops: RailPoint[] = [5, 20, 35, 50].map((z) => ({ x: 10, z }));
    for (const { x, z } of stops) for (const row of [z, z + 1]) map[row].fill(T.STATION, x, x + 2);
    for (let z = 5; z < 9; z++) [map[z][8], map[z][9]] = [T.RESIDENTIAL_L4, T.ROAD];
    for (const z of [50, 51]) [map[z][12], map[z][13]] = [T.ROAD, T.INDUSTRIAL_L4];
    const paths = [
      stops.slice(0, 2),
      stops.slice(1, 3),
      stops.slice(2, 4),
      [stops[0], { x: 18, z: 5 }, { x: 18, z: 50 }, stops[3]],
    ];
    const rail = {
      ...emptyRail(),
      tracks: paths.map((path, i) => ({
        id: i + 1,
        from: path[0],
        to: path[path.length - 1],
        via: [],
        path,
      })),
      lines: paths.map((path, i) => ({
        id: i + 1,
        name: `${i + 1}号線`,
        color: RAIL_MODEL.colors[0],
        stops: [path[0], path[path.length - 1]],
        tracks: [i + 1],
        service: 0,
      })),
    };
    const commute = planCommute({ map, rail });
    expect(commute.commuters).toBe(1000);
    expect(commute.transferRiders).toBeGreaterThan(0);
    expect(sum([...commute.railSections.values()].flat().map((s) => s.rerouted))).toBeGreaterThan(
      0,
    );
    expect(commute.flows.length).toBeGreaterThan(2);

    const inventory = createInventory(map);
    const report = month(inventory, map, { flows: commute.flows });
    // 1か所目は求人550に余裕を含む687人、2か所目は残りの313人。
    const made = [50, 51].map((z) => rowAt(inventory, report, 13, z).produced);
    expect(made.sort((a, b) => a - b)).toEqual([3130, 5500]);
  });
});

describe("商圏", () => {
  /** 住宅の接続道路 (2,10) から distance マス先の道路に商店を置く。 */
  function street(distance: number) {
    const map = blank();
    map[10].fill(T.ROAD, 2, 30);
    map[9][2] = T.RESIDENTIAL_L1;
    map[11][2 + distance] = T.COMMERCIAL_L1;
    return map;
  }
  const split = (map: number[][], site?: Site) => {
    const { totals } = month(createInventory(map), map, site);
    return [totals.demand, totals.outside];
  };

  test("道路沿いに8辺まで届き、9辺は商圏外になる", () => {
    expect(split(street(0))).toEqual([10, 0]);
    expect(split(street(8))).toEqual([10, 0]);
    expect(split(street(9))).toEqual([0, 10]);
    const local = street(8);
    local[10].fill(T.LOCAL_ROAD, 2, 30);
    expect(split(local)).toEqual([10, 0]);
  });

  test("橋を渡って届き、橋が切れると届かない。川は直接渡らない", () => {
    const map = street(6);
    const allowed = (x: number) => x < 4 || x > 6; // x=4〜6 が川
    expect(split(map, { allowed })).toEqual([10, 0]);
    map[10][5] = T.EMPTY;
    expect(split(map, { allowed })).toEqual([0, 10]);

    // 川の対岸の道路は、2マス以内でも接続先にならない。
    const bank = blank();
    bank[10][2] = T.ROAD;
    bank[10][4] = T.RESIDENTIAL_L1;
    bank[9][2] = T.COMMERCIAL_L1;
    expect(split(bank)).toEqual([10, 0]);
    expect(split(bank, { allowed: (x) => x !== 3 })).toEqual([0, 10]);
  });

  test("道路のない住宅は商圏外、道路のない店と工場は稼働率0%になる", () => {
    const map = blank();
    map[10].fill(T.ROAD, 2, 5);
    map[30][30] = T.RESIDENTIAL_L2;
    map[9][2] = T.RESIDENTIAL_L1;
    map[40][40] = T.COMMERCIAL_L1;
    map[50][50] = T.INDUSTRIAL_L1;
    const inventory = createInventory(map);
    const report = month(inventory, map, { flows: [flow(id(2, 10), 5)] });
    expect(report.totals).toMatchObject({ demand: 0, outside: 60, produced: 0, sold: 0 });
    expect(rowAt(inventory, report, 40, 40)).toMatchObject({ rate: 0, staffed: 0, demand: 0 });
    expect(rowAt(inventory, report, 50, 50)).toMatchObject({ rate: 0, produced: 0 });
  });

  test("店の求人の比で分け、余りは番号順に、開始位置を月ごとにずらして配る", () => {
    const map = blank();
    map[10].fill(T.ROAD, 2, 9);
    map[9][5] = map[8][5] = T.RESIDENTIAL_L2; // 住民100人
    // 番号順に、求人5・25・5。100×5÷35＝14.2…、100×25÷35＝71.4…で、余りは1個。
    map[9][3] = T.COMMERCIAL_L1;
    map[9][7] = T.COMMERCIAL_L2;
    map[11][5] = T.COMMERCIAL_L1;
    const inventory = createInventory(map);
    const shares = [1, 2, 3, 4].map((m) => {
      const report = month(inventory, map, { month: m });
      checkBooks(report, 100);
      return [...report.rows.values()].map(({ demand }) => demand);
    });
    expect(shares).toEqual([
      [14, 72, 14],
      [14, 71, 15],
      [15, 71, 14],
      [14, 72, 14],
    ]);
  });

  test("回り道が複数あっても、同じ店へ二重に割り当てない", () => {
    const map = blank();
    for (const z of [10, 13]) map[z].fill(T.ROAD, 2, 6);
    for (const x of [2, 5]) for (let z = 10; z < 14; z++) map[z][x] = T.ROAD;
    map[9][2] = T.RESIDENTIAL_L1;
    map[14][5] = T.COMMERCIAL_L1;
    expect(split(map)).toEqual([10, 0]);
  });

  test("欠品した店の分を、同じ月にほかの店へ回さず、翌月にも繰り越さない", () => {
    const map = blank();
    map[10].fill(T.ROAD, 2, 9);
    map[9][5] = T.RESIDENTIAL_L2; // 25個ずつ
    map[9][3] = map[9][7] = T.COMMERCIAL_L1;
    const inventory = createInventory(map);
    const empty = inventory.businesses.get(inventory.at.get(id(3, 9)) ?? 0);
    if (!empty) throw new Error("商店がありません");
    empty.stock = 0;
    const flows = [flow(id(3, 10), 5), flow(id(7, 10), 5)];
    for (const left of [75, 50]) {
      const report = month(inventory, map, { flows });
      expect(rowAt(inventory, report, 3, 9)).toMatchObject({
        demand: 25,
        sold: 0,
        lackOfStock: 25,
      });
      expect(rowAt(inventory, report, 7, 9)).toMatchObject({ demand: 25, sold: 25, closing: left });
    }
  });
});

describe("事業所の台帳", () => {
  test("既存の配置を z・x 順に登録し、工場は空、商店は定格の2か月分で始める", () => {
    const map = blank();
    map[3][9] = T.INDUSTRIAL_L3;
    map[3][2] = T.COMMERCIAL_L2;
    map[1][60] = T.COMMERCIAL_L1;
    map[5][5] = T.OFFICE_L4;
    const { businesses, nextId } = createInventory(map);
    expect([...businesses.values()]).toEqual([
      { id: 1, x: 60, z: 1, kind: "shop", stock: 100 },
      { id: 2, x: 2, z: 3, kind: "shop", stock: 500 },
      { id: 3, x: 9, z: 3, kind: "factory", stock: 0 },
    ]);
    expect(nextId).toBe(4);
  });

  test("能力と保管上限を求人から決める", () => {
    expect(businessSpec(T.INDUSTRIAL_L1)).toEqual({ kind: "factory", monthly: 150, storage: 900 });
    expect(businessSpec(T.COMMERCIAL_L4)).toEqual({ kind: "shop", monthly: 2500, storage: 5000 });
    for (const tile of [T.EMPTY, T.ROAD, T.RESIDENTIAL_L1, T.OFFICE_L1, T.STATION])
      expect(businessSpec(tile)).toBeNull();
  });

  test("同じ月に同じ場所へ建て直しても新しい番号になり、持ち込みと廃棄を分けて残す", () => {
    const map = blank();
    map[9][3] = T.COMMERCIAL_L1;
    const inventory = createInventory(map);
    closeBusiness(inventory, 3, 9);
    openBusiness(inventory, 3, 9, T.COMMERCIAL_L1);
    closeBusiness(inventory, 3, 9);
    openBusiness(inventory, 3, 9, T.COMMERCIAL_L1);
    expect(inventory.at.get(id(3, 9))).toBe(3);
    const report = month(inventory, map);
    checkBooks(report, 0);
    expect(
      [...report.rows].map(([key, r]) => [key, r.opening, r.broughtIn, r.discarded, r.closing]),
    ).toEqual([
      [1, 100, 0, 100, 0],
      [2, 0, 100, 100, 0],
      [3, 0, 100, 0, 100],
    ]);
    const next = month(inventory, map);
    expect(next.totals).toMatchObject({ opening: 100, broughtIn: 0, discarded: 0, closing: 100 });
    expect([...next.rows.keys()]).toEqual([3]);
  });

  test("用途が変わった場所では、旧事業所を閉じてから新しく登録する", () => {
    const map = blank();
    map[9][3] = T.COMMERCIAL_L1;
    const inventory = createInventory(map);
    openBusiness(inventory, 3, 9, T.INDUSTRIAL_L1);
    expect([...inventory.businesses.values()]).toEqual([
      { id: 2, x: 3, z: 9, kind: "factory", stock: 0 },
    ]);
    map[9][3] = T.INDUSTRIAL_L1;
    expect(month(inventory, map).totals).toMatchObject({ opening: 100, discarded: 100 });
  });
});

/** 災害を止めた、道路沿いの住宅地。growing でなければ成長も止める。 */
function village(growing = false) {
  const city = new City(false, "small");
  const { state } = city.engine;
  state.settings.disastersEnabled = false;
  state.map[20].fill(T.ROAD, 5, 20);
  state.map[21].fill(T.RESIDENTIAL_L1, 5, 11);
  city.engine.calculatePopulation();
  city.autoStreets = false;
  if (!growing) vi.spyOn(city.engine, "grow").mockImplementation(() => {});
  return city;
}

describe("都市への反映", () => {
  test("建設で登録し、成長しても番号と在庫を保つ", () => {
    const city = village(true);
    build(city, "commercial", 12, 19);
    build(city, "industrial", 14, 19);
    const { map } = city.engine.state;
    expect([...ledger(city).businesses.values()]).toEqual([
      { id: 1, x: 12, z: 19, kind: "shop", stock: 100 },
      { id: 2, x: 14, z: 19, kind: "factory", stock: 0 },
    ]);
    city.engine.canDevelop = () => false;
    city.engine.setGrowthRate(10000);
    city.engine.grow();
    expect([map[19][12], map[19][14]]).toEqual([T.COMMERCIAL_L2, T.INDUSTRIAL_L2]);
    expect([...ledger(city).businesses.values()].map((b) => [b.id, b.stock])).toEqual([
      [1, 100],
      [2, 0],
    ]);
  });

  test("降格で上限を超えた在庫は残り、空きが戻るまで生産しない", () => {
    const city = village();
    const { state } = city.engine;
    build(city, "industrial", 14, 19);
    state.map[19][14] = T.INDUSTRIAL_L2; // 上限3,600個
    const factory = ledger(city).businesses.get(1);
    if (!factory) throw new Error("工場がありません");
    factory.stock = 2000;
    state.settings.disastersEnabled = true;
    state.diseaseMap[19][14] = 10;
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    city.tick();
    expect(state.map[19][14]).toBe(T.INDUSTRIAL_L1); // 上限900個
    // 降格は計算の後なので、その月の生産はLv.2の能力になる。
    const made = reported(city).rows.get(1)?.produced ?? 0;
    expect(made).toBeGreaterThan(0);
    expect(stockAt(ledger(city), 14, 19)).toBe(2000 + made);
    city.tick();
    expect(reported(city).rows.get(1)).toMatchObject({ produced: 0, closing: 2000 + made });
    expect(reported(city).rows.get(1)?.staffed).toBeGreaterThan(0);
  });

  test("焼失と、空き地への降格を、その月の廃棄に数える", () => {
    for (const disaster of ["fireMap", "diseaseMap"] as const) {
      const city = village();
      const { state } = city.engine;
      build(city, "commercial", 12, 19);
      state.settings.disastersEnabled = true;
      state[disaster][19][12] = 11;
      vi.spyOn(Math, "random").mockReturnValue(0.99);
      const people = residents(state.map);
      city.tick();
      expect(state.map[19][12]).toBe(T.EMPTY);
      expect(ledger(city).businesses.size).toBe(0);
      const report = reported(city);
      checkBooks(report, people);
      const row = report.rows.get(1);
      expect(row?.sold).toBeGreaterThan(0);
      expect(row?.discarded).toBe(100 - (row?.sold ?? 0));
      expect(row?.closing).toBe(0);
    }
  });

  test("燃え続けて焼失した店と工場の在庫を、その月の廃棄に入れて台帳から消す", () => {
    const city = village();
    const { state } = city.engine;
    build(city, "commercial", 12, 19);
    build(city, "industrial", 14, 19);
    build(city, "commercial", 16, 19); // 燃えない店
    state.settings.disastersEnabled = true;
    // 店が売り切れる前の、2か月目に焼失する強さ。
    const { destroyThreshold, growAmount } = DISASTER_BALANCE.fire;
    for (const x of [12, 14]) state.fireMap[19][x] = destroyThreshold - 2 * growAmount;
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const people = residents(state.map);
    const before = reportedAfterTick(city);
    checkBooks(before, people);
    expect([state.map[19][12], state.map[19][14]]).toEqual([T.COMMERCIAL_L1, T.INDUSTRIAL_L1]);
    const burnt = reportedAfterTick(city);
    checkBooks(burnt, people);
    expect([state.map[19][12], state.map[19][14]]).toEqual([T.EMPTY, T.EMPTY]);
    expect(state.lastReport.disaster).toBe(2 * DISASTER_BALANCE.disasterDamageCost);
    for (const business of [1, 2]) {
      const row = burnt.rows.get(business);
      if (!row) throw new Error(`焼失した月の記録がありません ${business}`);
      expect(row.opening).toBe(before.rows.get(business)?.closing);
      expect(row.discarded).toBeGreaterThan(0);
      expect(row.discarded).toBe(
        row.opening + row.arrived + row.returned + row.produced - row.shipped - row.sold,
      );
      expect(row.closing).toBe(0);
    }
    expect(burnt.rows.get(2)?.produced).toBeGreaterThan(0);
    expect([...ledger(city).businesses.keys()]).toEqual([3]);
    expect([...ledger(city).at.keys()]).toEqual([id(16, 19)]);

    // 翌月の記録に、焼けた店と工場、廃棄した在庫を持ち越さない。
    const next = reportedAfterTick(city);
    checkBooks(next, people);
    expect([...next.rows.keys()]).toEqual([3]);
    expect(next.totals.discarded).toBe(0);
    expect(next.totals.opening).toBe(burnt.totals.closing);
  });

  test("月次処理でも、川の対岸の道路へは歩いて渡らない", () => {
    const outside = (allowed: (x: number, z: number) => boolean) => {
      const city = village();
      const { map } = city.engine.state;
      map[19][5] = map[19][6] = T.EMPTY;
      map[18][5] = T.RESIDENTIAL_L1; // 道路は z=20。z=19 を1マスまたぐ
      build(city, "commercial", 12, 19);
      city.engine.canDevelop = allowed;
      city.tick();
      return reported(city).totals.outside;
    };
    expect(outside(() => true)).toBe(0);
    expect(outside((x, z) => z !== 19)).toBe(10);
  });

  test("全部撤去した後も、番号を使い回さない", () => {
    const city = village();
    for (const x of [12, 13]) build(city, "commercial", x, 19);
    for (const x of [12, 13]) build(city, "demolish", x, 19);
    expect(ledger(city).businesses.size).toBe(0);
    build(city, "industrial", 12, 19);
    expect(ledger(city).at.get(id(12, 19))).toBe(3);
  });

  test("初期都市も、成長と災害と建て替えを含む30か月で、需要と在庫が釣り合う", () => {
    vi.spyOn(Math, "random").mockImplementation(mulberry32(5));
    const city = new City(true, "small");
    const { state } = city.engine;
    expect([...ledger(city).businesses.keys()]).toEqual(
      Array.from({ length: 16 }, (_, i) => i + 1),
    );
    let closing = sum([...ledger(city).businesses.values()].map(({ stock }) => stock));
    let disposed = 0;
    for (let i = 0; i < 30; i++) {
      if (i % 3 === 0) {
        const [first] = ledger(city).businesses.values();
        build(city, "demolish", first.x, first.z);
        build(city, i % 2 ? "commercial" : "industrial", first.x, first.z);
      }
      if (i % 4 === 0) {
        const last = [...ledger(city).businesses.values()].pop();
        if (last) state.diseaseMap[last.z][last.x] = 10;
      }
      const people = residents(state.map);
      const played = state.month;
      city.tick();
      const report = reported(city);
      checkBooks(report, people);
      expect(report.month).toBe(played);
      expect(report.totals.opening).toBe(closing);
      closing = report.totals.closing;
      disposed += report.totals.discarded;
      const stocks = [...ledger(city).businesses.values()].map(({ stock }) => stock);
      expect(sum(stocks)).toBe(closing);
      const shops = state.map.flat().filter((tile) => businessSpec(tile)).length;
      expect(stocks).toHaveLength(shops);
    }
    expect(disposed).toBeGreaterThan(0);
  });

  test("一時停止、破産、確認だけの計算、保存では在庫が動かない", () => {
    stubStorage();
    const city = new City(true, "small");
    const before = JSON.stringify(writeInventory(ledger(city)));
    const same = () => {
      expect(JSON.stringify(writeInventory(ledger(city)))).toBe(before);
      expect(city.stockReport).toBeNull();
    };
    city.commute();
    city.save();
    same();
    city.engine.state.paused = true;
    city.tick();
    same();
    city.engine.state.paused = false;
    city.engine.state.gameOver = true;
    city.tick();
    same();
  });

  test("トラックの負荷と店の売れ行きを渡さなければ、在庫と配送を計算しても、乱数の使い方と街の結果が変わらない", () => {
    const store = stubStorage();
    vi.spyOn(Math, "random").mockImplementation(mulberry32(3));
    new City(true, "small").save();
    const saved = store.read();
    const run = (inventory: unknown) => {
      store.write({ ...saved, inventory });
      const city = City.load();
      if (!city) throw new Error("読み込めません");
      const { engine } = city;
      city.commute = (rail = engine.rail) =>
        planCommute({ map: engine.state.map, allowed: engine.canDevelop, rail });
      Object.defineProperty(engine, "salesFactors", { get: () => undefined, set: () => {} });
      const random = vi.spyOn(Math, "random").mockImplementation(mulberry32(11));
      random.mockClear();
      for (let i = 0; i < 24; i++) city.tick();
      const used = random.mock.calls.length;
      city.save();
      const { inventory: kept, inventoryLocked: _, ...rest } = store.read();
      return { used, rest, commute: city.commute(), locked: city.inventoryLocked, kept };
    };
    const active = run(saved.inventory);
    expect(active.kept.transit.length).toBeGreaterThan(0);
    const stopped = run({ version: 99 });
    expect([active.locked, stopped.locked]).toEqual([false, true]);
    expect(active.used).toBeGreaterThan(0);
    expect(active.used).toBe(stopped.used);
    expect(active.rest).toEqual(stopped.rest);
    expect(active.commute).toEqual(stopped.commute);
  }, 30_000);
});

function stubStorage() {
  let text: string | null = null;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === KEY ? text : null),
    setItem: (_: string, next: string) => (text = next),
  });
  return {
    text: () => text ?? "",
    read: () => JSON.parse(text ?? "null"),
    write: (data: unknown) => (text = JSON.stringify(data)),
  };
}
function reload(): City {
  const city = City.load();
  if (!city) throw new Error("読み込めません");
  return city;
}

describe("保存と移行", () => {
  test("在庫の項目がない旧データは、地図から1回だけ初期化する", () => {
    const store = stubStorage();
    const city = new City(true, "small");
    city.save();
    const { inventory, ...old } = store.read();
    expect(inventory).toBeDefined();
    store.write(old);
    const loaded = reload();
    expect(loaded.inventoryLocked).toBe(false);
    expect(loaded.stockReport).toBeNull();
    expect(ledger(loaded)).toEqual(createInventory(loaded.engine.state.map));
    for (let i = 0; i < 3; i++) loaded.tick();
    const sold = JSON.stringify(writeInventory(ledger(loaded)));
    loaded.save();
    expect(JSON.stringify(writeInventory(ledger(reload())))).toBe(sold);
  });

  test("在庫0と、上限を超えた在庫と、番号の空きを保つ", () => {
    stubStorage();
    const city = village();
    for (const x of [12, 13, 14]) build(city, "commercial", x, 19);
    build(city, "industrial", 15, 19);
    build(city, "demolish", 15, 19);
    build(city, "demolish", 13, 19);
    const [a, b] = ledger(city).businesses.values();
    [a.stock, b.stock] = [0, 5000];
    city.save();
    const loaded = ledger(reload());
    expect([...loaded.businesses.values()]).toEqual([
      { id: 1, x: 12, z: 19, kind: "shop", stock: 0 },
      { id: 3, x: 14, z: 19, kind: "shop", stock: 5000 },
    ]);
    expect(loaded.nextId).toBe(5);
    expect([...loaded.at]).toEqual([
      [id(12, 19), 1],
      [id(14, 19), 3],
    ]);
  });

  test("月の途中で保存しても、持ち込みを繰り返さず、その後の推移が変わらない", () => {
    stubStorage();
    const random = (seed: number) => vi.spyOn(Math, "random").mockImplementation(mulberry32(seed));
    const start = () => {
      random(3);
      const city = new City(true, "small");
      for (let i = 0; i < 4; i++) city.tick();
      const [first] = ledger(city).businesses.values();
      build(city, "demolish", first.x, first.z);
      build(city, "commercial", first.x, first.z);
      return city;
    };
    const straight = start();
    const saved = start();
    saved.save();
    const reopened = reload();
    reopened.save();
    const track = (city: City) => {
      random(11);
      return Array.from({ length: 12 }, () => {
        city.tick();
        return [reported(city), writeInventory(ledger(city))];
      });
    };
    expect(track(reload())).toEqual(track(straight));
  });

  test("月の途中の開業と廃止は、保存して読み込んでも同じ月報になる", () => {
    stubStorage();
    const city = village();
    build(city, "commercial", 12, 19);
    build(city, "demolish", 12, 19);
    build(city, "commercial", 12, 19);
    build(city, "industrial", 14, 19);
    build(city, "demolish", 14, 19);
    city.save();
    const loaded = reload();
    expect(ledger(loaded)).toEqual(ledger(city));
    loaded.save();
    const again = reload();
    for (const each of [city, loaded, again]) each.tick();
    const { opening, broughtIn, discarded } = reported(city).totals;
    expect([opening, broughtIn, discarded]).toEqual([0, 200, 100]);
    expect(reported(loaded)).toEqual(reported(city));
    expect(reported(again)).toEqual(reported(city));
  });

  test("読めない在庫は、あとから地図と一致しても使わない", () => {
    const store = stubStorage();
    const city = village();
    city.save();
    const stale = {
      version: 1,
      nextId: 2,
      factories: [],
      shops: [1, id(12, 19), 77],
      opened: [],
      closedFactories: [],
      closedShops: [],
    };
    store.write({ ...store.read(), inventory: stale });
    const loaded = reload();
    expect(loaded.inventoryLocked).toBe(true);
    build(loaded, "commercial", 12, 19);
    loaded.save();
    const again = reload();
    expect(again.inventoryLocked).toBe(true);
    again.save();
    expect(reload().inventoryLocked).toBe(true);
    expect(store.read().inventory).toEqual(stale);
  });

  test("次の番号が上限なら読み込み、超えたら元のデータを残して在庫を止める", () => {
    const store = stubStorage();
    village().save();
    const saved = store.read();
    const limit = 2 ** 50;
    store.write({ ...saved, inventory: { ...saved.inventory, nextId: limit } });
    const city = reload();
    expect(ledger(city).nextId).toBe(limit);
    build(city, "commercial", 12, 19);
    expect(stockAt(ledger(city), 12, 19)).toBe(100);
    city.save();
    const { inventory: over } = store.read();
    expect(over.nextId).toBe(limit + 1);
    const stopped = reload();
    expect(stopped.inventoryLocked).toBe(true);
    build(stopped, "commercial", 13, 19);
    stopped.tick();
    stopped.save();
    expect(store.read().inventory).toEqual(over);
  });

  test("知らない版は元のまま書き戻し、街は続けて遊べる", () => {
    const store = stubStorage();
    const city = new City(true, "small");
    city.save();
    const foreign = { version: 3, items: { 未知: [1, null, "x"] } };
    store.write({ ...store.read(), inventory: foreign });
    const loaded = reload();
    expect(loaded.inventoryLocked).toBe(true);
    const { month: before } = loaded.engine.state;
    build(loaded, "commercial", 0, 0);
    build(loaded, "demolish", 0, 0);
    loaded.tick();
    expect(loaded.engine.state.month).toBe(before + 1);
    expect(loaded.stockReport).toBeNull();
    expect(loaded.save()).toBe(true);
    expect(JSON.stringify(store.read().inventory)).toBe(JSON.stringify(foreign));
  });

  test("壊れた在庫は初期化せず、元のデータを残す", () => {
    const store = stubStorage();
    const city = village();
    build(city, "commercial", 12, 19);
    build(city, "industrial", 14, 19);
    city.save();
    const saved = store.read();
    const good = saved.inventory;
    const [shop, factory] = [id(12, 19), id(14, 19)];
    expect(good).toEqual({
      version: 2,
      nextId: 3,
      factories: [2, factory, 0],
      shops: [1, shop, 100],
      opened: [1, 2],
      closedFactories: [],
      closedShops: [],
      transit: [],
    });
    const broken: [string, unknown][] = [
      ["null", null],
      ["配列", []],
      ["文字列", "在庫"],
      ["版がない", { ...good, version: undefined }],
      ["次の番号がない", { ...good, nextId: undefined }],
      ["次の番号が既存の番号以下", { ...good, nextId: 2 }],
      ["一覧がない", { ...good, shops: undefined }],
      ["項目が足りない", { ...good, shops: [1, shop] }],
      ["番号が0", { ...good, shops: [0, shop, 100] }],
      ["番号が小数", { ...good, shops: [1.5, shop, 100] }],
      ["番号の重複", { ...good, shops: [2, shop, 100] }],
      ["場所の重複", { ...good, nextId: 4, shops: [1, shop, 100, 3, shop, 100] }],
      ["場所が負", { ...good, shops: [1, -1, 100] }],
      ["場所が範囲外", { ...good, shops: [1, N * N, 100] }],
      ["在庫が負", { ...good, shops: [1, shop, -1] }],
      ["在庫が小数", { ...good, shops: [1, shop, 0.5] }],
      ["在庫が文字列", { ...good, shops: [1, shop, "100"] }],
      ["在庫がnull", { ...good, shops: [1, shop, null] }],
      ["在庫が大きすぎる", { ...good, shops: [1, shop, 2 ** 53] }],
      ["用途の不一致", { ...good, shops: [2, factory, 0], factories: [1, shop, 100] }],
      ["空き地の事業所", { ...good, nextId: 4, shops: [1, shop, 100, 3, 0, 100] }],
      ["事業所の不足", { ...good, factories: [] }],
      ["次の番号が大きすぎる", { ...good, nextId: Number.MAX_SAFE_INTEGER }],
      ["開業の記録がない", { ...good, opened: undefined }],
      ["開業の記録の番号がない", { ...good, opened: [1, 2, 9] }],
      ["開業の記録の重複", { ...good, opened: [1, 1] }],
      ["廃止の記録がない", { ...good, closedShops: undefined }],
      ["廃止した番号が営業中", { ...good, closedShops: [1, shop, 100] }],
      ["廃止した在庫が負", { ...good, nextId: 4, closedShops: [3, shop, -1] }],
      ["輸送中の一覧がない", { ...good, transit: undefined }],
      ["輸送中の項目が足りない", { ...good, transit: [2, 1] }],
      ["輸送中の工場の番号が0", { ...good, transit: [0, 1, 5] }],
      ["輸送中の店の番号が0", { ...good, transit: [2, 0, 5] }],
      ["輸送中の番号が負", { ...good, transit: [2, -1, 5] }],
      ["輸送中の番号が小数", { ...good, transit: [2, 0.5, 5] }],
      ["輸送中の番号が次の番号以上", { ...good, transit: [2, 3, 5] }],
      ["輸送中の工場の番号が次の番号以上", { ...good, transit: [3, 1, 5] }],
      ["輸送中の番号が同じ", { ...good, nextId: 9, transit: [8, 8, 5] }],
      ["輸送中の個数が0", { ...good, transit: [2, 1, 0] }],
      ["輸送中の個数が負", { ...good, transit: [2, 1, -5] }],
      ["輸送中の個数が小数", { ...good, transit: [2, 1, 0.5] }],
      ["輸送中の個数が大きすぎる", { ...good, transit: [2, 1, 2 ** 53] }],
      ["輸送中の個数が文字列", { ...good, transit: [2, 1, "5"] }],
      ["輸送中の組の重複", { ...good, nextId: 9, transit: [2, 1, 5, 2, 8, 5, 2, 1, 5] }],
      ["輸送中の工場と店が逆", { ...good, transit: [1, 2, 5] }],
      ["輸送中の工場が営業中の店", { ...good, nextId: 9, transit: [1, 8, 5] }],
      ["輸送中の店が営業中の工場", { ...good, nextId: 9, transit: [8, 2, 5] }],
      [
        "輸送中の工場が、廃止した店",
        { ...good, nextId: 9, closedShops: [3, 0, 5], transit: [3, 1, 5] },
      ],
      [
        "輸送中の店が、廃止した工場",
        { ...good, nextId: 9, closedFactories: [3, 0, 5], transit: [2, 3, 5] },
      ],
    ];
    for (const [name, inventory] of broken) {
      store.write({ ...saved, inventory });
      const before = store.read().inventory;
      const loaded = reload();
      expect(loaded.inventoryLocked, name).toBe(true);
      loaded.tick();
      loaded.save();
      expect(store.read().inventory, name).toEqual(before);
      expect(reload().inventoryLocked, name).toBe(true);
    }
    store.write(saved);
    // 保存では工場と商店を分けるため、読み込むと番号の昇順に戻す。
    expect([...ledger(reload()).businesses.keys()]).toEqual([1, 2]);

    // 件数が合っていても、同じ場所を2回書いたデータは読まない。
    build(city, "commercial", 13, 19);
    city.save();
    const twice = store.read();
    expect(twice.inventory.shops).toEqual([1, shop, 100, 3, shop + 1, 100]);
    twice.inventory.shops[4] = shop;
    store.write(twice);
    expect(reload().inventoryLocked).toBe(true);
  });

  test("在庫と輸送中の合計が、遊んで届かないほど大きければ読まない", () => {
    const store = stubStorage();
    const city = village();
    build(city, "commercial", 12, 19);
    build(city, "industrial", 14, 19);
    city.save();
    const saved = store.read();
    // 8は、以前になくなった工場。7個は廃止を記録中の店の在庫。
    const load = (excess: number) => {
      const inventory = {
        ...saved.inventory,
        nextId: 9,
        opened: [],
        factories: [2, id(14, 19), 2 ** 33],
        shops: [1, id(12, 19), 2],
        closedShops: [3, 0, 7],
        transit: [8, 1, 2 ** 33 - 9 + excess],
      };
      store.write({ ...saved, inventory });
      return reload();
    };
    expect(load(1).inventoryLocked).toBe(true);
    const loaded = load(0);
    expect(loaded.inventoryLocked).toBe(false);
    const people = loaded.engine.state.population;
    checkBooks(reportedAfterTick(loaded), people);
    loaded.save();
    expect(reload().inventoryLocked).toBe(false);
  });

  test("版1は輸送中なしとして読み、在庫を変えない", () => {
    const store = stubStorage();
    const city = village();
    build(city, "commercial", 12, 19);
    build(city, "industrial", 14, 19);
    city.save();
    const saved = store.read();
    const { transit: _, ...old } = saved.inventory;
    store.write({
      ...saved,
      inventory: { ...old, version: 1, factories: [2, id(14, 19), 70], shops: [1, id(12, 19), 33] },
    });
    const loaded = reload();
    expect([stockAt(ledger(loaded), 12, 19), stockAt(ledger(loaded), 14, 19)]).toEqual([33, 70]);
    expect(ledger(loaded).transit).toEqual([]);
    loaded.save();
    expect(store.read().inventory).toMatchObject({ version: 2, transit: [] });
  });

  test("輸送中の一覧は、なくなった事業所の番号も残し、工場、店の番号順に読む", () => {
    const store = stubStorage();
    const city = village();
    build(city, "commercial", 12, 19);
    build(city, "industrial", 14, 19);
    build(city, "commercial", 16, 19);
    build(city, "demolish", 16, 19);
    city.save();
    const saved = store.read();
    // 3は廃止を記録中の店。4と5は、以前になくなった事業所。
    saved.inventory.nextId = 6;
    saved.inventory.transit = [4, 5, 9, 2, 3, 8, 4, 1, 7, 2, 1, 6];
    store.write(saved);
    const loaded = reload();
    expect(ledger(loaded).transit).toEqual([
      { factory: 2, shop: 1, amount: 6 },
      { factory: 2, shop: 3, amount: 8 },
      { factory: 4, shop: 1, amount: 7 },
      { factory: 4, shop: 5, amount: 9 },
    ]);
    loaded.save();
    expect(store.read().inventory.transit).toEqual([2, 1, 6, 2, 3, 8, 4, 1, 7, 4, 5, 9]);
    const { carried, arrived, returned, lost } = reportedAfterTick(loaded).totals;
    expect([carried, arrived, returned, lost]).toEqual([30, 13, 8, 9]);
  });

  test("256マスを事業所で埋めても、ブラウザの保存上限の半分に収まる", () => {
    const n = 256;
    const map = Array.from({ length: n }, () => Array<number>(n).fill(T.INDUSTRIAL_L4));
    const inventory = createInventory(map);
    inventory.nextId += 1e6;
    const most = businessSpec(T.INDUSTRIAL_L4)?.storage ?? 0;
    for (const business of inventory.businesses.values()) business.stock = most;
    // 保存先は1サイトあたり約500万文字。
    expect(JSON.stringify(writeInventory(inventory)).length).toBeLessThan(2_500_000);
    expect(most).toBe(550 * INVENTORY_MODEL.factory.perJob * INVENTORY_MODEL.factory.storageMonths);
  });
});

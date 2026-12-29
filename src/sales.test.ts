// 売れ行きを税収と店の成長に反映する計算（⑥-3）。
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import {
  BUILDING_SIZES,
  DISASTER_BALANCE,
  GROWTH_BALANCE,
  TAX_REVENUE,
  TileType as T,
} from "./constants";
import { GameEngine, type SalesFactors } from "./engine";
import {
  closeMonth,
  createInventory,
  runMonth,
  salesFactors,
  supplyRate,
  type Inventory,
} from "./inventory";
import { mulberry32, type RNG } from "./rng";

const KEY = "easy-cities-3d-v2";
const N = 64;
const id = (x: number, z: number) => z * N + x;
const isShop = (tile: number) => tile >= T.COMMERCIAL_L1 && tile <= T.COMMERCIAL_L4;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ledger = (city: City): Inventory => {
  const { inventory } = city.engine;
  if (!inventory) throw new Error("在庫が止まっています");
  return inventory;
};
const businessAt = (city: City, x: number, z: number) => {
  const inventory = ledger(city);
  const business = inventory.businesses.get(inventory.at.get(id(x, z)) ?? 0);
  if (!business) throw new Error(`事業所がありません ${x},${z}`);
  return business;
};
const rowAt = (city: City, x: number, z: number) => {
  const row = city.stockReport?.rows.get(businessAt(city, x, z).id);
  if (!row) throw new Error("月報に行がありません");
  return row;
};
type Mode = "commercial" | "industrial" | "demolish" | "road";
function build(city: City, mode: Mode, x: number, z: number) {
  city.engine.state.buildMode = mode;
  expect(city.engine.build(x, z)).toBe(true);
}
/** City が渡す補正を差し替える。undefined を返せば、導入前と同じ計算になる。 */
function adjust(city: City, change: (given?: SalesFactors) => SalesFactors | undefined) {
  let factors: SalesFactors | undefined;
  Object.defineProperty(city.engine, "salesFactors", {
    get: () => factors,
    set: (given?: SalesFactors) => (factors = change(given)),
  });
  return city;
}
const ignore = (city: City) => adjust(city, () => undefined);

/** z=20 の幹線に、西から住宅60人、工場、近い店、橋、遠い店、住宅60人が並ぶ街。災害はない。 */
const FACTORY = [12, 19] as const;
const NEAR = [14, 19] as const;
const FAR = [33, 19] as const;
const BRIDGE = [22, 20] as const;
function twoBanks() {
  const city = new City(false, "small");
  const { state } = city.engine;
  state.settings.disastersEnabled = false;
  city.autoStreets = false;
  state.map[20].fill(T.ROAD, 5, 41);
  state.map[21].fill(T.RESIDENTIAL_L1, 5, 11);
  state.map[21].fill(T.RESIDENTIAL_L1, 30, 36);
  city.engine.calculatePopulation();
  build(city, "industrial", ...FACTORY);
  build(city, "commercial", ...NEAR);
  build(city, "commercial", ...FAR);
  // 店も住宅も育たない値。
  vi.spyOn(Math, "random").mockReturnValue(0.99);
  return city;
}
/** 遠い店が月に売れる50個のうち、在庫の分だけを売る街。 */
function short(stock: number) {
  const city = twoBanks();
  build(city, "demolish", ...FACTORY);
  businessAt(city, ...FAR).stock = stock;
  return city;
}

describe("供給率", () => {
  test("販売を、販売と欠品の合計で割る。どちらも0なら1とする", () => {
    expect(supplyRate({ sold: 60, lackOfStock: 40 })).toBe(0.6);
    expect(supplyRate({ sold: 0, lackOfStock: 5 })).toBe(0);
    expect(supplyRate({ sold: 7, lackOfStock: 0 })).toBe(1);
    expect(supplyRate({ sold: 0, lackOfStock: 0 })).toBe(1);
  });

  test("店の広さと人手が足りない分は含めず、客が来ない店は成長だけを0にする", () => {
    const map = Array.from({ length: N }, () => Array<number>(N).fill(T.EMPTY));
    map[10].fill(T.ROAD, 2, 9);
    map[10].fill(T.ROAD, 40, 50);
    map[11].fill(T.RESIDENTIAL_L1, 2, 9); // 70人
    map[9][4] = T.COMMERCIAL_L1;
    map[9][45] = T.COMMERCIAL_L1; // 住民のいない場所
    map[9][48] = T.INDUSTRIAL_L1;
    const run = (workers: number, stock: number) => {
      const inventory = createInventory(map);
      const [shop] = inventory.businesses.values();
      shop.stock = stock;
      const flows = [{ job: id(4, 10), workers }];
      const report = runMonth(inventory, { map, flows, month: 1 });
      const { tax, growth } = salesFactors(inventory, report);
      return { row: report.rows.get(shop.id), tax, growth };
    };
    // 需要70個のうち、広さ20個と人手10個の分を除いた40個が、来て買えるはずだった客。
    const { row, tax, growth } = run(4, 24);
    expect(row).toMatchObject({ lackOfShops: 20, lackOfStaff: 10, sold: 24, lackOfStock: 16 });
    expect([tax[id(4, 9)], growth[id(4, 9)]]).toEqual([0.6, 0.6]);
    // 客のいない店は、税を減らさず、育てない。
    expect([tax[id(45, 9)], growth[id(45, 9)]]).toEqual([1, 0]);
    // 工場とほかのマスには掛けない。
    expect([tax[id(48, 9)], growth[id(48, 9)]]).toEqual([1, 1]);
    expect(Array.from(tax).filter((rate) => rate !== 1)).toHaveLength(1);
    expect(Array.from(growth).filter((rate) => rate !== 1)).toHaveLength(2);
    // 客が来て働き手がいない店は、在庫がなくても、税も成長も変えない。
    const idle = run(0, 0);
    expect(idle.row).toMatchObject({ demand: 70, lackOfStaff: 50, sold: 0, lackOfStock: 0 });
    expect([idle.tax[id(4, 9)], idle.growth[id(4, 9)]]).toEqual([1, 1]);
  });

  test("その月の計算の前に廃止した店の行は使わない", () => {
    const city = short(0);
    const inventory = ledger(city);
    city.tick();
    expect(city.engine.salesFactors?.tax[id(...FAR)]).toBe(0);
    build(city, "demolish", ...FAR);
    const report = runMonth(inventory, { map: city.engine.state.map, flows: [], month: 2 });
    expect(salesFactors(inventory, report).tax[id(...FAR)]).toBe(1);
    expect(closeMonth(inventory, report).totals.demand).toBeGreaterThan(0);
  });
});

/** 何もない街。補正を直接渡して、税と成長の計算だけを確かめる。 */
function field(rng: RNG = () => 0.99, disastersEnabled = false) {
  const engine = new GameEngine(
    {
      difficulty: "normal",
      mapSize: "small",
      disastersEnabled,
      pollutionEnabled: false,
      slumEnabled: false,
    },
    rng,
  );
  for (const row of engine.state.map) row.fill(T.EMPTY);
  return engine;
}
const ones = () => new Float64Array(N * N).fill(1);
/** マスごとの供給率。書かないマスは1。 */
function factors(rates: Record<number, number>): SalesFactors {
  const [tax, growth] = [ones(), ones()];
  for (const [at, rate] of Object.entries(rates)) tax[Number(at)] = growth[Number(at)] = rate;
  return { tax, growth };
}

describe("税収", () => {
  /** 競技場と空港の圏内、競技場だけの圏内、圏外の店。 */
  const SHOPS = [
    { x: 20, z: 20, tile: T.COMMERCIAL_L1, near: 2 },
    { x: 10, z: 12, tile: T.COMMERCIAL_L3, near: 1.5 },
    { x: 60, z: 2, tile: T.COMMERCIAL_L2, near: 1 },
  ];
  function resort(rates?: Record<number, number>) {
    const engine = field();
    const { state } = engine;
    for (const { x, z, tile } of SHOPS) state.map[z][x] = tile;
    const lot = (type: T, x: number, z: number, width: number, height: number) => {
      for (let j = z; j < z + height; j++) state.map[j].fill(type, x, x + width);
    };
    const stadium = BUILDING_SIZES[T.LANDMARK_STADIUM];
    const airport = BUILDING_SIZES[T.LANDMARK_AIRPORT];
    lot(T.LANDMARK_STADIUM, 12, 16, stadium.width, stadium.height);
    lot(T.LANDMARK_AIRPORT, 36, 30, airport.width, airport.height);
    state.map[40].fill(T.RESIDENTIAL_L3, 5, 9);
    Object.assign(state, { educationLevel: 95, tourismLevel: 30, internationalLevel: 20 });
    if (rates) engine.salesFactors = factors(rates);
    engine.monthlyUpdate();
    return engine;
  }

  test("販売60、欠品40の店は、基礎額も、観光と競技場・空港の上乗せも6割になる", () => {
    for (const { x, z, tile, near } of SHOPS) {
      const full = resort();
      const { state, lostSalesTax } = resort({ [id(x, z)]: 0.6 });
      const { revenuePenalty, educationLevel, tourismLevel, internationalLevel } = state;
      expect(educationLevel).toBeGreaterThan(60);
      expect(revenuePenalty).toBeLessThan(1);
      const education = 1.15 + (educationLevel - 60) * 0.0025;
      const visitors = (tourismLevel + internationalLevel) * 0.005;
      expect(visitors).toBeGreaterThan(0);
      const due = TAX_REVENUE[tile] * (revenuePenalty * education + visitors + (near - 1));
      const paid = state.lastReport.revenue;
      expect(full.state.lastReport.revenue - paid).toBeCloseTo(due * 0.4, 8);
      expect(lostSalesTax).toBeCloseTo(due * 0.4, 8);
      // 何も売れなければ、その店の分がすべてなくなる。
      const none = resort({ [id(x, z)]: 0 });
      expect(paid - none.state.lastReport.revenue).toBeCloseTo(due * 0.6, 8);
    }
  });

  test("すべての供給率が1なら、補正を渡さないときと端数まで同じになる", () => {
    const [before, after] = [resort(), resort({})];
    expect(after.state.lastReport).toEqual(before.state.lastReport);
    expect(after.state.money).toBe(before.state.money);
    expect(after.lostSalesTax).toBe(0);
    expect(before.lostSalesTax).toBe(0);
  });

  test("商業地でなくなったマスの供給率を数えない", () => {
    const rates = { [id(5, 40)]: 0, [id(0, 0)]: 0, [id(12, 16)]: 0 };
    const [before, after] = [resort(), resort(rates)];
    expect(after.state.lastReport).toEqual(before.state.lastReport);
    expect(after.lostSalesTax).toBe(0);
  });

  test("その月に焼失、降格、成長した店は、決算のときの姿の税額に供給率を掛ける", () => {
    const at = { x: 32, z: 32 };
    const { destroyThreshold } = DISASTER_BALANCE.fire;
    const after = (change: (engine: GameEngine) => void, rate?: number) => {
      const engine = field(() => 0.2, true);
      const { state } = engine;
      state.map[at.z][at.x] = T.COMMERCIAL_L2;
      if (rate !== undefined) engine.salesFactors = factors({ [id(at.x, at.z)]: rate });
      change(engine);
      engine.grow();
      engine.monthlyUpdate();
      const { revenue } = state.lastReport;
      return { tile: state.map[at.z][at.x], revenue, lost: engine.lostSalesTax };
    };
    const burn = ({ state }: GameEngine) => (state.fireMap[at.z][at.x] = destroyThreshold);
    const infect = ({ state }: GameEngine) => (state.diseaseMap[at.z][at.x] = 10);
    const rise = (engine: GameEngine) => {
      const { state } = engine;
      state.powerGrid[at.z][at.x] = state.waterGrid[at.z][at.x] = true;
      state.commercialDemand = 50;
      engine.setGrowthRate(1);
    };
    for (const [change, tile] of [
      [burn, T.EMPTY],
      [infect, T.COMMERCIAL_L1],
      [rise, T.COMMERCIAL_L3],
    ] as const) {
      const [full, part] = [after(change), after(change, 0.75)];
      expect([full.tile, part.tile]).toEqual([tile, tile]);
      expect(full.revenue > 0).toBe(tile !== T.EMPTY);
      expect(part.revenue).toBeCloseTo(full.revenue * 0.75, 8);
      expect(part.lost).toBeCloseTo(full.revenue * 0.25, 8);
    }
  });
});

describe("店の成長", () => {
  /** 地図の中央の店。補正のないとき、月に p の確率でレベルが上がる。 */
  const p = GROWTH_BALANCE.upgradeFactor;
  const upgraded = (roll: number, given?: SalesFactors) => {
    let rolls = 0;
    const engine = field(() => (rolls++, roll));
    const { state } = engine;
    state.map[32][32] = T.COMMERCIAL_L1;
    state.powerGrid[32][32] = state.waterGrid[32][32] = true;
    state.growthPenalty = 1;
    state.commercialDemand = 50;
    engine.setGrowthRate(1);
    engine.canDevelop = () => false; // 隣に家を建てない
    engine.salesFactors = given;
    engine.grow();
    // 確率が0でも、乱数は同じ回数だけ引く。
    expect(rolls).toBe(1);
    return state.map[32][32] === T.COMMERCIAL_L2;
  };
  const [below, above] = [1 - 1e-9, 1 + 1e-9];

  test("供給率0.6の店は、レベルが上がる確率が6割になる", () => {
    expect([upgraded(p * below), upgraded(p * above)]).toEqual([true, false]);
    const most = factors({ [id(32, 32)]: 0.6 });
    expect([upgraded(p * 0.6 * below, most), upgraded(p * 0.6 * above, most)]).toEqual([
      true,
      false,
    ]);
  });

  test("供給率0の店と客が来ない店は上がらず、客が来て働き手がいない店は変わらない", () => {
    const given = (growth: number, tax: number): SalesFactors => {
      const all = { tax: ones(), growth: ones() };
      [all.tax[id(32, 32)], all.growth[id(32, 32)]] = [tax, growth];
      return all;
    };
    expect(upgraded(0)).toBe(true);
    expect(upgraded(0, given(0, 0))).toBe(false);
    expect(upgraded(0, given(0, 1))).toBe(false);
    expect([upgraded(p * below, given(1, 1)), upgraded(p * above, given(1, 1))]).toEqual([
      true,
      false,
    ]);
  });

  test("店の供給率だけを変えても、その月のほかの建物の成長と乱数の回数が変わらない", () => {
    const run = (rate: number) => {
      const random = mulberry32(5);
      let rolls = 0;
      const engine = field(() => (rolls++, random()));
      const { state } = engine;
      const zone = mulberry32(9);
      const tiles = [
        T.EMPTY,
        T.ROAD,
        T.RESIDENTIAL_L1,
        T.COMMERCIAL_L1,
        T.INDUSTRIAL_L1,
        T.OFFICE_L1,
      ];
      for (const row of state.map)
        row.forEach((_, x) => (row[x] = tiles[Math.floor(zone() * tiles.length)]));
      engine.calculatePopulation();
      state.residentialDemand = 60;
      engine.setGrowthRate(2);
      const shops = state.map.flat().map(isShop);
      const all = { tax: ones(), growth: ones() };
      shops.forEach((shop, at) => shop && (all.growth[at] = rate));
      engine.salesFactors = all;
      engine.grow();
      const map = state.map.flat();
      return {
        rolls,
        shops: map.filter((_, at) => shops[at]),
        rest: map.filter((_, at) => !shops[at]),
      };
    };
    const [full, half, none] = [run(1), run(0.5), run(0)];
    const grown = ({ shops }: typeof full) => shops.filter((tile) => tile > T.COMMERCIAL_L1).length;
    expect(grown(full)).toBeGreaterThan(grown(half));
    expect(grown(half)).toBeGreaterThan(0);
    expect(grown(none)).toBe(0);
    for (const other of [half, none]) {
      expect(other.rest).toEqual(full.rest);
      expect(other.rolls).toBe(full.rolls);
    }
  });
});

describe("都市への反映", () => {
  test("その月の供給率を、同じ月の決算に使う。税率を掛け、円単位で持つ", () => {
    const [full, part] = [ignore(short(30)), short(30)];
    for (const city of [full, part]) {
      city.tax = 13;
      city.tick();
    }
    expect(rowAt(part, ...FAR)).toMatchObject({ sold: 30, lackOfStock: 20 });
    const { revenuePenalty, lastReport } = part.engine.state;
    const lost = 45 * 0.4 * revenuePenalty * 1.3;
    expect(part.lostSalesTax).toBe(Math.round(lost));
    expect(part.lostSalesTax).toBeGreaterThan(0);
    const due = full.engine.state.lastReport.revenue;
    expect(Math.abs(lastReport.revenue + (part.lostSalesTax ?? 0) - due)).toBeLessThanOrEqual(1);
    expect(part.engine.state.money).toBeLessThan(full.engine.state.money);
    expect(full.lostSalesTax).toBe(0);
  });

  test("客が来ない店と、働き手のいない店の税は減らない", () => {
    // 店しかない街には客がいない。
    const quiet = twoBanks();
    for (const row of quiet.engine.state.map)
      row.forEach((tile, x) => tile === T.RESIDENTIAL_L1 && (row[x] = T.EMPTY));
    businessAt(quiet, ...FAR).stock = 0;
    quiet.tick();
    expect(rowAt(quiet, ...FAR)).toMatchObject({ demand: 0 });
    // 住民はいるが、通勤できる人がいない。
    const idle = twoBanks();
    const commute = idle.commute.bind(idle);
    idle.commute = (rail) => ({ ...commute(rail), flows: [] });
    businessAt(idle, ...FAR).stock = 0;
    idle.tick();
    expect(rowAt(idle, ...FAR)).toMatchObject({ staffed: 0, lackOfStock: 0 });
    expect(rowAt(idle, ...FAR).demand).toBeGreaterThan(0);
    for (const city of [quiet, idle]) {
      expect(city.lostSalesTax).toBe(0);
      expect(city.engine.salesFactors?.tax[id(...FAR)]).toBe(1);
    }
    expect(quiet.engine.salesFactors?.growth[id(...FAR)]).toBe(0);
    expect(idle.engine.salesFactors?.growth[id(...FAR)]).toBe(1);
  });

  test("店を撤去して建て直した月に、前の店の供給率を使わない", () => {
    const city = short(0);
    city.tick();
    expect(city.engine.salesFactors?.tax[id(...FAR)]).toBe(0);
    expect(city.lostSalesTax).toBeGreaterThan(0);
    build(city, "demolish", ...FAR);
    build(city, "commercial", ...FAR);
    city.tick();
    expect(rowAt(city, ...FAR).sold).toBeGreaterThan(0);
    expect(city.engine.salesFactors?.tax[id(...FAR)]).toBe(1);
    expect(city.engine.salesFactors?.growth[id(...FAR)]).toBe(1);
    expect(city.lostSalesTax).toBe(0);
  });

  test("減収で残高が負になった月に破産し、0ちょうどなら破産しない", () => {
    const { net } = (() => {
      const city = short(0);
      city.tick();
      return city.engine.state.lastReport;
    })();
    expect(net).toBeLessThan(0);
    const after = (money: number, change = (city: City) => city) => {
      const city = change(short(0));
      city.engine.state.money = money;
      city.tick();
      const { state } = city.engine;
      return [state.money, state.gameOver, state.paused];
    };
    expect(after(-net)).toEqual([0, false, false]);
    expect(after(-net - 1)).toEqual([-1, true, true]);
    // 減収がなければ、同じ残高でも破産しない。サンドボックスは減収でも続けられる。
    expect(after(-net - 1, ignore)[1]).toBe(false);
    const sandbox = (city: City) => {
      city.engine.state.settings.sandbox = true;
      return city;
    };
    expect(after(-1_000_000, sandbox)[1]).toBe(false);
  });

  test("工場からの道だけを切ると、店の在庫が尽きてから税収が減り、つなぎ直すと戻る", () => {
    const [city, full] = [twoBanks(), ignore(twoBanks())];
    const month = () => {
      for (const each of [city, full]) each.tick();
      const { sold, lackOfStock, demand, rate } = rowAt(city, ...FAR);
      const [paid, due] = [city, full].map(({ engine }) => engine.state.lastReport.revenue);
      return { sold, lackOfStock, demand, rate, less: due - paid };
    };
    const cross = (mode: Mode) => [city, full].forEach((each) => build(each, mode, ...BRIDGE));
    for (let i = 0; i < 4; i++) expect(month().less).toBe(0);
    const before = month();
    cross("demolish");
    const cut = Array.from({ length: 5 }, month);
    // 客と働き手は変わらない。
    for (const { demand, rate } of cut)
      expect({ demand, rate }).toEqual({ demand: before.demand, rate: before.rate });
    expect(cut[0]).toMatchObject({ lackOfStock: 0, less: 0 });
    expect(cut[4].sold).toBe(0);
    for (const { lackOfStock, less } of cut) expect(less > 0).toBe(lackOfStock > 0);
    cross("road");
    // 出荷した月はまだ届かない。翌月に届いて売れる。
    expect(month().less).toBeGreaterThan(0);
    while (month().lackOfStock) expect(city.engine.state.month).toBeLessThan(20);
    expect(month()).toMatchObject({ lackOfStock: 0, less: 0 });
  });

  test("欠品がなく、どの店にも客が来る初期の街は、導入前と収支が1円も変わらない", () => {
    const run = (change: (city: City) => City) => {
      vi.spyOn(Math, "random").mockImplementation(mulberry32(3));
      const city = change(new City(true, "small"));
      const history = Array.from({ length: 12 }, () => {
        city.tick();
        for (const { kind, demand, lackOfStock } of city.stockReport?.rows.values() ?? [])
          if (kind === "shop") expect([demand > 0, lackOfStock]).toEqual([true, 0]);
        return { ...city.engine.state.lastReport, money: city.engine.state.money };
      });
      return { history, map: city.engine.state.map };
    };
    expect(run((city) => city)).toEqual(run(ignore));
  });

  test("減った税収と確定した税収の合計が、供給率をすべて1とした税収と1円以内で一致する", () => {
    const run = (untaxed: boolean) => {
      vi.spyOn(Math, "random").mockImplementation(mulberry32(3));
      const city = new City(true, "small");
      city.tax = 12;
      const { map } = city.engine.state;
      map.forEach((row, z) =>
        row.forEach((tile, x) => {
          if (tile === T.INDUSTRIAL_L1 || tile === T.INDUSTRIAL_L2) build(city, "demolish", x, z);
        }),
      );
      // 成長は同じに保ち、税だけを満額にする。
      if (untaxed) adjust(city, (given) => given && { ...given, tax: ones() });
      return Array.from({ length: 14 }, () => {
        city.tick();
        return { revenue: city.engine.state.lastReport.revenue, lost: city.lostSalesTax ?? -1 };
      });
    };
    const [full, real] = [run(true), run(false)];
    real.forEach(({ revenue, lost }, i) => {
      expect(Math.abs(revenue + lost - full[i].revenue)).toBeLessThanOrEqual(1);
      expect(full[i].lost).toBe(0);
    });
    expect(real[0].lost).toBe(0);
    expect(real[13].lost).toBeGreaterThan(1000);
  });

  test("在庫データを読めない街では、税収も成長も変えず、減った税収も出さない", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const city = short(0);
    city.tick();
    expect(city.lostSalesTax).toBeGreaterThan(0);
    // 前の月の補正を残さない。
    city.engine.inventory = null;
    city.tick();
    expect(city.engine.salesFactors).toBeUndefined();
    expect(city.lostSalesTax).toBeNull();
    const plain = ignore(short(0));
    for (let i = 0; i < 2; i++) plain.tick();
    expect(city.engine.state.lastReport).toEqual(plain.engine.state.lastReport);
  });

  test("駅・学校・警察の相乗効果がある街も、開き直した後の推移が変わらない", () => {
    const store = stubStorage();
    const city = new City(false, "small");
    const { state } = city.engine;
    state.settings.disastersEnabled = false;
    city.autoStreets = false;
    state.money = 1e9;
    for (let z = 20; z < 44; z += 4) state.map[z].fill(T.ROAD, 10, 50);
    for (let z = 20; z < 44; z += 4) {
      state.map[z + 1].fill(T.RESIDENTIAL_L2, 10, 50);
      for (let x = 10; x < 50; x++) build(city, "commercial", x, z - 1);
    }
    const place = (kind: string, x: number, z: number) => {
      state.buildMode = "infrastructure";
      state.selectedInfrastructure = kind;
      expect(city.engine.build(x, z)).toBe(true);
    };
    place("station", 20, 10);
    place("school", 24, 10);
    place("police", 28, 10);
    build(city, "industrial", 9, 19);
    city.engine.calculatePopulation();
    const next = (from: City, seed: number) => {
      // 設備のない街では店が育つ確率が低いので、乱数を小さくして育つ店を増やす。
      const random = mulberry32(seed);
      vi.spyOn(Math, "random").mockImplementation(() => random() / 200);
      from.tick();
      const { map, money, lastReport } = from.engine.state;
      return { map, money, lastReport, lost: from.lostSalesTax };
    };
    let lost = 0;
    for (let seed = 1; seed < 9; seed++) {
      // 売り切れて育たなくなる前に、店ごとに違う数だけ補充する。
      for (const shop of ledger(city).businesses.values())
        if (shop.kind === "shop") shop.stock = (shop.id * 7) % 51;
      expect(city.save()).toBe(true);
      const reopened = City.load();
      if (!reopened) throw new Error("読み込めません");
      // 減った税収は保存せず、読み込んだ直後は分からない。
      expect(reopened.lostSalesTax).toBeNull();
      const straight = next(city, seed);
      expect(next(reopened, seed)).toEqual(straight);
      lost = straight.lost ?? 0;
    }
    expect(lost).toBeGreaterThan(0);
    expect(city.engine["calculateSynergyBonuses"]().tripleSynergy).toBe(true);
    expect(state.map.flat()).toContain(T.COMMERCIAL_L2);
    // 保存する項目は増えない。
    expect(city.save()).toBe(true);
    expect(Object.keys(store.read()).sort()).toEqual([
      "achievements",
      "autoStreets",
      "budget",
      "history",
      "inventory",
      "level",
      "rail",
      "report",
      "size",
      "state",
      "streetBlocks",
      "tax",
    ]);
    expect(store.read().report).toEqual(state.lastReport);
    expect(Object.keys(state.lastReport)).toEqual(["revenue", "maintenance", "disaster", "net"]);
    expect(JSON.stringify(store.read())).not.toMatch(/sales|lost/i);
  });
});

function stubStorage() {
  let text: string | null = null;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === KEY ? text : null),
    setItem: (_: string, next: string) => (text = next),
  });
  return { read: () => JSON.parse(text ?? "null") };
}

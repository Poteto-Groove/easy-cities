import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import type { CommuteFlow } from "./commute";
import { POPULATION_TABLE, TileType as T } from "./constants";
import { runDelivery } from "./delivery";
import {
  closeBusiness,
  closeMonth,
  createInventory,
  runMonth,
  type BusinessMonth,
  type Inventory,
} from "./inventory";
import {
  monthText,
  targetAt,
  viewBusiness,
  viewCity,
  viewCityDelivery,
  viewDelivery,
  type StockRow,
  type StockSource,
} from "./inventory-view";
import { mulberry32 } from "./rng";

const KEY = "easy-cities-3d-v2";
const N = 64;
const blank = () => Array.from({ length: N }, () => Array<number>(N).fill(T.EMPTY));
const amounts = (rows: readonly StockRow[] = []): Record<string, number> =>
  Object.fromEntries(rows.map(({ label, amount }) => [label, amount]));

/** 仕様3章の例。工場 Lv.1（10,11）と商店 Lv.1（10,9）が、同じマスの道路（10,10）に接する。 */
function example(homes: number) {
  const map = blank();
  map[10].fill(T.ROAD, 8, 24);
  map[11][10] = T.INDUSTRIAL_L1;
  map[9][10] = T.COMMERCIAL_L1;
  const each = POPULATION_TABLE[T.RESIDENTIAL_L1];
  for (let i = 0; i < homes / each; i++) map[9][11 + i] = T.RESIDENTIAL_L1;
  const job = 10 * N + 10;
  const inventory = createInventory(map);
  const source: StockSource = { map, inventory, report: null };
  const step = (month: number, workers = 8) => {
    const flows: CommuteFlow[] = [{ home: job, job, workers, riders: 0, time: 1 }];
    source.report = closeMonth(inventory, runMonth(inventory, { map, flows, month }));
  };
  const at = (z: number) => {
    const target = targetAt(source, 10, z);
    return target && viewBusiness(source, target);
  };
  return { map, inventory, source, step, factory: () => at(11), shop: () => at(9) };
}
function ledger(city: City): Inventory {
  const { inventory } = city.engine;
  if (!inventory) throw new Error("在庫が止まっています");
  return inventory;
}
const sourceOf = ({ engine, stockReport, lostSalesTax }: City): StockSource => ({
  map: engine.state.map,
  inventory: engine.inventory,
  report: stockReport,
  lostTax: lostSalesTax,
});
function stubStorage(raw?: string) {
  const items = new Map<string, string>(raw === undefined ? [] : [[KEY, raw]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
  });
  return items;
}
function load(): City {
  const city = City.load();
  if (!city) throw new Error("都市を読めません");
  return city;
}
/** 在庫だけを差し替えた保存データ。 */
function savedWith(inventory: unknown): string {
  const items = stubStorage();
  expect(new City(true, "small").save()).toBe(true);
  return JSON.stringify({ ...JSON.parse(items.get(KEY) ?? ""), inventory });
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("月の表示は、日付と同じく2026年1月から数える", () => {
  expect([0, 1, 12, 13].map(monthText)).toEqual([
    "2026年 1月",
    "2026年 1月",
    "2026年 12月",
    "2027年 1月",
  ]);
});

describe("確認欄", () => {
  test("月報がない間は在庫だけを示し、月次更新の後に前月の結果を示す", () => {
    const { step, factory, shop } = example(30);
    expect(factory()).toEqual({
      name: "工場　Lv. 1",
      stock: { amount: 0, storage: 900 },
      last: null,
    });
    expect(shop()).toEqual({
      name: "商店　Lv. 1",
      stock: { amount: 100, storage: 100 },
      last: null,
    });
    step(1);
    expect(factory()?.stock?.amount).toBe(60);
    expect(factory()?.last).toMatchObject({ month: "2026年 1月", rate: 40 });
    expect(amounts(factory()?.last?.rows)).toEqual({ 生産: 60 });
    expect(shop()?.stock?.amount).toBe(80);
    expect(shop()?.last?.rate).toBe(40);
    expect(amounts(shop()?.last?.rows)).toEqual({
      需要: 30,
      販売: 20,
      買えなかった: 10,
      うち店が足りない: 0,
      うち人手不足: 10,
      うち欠品: 0,
    });
  });

  test("売り切れた後の欠品と、需要70個のときの理由を分ける", () => {
    const few = example(30);
    for (let month = 1; month <= 6; month++) few.step(month);
    expect(few.shop()?.stock?.amount).toBe(0);
    expect(amounts(few.shop()?.last?.rows)).toMatchObject({
      販売: 0,
      うち人手不足: 10,
      うち欠品: 20,
    });
    const many = example(70);
    many.step(1);
    expect(amounts(many.shop()?.last?.rows)).toEqual({
      需要: 70,
      販売: 20,
      買えなかった: 50,
      うち店が足りない: 20,
      うち人手不足: 30,
      うち欠品: 0,
    });
  });

  test("工場の停止理由は、人手不足と満庫を区別する", () => {
    const { inventory, step, factory } = example(30);
    const business = [...inventory.businesses.values()].find(({ kind }) => kind === "factory");
    if (!business) throw new Error("工場がありません");
    const note = (stock: number, workers: number) => {
      business.stock = stock;
      step(1, workers);
      return [factory()?.last?.note, factory()?.last?.rows[0].amount];
    };
    expect(note(0, 20)).toEqual(["稼働中", 150]);
    expect(note(0, 8)).toEqual(["稼働中。働き手が増えると、生産も増えます", 60]);
    expect(note(870, 8)).toEqual([expect.stringMatching(/^月の途中で満庫/), 30]);
    expect(note(900, 8)).toEqual([expect.stringMatching(/^満庫で停止/), 0]);
    expect(note(0, 0)).toEqual([expect.stringMatching(/^人手不足で停止/), 0]);
    // 満庫でも、働き手が来ていなければ人手不足。在庫と上限は別に見える。
    expect(note(900, 0)).toEqual([expect.stringMatching(/^人手不足で停止/), 0]);
  });

  test("稼働率は切り捨て、計算の誤差で1%少なくしない", () => {
    const { map, step, factory } = example(0);
    // 工場15＋商店5に業務80を足し、求人を100にする。
    map[12][10] = T.OFFICE_L2;
    const rates = [0, 1, 29, 57, 58, 99, 100, 130].map((workers) => {
      step(1, workers);
      return factory()?.last?.rate;
    });
    expect(rates).toEqual([0, 1, 29, 57, 58, 99, 100, 100]);
  });

  test("成長と降格では開いたままにし、段階と上限を合わせる", () => {
    const { map, source, step, shop, factory } = example(30);
    const target = targetAt(source, 10, 11);
    map[11][10] = T.INDUSTRIAL_L2;
    expect(target && viewBusiness(source, target)).toMatchObject({ name: "工場　Lv. 2" });
    map[9][10] = T.COMMERCIAL_L4;
    const storage = shop()?.stock?.storage ?? 0;
    expect(shop()).toMatchObject({ name: "商店　Lv. 4", stock: { amount: 100 } });
    expect(storage).toBeGreaterThan(100);
    // 上限を超えた在庫も、そのまま見せる。
    for (const business of source.inventory?.businesses.values() ?? []) business.stock = 2000;
    map[11][10] = T.INDUSTRIAL_L1;
    step(1);
    expect(factory()?.stock).toEqual({ amount: 2000, storage: 900 });
    expect(factory()?.last?.note).toMatch(/^満庫/);
  });

  test("撤去と、同じ月に同じ場所へ建て直した別の店では、閉じる", () => {
    const city = new City(true, "small");
    const [shop] = [...ledger(city).businesses.values()].filter(({ kind }) => kind === "shop");
    const { x, z } = shop;
    const target = targetAt(sourceOf(city), x, z);
    if (!target) throw new Error("商店がありません");
    city.tick();
    expect(viewBusiness(sourceOf(city), target)?.last).not.toBeNull();
    const { state } = city.engine;
    state.buildMode = "demolish";
    expect(city.engine.build(x, z)).toBe(true);
    expect(viewBusiness(sourceOf(city), target)).toBeNull();
    expect(targetAt(sourceOf(city), x, z)).toBeNull();
    state.buildMode = "commercial";
    expect(city.engine.build(x, z)).toBe(true);
    expect(viewBusiness(sourceOf(city), target)).toBeNull();
    // 新しい店は前月の月報にないため、次の更新を待つ。
    const next = targetAt(sourceOf(city), x, z);
    expect(next && viewBusiness(sourceOf(city), next)).toMatchObject({ last: null });
  });

  test("焼失と、空き地への降格でも閉じる", () => {
    const city = new City(true, "small");
    const { engine } = city;
    const [fired, fallen] = [...ledger(city).businesses.values()].filter(
      ({ x, z }) => engine.state.map[z][x] % 10 === 1,
    );
    const targets = [fired, fallen].map(({ x, z }) => {
      const target = targetAt(sourceOf(city), x, z);
      if (!target) throw new Error("事業所がありません");
      return target;
    });
    // 消火に失敗し続けた火と、広がりきった病気を、同じ月に置く。
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    engine.state.fireMap[fired.z][fired.x] = 11;
    engine.state.diseaseMap[fallen.z][fallen.x] = 11;
    city.tick();
    for (const [i, { x, z }] of [fired, fallen].entries()) {
      expect(engine.state.map[z][x]).toBe(T.EMPTY);
      expect(viewBusiness(sourceOf(city), targets[i])).toBeNull();
    }
  });

  test("工場と商店のほかは選べない", () => {
    const { map, source } = example(30);
    map[11][12] = T.OFFICE_L1;
    map[11][13] = T.STATION;
    for (const [x, z] of [
      [11, 9],
      [8, 10],
      [12, 11],
      [13, 11],
      [0, 0],
      [-1, 5],
      [5, N],
    ])
      expect(targetAt(source, x, z)).toBeNull();
  });
});

describe("商店の税収（満額に対して）", () => {
  const SHORT = "欠品した分だけ税が減り、店が育ちにくくなります";
  const QUIET = "客が来ないため、店は育ちません。近くに住宅を増やしましょう";
  /** 前月の結果だけを書き換えた商店。 */
  function shown(change: Partial<BusinessMonth>, tile: number = T.COMMERCIAL_L1) {
    const { map, source, step } = example(30);
    step(1);
    map[9][10] = tile;
    const target = targetAt(source, 10, 9);
    const row = source.report?.rows.get(target?.id ?? 0);
    if (!target || !row) throw new Error("商店がありません");
    Object.assign(row, change);
    return viewBusiness(source, target)?.last?.tax;
  }

  test("供給率を1%単位に切り捨て、1個でも売れれば1%以上とする", () => {
    const percent = (sold: number, lackOfStock: number) =>
      shown({ demand: sold + lackOfStock, sold, lackOfStock });
    expect(percent(999, 1)).toEqual({ percent: 99, note: SHORT });
    expect(percent(4, 996)).toEqual({ percent: 1, note: SHORT });
    expect(percent(0, 20)).toEqual({ percent: 0, note: SHORT });
    expect(percent(20, 0)).toEqual({ percent: 100, note: "" });
    expect(percent(60, 40)).toEqual({ percent: 60, note: SHORT });
    // 割り切れる割合は、計算の誤差で1%少なくならない。
    for (let sold = 1; sold < 100; sold++) expect(percent(sold, 100 - sold)?.percent).toBe(sold);
  });

  test("客が来ない店は100%のまま、育たないことを伝える。広さと人手が足りない分は減らさない", () => {
    expect(shown({ demand: 0, sold: 0, lackOfStaff: 0 })).toEqual({ percent: 100, note: QUIET });
    expect(shown({ demand: 70, sold: 0, lackOfShops: 20, lackOfStaff: 50 })).toEqual({
      percent: 100,
      note: "",
    });
  });

  test("最大レベルの店には、成長の説明を出さない", () => {
    const short = { demand: 100, sold: 60, lackOfStock: 40 };
    const quiet = { demand: 0, sold: 0, lackOfStaff: 0 };
    expect(shown(short, T.COMMERCIAL_L3)?.note).toBe(SHORT);
    expect(shown(short, T.COMMERCIAL_L4)?.note).toBe("欠品した分だけ税が減ります");
    expect(shown(quiet, T.COMMERCIAL_L4)?.note).toBe("客が来ません。近くに住宅を増やしましょう");
  });

  test("道路のない店には、住宅ではなく道路を勧める。道路は月の計算をしたときの有無で決める", () => {
    const { map, source, step, shop } = example(30);
    step(1);
    expect(shop()?.last?.tax?.note).toBe("");
    map[10].fill(T.EMPTY, 8, 24);
    expect(shop()?.last?.tax?.note).toBe("");
    // 道路がなければ、通勤の流れもない。
    source.report = closeMonth(
      source.inventory ?? createInventory(map),
      runMonth(source.inventory ?? createInventory(map), { map, flows: [], month: 2 }),
    );
    expect(shop()?.last?.tax).toEqual({
      percent: 100,
      note: "道路がなく、客が来ないため、店は育ちません。店の近くまで道路を通しましょう",
    });
    map[9][10] = T.COMMERCIAL_L4;
    expect(shop()?.last?.tax?.note).toBe(
      "道路がなく、客が来ません。店の近くまで道路を通しましょう",
    );
  });

  test("工場と、月報のない間は出さない", () => {
    const { step, shop, factory } = example(30);
    expect(shop()?.last).toBeNull();
    step(1);
    expect(factory()?.last?.tax).toBeNull();
    expect(shop()?.last?.tax).toEqual({ percent: 100, note: "" });
  });
});

describe("配送の確認欄", () => {
  /** z=10 の幹線に、工場(4,9)、手前の店(8,11)、橋(14,10)の先の店(20,11)が並ぶ。 */
  function street(stock: number, orders: readonly [near: number, far: number] = [60, 40]) {
    const map = blank();
    map[10].fill(T.ROAD, 2, 24);
    map[9][4] = T.INDUSTRIAL_L1;
    map[11][8] = map[11][20] = T.COMMERCIAL_L1;
    const inventory = createInventory(map);
    const source: StockSource = { map, inventory, report: null };
    const [factory, near, far] = [
      [4, 9],
      [8, 11],
      [20, 11],
    ].map(([x, z]) => {
      const target = targetAt(source, x, z);
      const business = inventory.businesses.get(target?.id ?? 0);
      if (!target || !business) throw new Error("事業所がありません");
      return { business, see: () => viewDelivery(source, target) };
    });
    factory.business.stock = stock;
    near.business.stock = 100 - orders[0];
    far.business.stock = 100 - orders[1];
    const step = (workers = 15) => {
      const job = 10 * N + 4;
      const flows: CommuteFlow[] = [{ home: job, job, workers, riders: 0, time: 1 }];
      const levels = new Uint8Array(N * N).fill(1);
      source.report = closeMonth(
        inventory,
        runDelivery(inventory, { map, flows, levels, month: 1 }),
      );
    };
    return { map, inventory, source, factory, near, far, step };
  }
  const cut = (map: number[][]) => (map[10][14] = T.EMPTY);

  test("工場は、前月の出荷数、配送先の店の数、トラックの台数を示す", () => {
    const { step, factory } = street(500);
    step();
    expect(factory.see()?.last?.rows).toEqual([
      { label: "出荷", amount: 100 },
      { label: "配送先の商店", amount: 2, unit: "店" },
      // 60個×10＋40個×16＝1,240 を 400 で割り、切り上げる。
      { label: "トラック", amount: 4, unit: "台" },
    ]);
    // 届かない便がなければ、これからの欄はない。
    expect(factory.see()?.next).toEqual([]);
  });

  test("商店は、前月に届いた数と注文、次に届く数を分けて示す", () => {
    const { step, near } = street(500);
    expect(near.see()).toEqual({ last: null, next: [{ label: "次に届く見込み", amount: 0 }] });
    step();
    expect(near.see()).toEqual({
      last: {
        rows: [
          { label: "届いた商品", amount: 0 },
          { label: "注文", amount: 60 },
        ],
        reason: null,
      },
      next: [{ label: "次に届く見込み", amount: 60 }],
    });
    step();
    expect(amounts(near.see()?.last?.rows)).toEqual({ 届いた商品: 60, 注文: 0 });
    expect(amounts(near.see()?.next)).toEqual({ 次に届く見込み: 0 });
  });

  test("注文に足りない理由を、4通りに分けて示す", () => {
    const reason = (stock: number, workers: number, edit: (map: number[][]) => void = () => {}) => {
      const { map, step, far } = street(stock);
      edit(map);
      step(workers);
      return far.see()?.last?.reason;
    };
    const alert = (text: string) => ({ title: "注文に足りない理由", text, alert: true });
    expect(reason(500, 15)).toBeNull();
    expect(reason(500, 15, cut)).toEqual(alert("工場までの道がない"));
    expect(reason(0, 6)).toEqual(alert("工場の在庫が足りない"));
    expect(reason(500, 1)).toEqual(alert("運搬力が足りない"));

    // 工場10か所の在庫を8か所まで使い、打ち切る。
    const map = blank();
    map[10].fill(T.ROAD, 0, 30);
    map[11][2] = T.COMMERCIAL_L4;
    for (let i = 0; i < 10; i++) map[9][3 + i * 2] = T.INDUSTRIAL_L1;
    const inventory = createInventory(map);
    for (const business of inventory.businesses.values())
      business.stock = business.kind === "shop" ? 0 : 50;
    const flows = Array.from({ length: 10 }, (_, i) => {
      const job = 10 * N + 3 + i * 2;
      return { home: job, job, workers: 15, riders: 0, time: 1 };
    });
    const levels = new Uint8Array(N * N).fill(1);
    const report = closeMonth(inventory, runDelivery(inventory, { map, flows, levels, month: 1 }));
    const source = { map, inventory, report };
    const see = (x: number, z: number) => {
      const target = targetAt(source, x, z);
      return target && viewDelivery(source, target)?.last?.reason;
    };
    expect(see(2, 11)).toEqual(alert("配送の手配が間に合わない。来月に改めて注文します"));
    expect(see(21, 9)).toEqual({
      title: "出荷しきれない理由",
      text: "配送の手配が間に合わない。来月に改めて出荷します",
      alert: true,
    });
  });

  test("出荷しきれない理由を示し、注文を満たした工場だけは警告にしない", () => {
    const reason = (stock: number, workers: number, edit: (map: number[][]) => void = () => {}) => {
      const { map, step, factory } = street(stock);
      edit(map);
      step(workers);
      return factory.see()?.last?.reason;
    };
    const title = "出荷しきれない理由";
    expect(reason(0, 6)).toBeNull();
    expect(reason(500, 15, (map) => map[10].fill(T.EMPTY, 6, 7))).toEqual({
      title,
      text: "店までの道がない",
      alert: true,
    });
    expect(reason(500, 0)).toEqual({ title, text: "働き手がいないため、運べない", alert: true });
    expect(reason(500, 1)).toEqual({ title, text: "運搬力が足りない", alert: true });
    expect(reason(500, 15)).toEqual({ title, text: "店の注文を満たした", alert: false });
  });

  test("道を切ると、月が替わる前に次に届く数から外れ、戻る数を工場と商店に示す", () => {
    const { map, step, factory, near, far } = street(500);
    step();
    cut(map);
    const back = { label: "道が切れたため工場に戻る見込み", amount: 40 };
    expect(factory.see()?.next).toEqual([back]);
    expect(far.see()?.next).toEqual([{ label: "次に届く見込み", amount: 0 }, back]);
    expect(near.see()?.next).toEqual([{ label: "次に届く見込み", amount: 60 }]);
    // 前月の実績は変わらない。
    expect(factory.see()?.last?.rows[1]).toMatchObject({ amount: 2 });
    map[10][14] = T.ROAD;
    expect(factory.see()?.next).toEqual([]);
    expect(far.see()?.next).toEqual([{ label: "次に届く見込み", amount: 40 }]);
  });

  test("店を撤去すると、工場に戻る数を示し、前月の配送先の数は変えない", () => {
    const { map, inventory, step, factory, far } = street(500);
    step();
    closeBusiness(inventory, 20, 11);
    map[11][20] = T.EMPTY;
    expect(factory.see()?.next).toEqual([
      { label: "店がなくなったため工場に戻る見込み", amount: 40 },
    ]);
    expect(factory.see()?.last?.rows[1]).toMatchObject({ amount: 2 });
    expect(far.see()).toBeNull();
  });

  test("川の向こうの道路しかない店には、次に届くと示さない", () => {
    const { source, step, map, far } = street(500);
    step();
    // 店の隣の道路を1マス離し、間に川を置く。
    map[10].fill(T.EMPTY, 19, 22);
    map[9].fill(T.ROAD, 18, 22);
    expect(far.see()?.next[0]).toMatchObject({ amount: 40 });
    source.allowed = (_, z) => z !== 10;
    expect(amounts(far.see()?.next)).toEqual({
      次に届く見込み: 0,
      道が切れたため工場に戻る見込み: 40,
    });
  });

  test("読み込んだ直後でも次に届く数を示し、前月の欄は次の月次更新を待つ", () => {
    stubStorage();
    const city = new City(true, "small");
    for (let i = 0; i < 4; i++) city.tick();
    const [{ shop }] = ledger(city).transit;
    const { x, z } = ledger(city).businesses.get(shop) ?? { x: -1, z: -1 };
    const see = (each: City) => {
      const target = targetAt(sourceOf(each), x, z);
      return target && viewDelivery(sourceOf(each), target);
    };
    expect(city.save()).toBe(true);
    const next = see(city)?.next;
    expect(next?.[0].amount).toBeGreaterThan(0);
    expect(see(load())).toEqual({ last: null, next });
  });

  test("在庫データを読めない間と、なくなった事業所には何も示さない", () => {
    const { source, near } = street(500);
    source.inventory = null;
    expect(near.see()).toBeNull();
    expect(viewDelivery(source, { x: 8, z: 11, id: null })).toBeNull();
    expect(viewCityDelivery(source)).toBeNull();
  });
});

test("都市統計に、前月の出荷、台数、返送、返送の廃棄と、今の輸送中を示す", () => {
  const city = new City(true, "small");
  expect(viewCityDelivery(sourceOf(city))).toEqual({ inTransit: 0, last: null });
  city.tick();
  const { totals } = city.stockReport ?? {};
  if (!totals) throw new Error("月報がありません");
  Object.assign(totals, { shipped: 1500, hauled: 15_201, returned: 30, lost: 7 });
  const view = viewCityDelivery(sourceOf(city));
  expect(view?.inTransit).toBe(ledger(city).transit.reduce((sum, { amount }) => sum + amount, 0));
  expect(view?.inTransit).toBeGreaterThan(0);
  expect(view?.last?.map(({ label, amount, unit }) => [label, amount, unit])).toEqual([
    ["出荷", 1500, undefined],
    // 工場ごとではなく、全市の合計を最後に切り上げる。
    ["トラック", 39, "台"],
    ["返送", 30, undefined],
    ["返送の廃棄", 7, undefined],
  ]);
});

describe("都市統計", () => {
  test("全市の需要が、販売と理由別と商圏外の合計に一致する", () => {
    const city = new City(true, "small");
    expect(viewCity(sourceOf(city))?.last).toBeNull();
    for (let i = 0; i < 6; i++) {
      const people = city.engine.state.population;
      city.tick();
      const rows = amounts(viewCity(sourceOf(city))?.last?.rows);
      expect(rows["需要（商圏外を含む）"]).toBe(people);
      expect(rows.販売 + rows.買えなかった + rows.商圏外).toBe(people);
      expect(rows.うち店が足りない + rows.うち人手不足 + rows.うち欠品).toBe(rows.買えなかった);
      expect(rows.生産).toBe(city.stockReport?.totals.produced);
    }
  });

  test("前月に欠品で減った税収を、円で示す", () => {
    const city = new City(true, "small");
    const lost = () =>
      viewCity(sourceOf(city))?.last?.rows.find(({ label }) => label === "欠品で減った税収");
    expect(viewCity(sourceOf(city))?.last).toBeNull();
    city.tick();
    expect(lost()).toMatchObject({ amount: 0, unit: "円" });
    for (const business of ledger(city).businesses.values()) business.stock = 0;
    city.tick();
    expect(city.lostSalesTax).toBeGreaterThan(0);
    expect(lost()).toMatchObject({ amount: city.lostSalesTax, unit: "円" });
  });

  test("満庫の工場と在庫が空の商店を、今の在庫と上限で数える", () => {
    const { map, source, inventory } = example(30);
    map[11][12] = T.INDUSTRIAL_L1;
    source.inventory = createInventory(map);
    expect(viewCity(source)).toEqual({
      factories: 2,
      fullFactories: 0,
      shops: 1,
      emptyShops: 0,
      last: null,
    });
    const [shop, first, last] = source.inventory.businesses.values();
    first.stock = 899;
    last.stock = 900;
    shop.stock = 0;
    expect(viewCity(source)).toMatchObject({ fullFactories: 1, emptyShops: 1 });
    // 成長して倉庫が広がれば、満庫ではなくなる。
    map[11][12] = T.INDUSTRIAL_L2;
    expect(viewCity(source)).toMatchObject({ fullFactories: 0 });
    expect(inventory.businesses.size).toBe(2);
  });
});

test("画面用の値を読んでも、在庫、乱数、街の結果は変わらない", () => {
  const run = (watch: boolean) => {
    const random = vi.spyOn(Math, "random").mockReset().mockImplementation(mulberry32(7));
    const items = stubStorage();
    const city = new City(true, "small");
    for (let i = 0; i < 12; i++) {
      if (watch) {
        const source = sourceOf(city);
        const calls = random.mock.calls.length;
        for (const { x, z } of ledger(city).businesses.values()) {
          const target = targetAt(source, x, z);
          expect(target && viewBusiness(source, target)).not.toBeNull();
          expect(target && viewDelivery(source, target)).not.toBeNull();
        }
        expect(viewCity(source)).not.toBeNull();
        expect(viewCityDelivery(source)).not.toBeNull();
        expect(random.mock.calls.length).toBe(calls);
      }
      city.tick();
    }
    const calls = random.mock.calls.length;
    city.save();
    return { calls, saved: items.get(KEY) };
  };
  expect(run(true)).toEqual(run(false));
});

describe("読めない在庫の作り直し", () => {
  const unknown = { version: 99, secret: "新しい版の在庫" };

  test("止まっている間は在庫を示さず、作り直すと次の月から動く", () => {
    stubStorage(savedWith(unknown));
    const city = load();
    expect(city.inventoryLocked).toBe(true);
    expect(viewCity(sourceOf(city))).toBeNull();
    const [shop] = [...createInventory(city.engine.state.map).businesses.values()].filter(
      ({ kind }) => kind === "shop",
    );
    const target = targetAt(sourceOf(city), shop.x, shop.z);
    if (!target) throw new Error("商店がありません");
    expect(viewBusiness(sourceOf(city), target)).toMatchObject({ stock: null, last: null });
    city.tick();
    expect(city.stockReport).toBeNull();

    const map = structuredClone(city.engine.state.map);
    const { money, population, month } = city.engine.state;
    city.rebuildInventory();
    expect(city.inventoryLocked).toBe(false);
    expect(ledger(city)).toEqual(createInventory(map));
    expect(city.engine.state).toMatchObject({ map, money, population, month });
    // 番号のないまま開いていた確認欄は、選び直すまで使わない。
    expect(viewBusiness(sourceOf(city), target)).toBeNull();
    const next = targetAt(sourceOf(city), shop.x, shop.z);
    expect(next && viewBusiness(sourceOf(city), next)?.stock?.amount).toBeGreaterThan(0);
    city.tick();
    expect(viewCity(sourceOf(city))?.last?.month).toBe(monthText(month));
  });

  test("作り直すまでは元のデータを書き戻し、作り直した後の保存で消える", () => {
    const items = stubStorage(savedWith(unknown));
    const city = load();
    expect(city.save()).toBe(true);
    expect(JSON.parse(items.get(KEY) ?? "")).toMatchObject({
      inventory: unknown,
      inventoryLocked: true,
    });
    city.rebuildInventory();
    // 作り直しただけでは、保存したデータに触れない。
    expect(items.get(KEY)).toContain(unknown.secret);
    expect(city.save()).toBe(true);
    expect(items.get(KEY)).not.toContain(unknown.secret);
    const again = load();
    expect(again.inventoryLocked).toBe(false);
    expect(ledger(again)).toEqual(ledger(city));
    expect(again.save()).toBe(true);
  });

  test("動いている在庫は作り直さない", () => {
    const city = new City(true, "small");
    city.tick();
    const { inventory } = city.engine;
    city.rebuildInventory();
    expect(city.engine.inventory).toBe(inventory);
  });

  test("保存を止めている間に作り直しても、読めない都市データを上書きしない", () => {
    const items = stubStorage(savedWith(unknown));
    const city = load();
    items.set(KEY, "壊れた");
    expect(City.load()).toBeNull();
    city.rebuildInventory();
    expect(City.saveBlocked).toBe(true);
    expect(city.save()).toBe(false);
    expect(items.get(KEY)).toBe("壊れた");
    expect(City.setAside()).toBe(true);
    expect(city.save()).toBe(true);
    expect(load().inventoryLocked).toBe(false);
  });
});

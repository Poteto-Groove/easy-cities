import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import type { CommuteFlow } from "./commute";
import { POPULATION_TABLE, TileType as T } from "./constants";
import { closeMonth, createInventory, runMonth, type Inventory } from "./inventory";
import {
  monthText,
  targetAt,
  viewBusiness,
  viewCity,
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
const sourceOf = ({ engine, stockReport }: City): StockSource => ({
  map: engine.state.map,
  inventory: engine.inventory,
  report: stockReport,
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
        }
        expect(viewCity(source)).not.toBeNull();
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

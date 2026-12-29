import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { planCommute, type CommuteFlow } from "./commute";
import { DISASTER_BALANCE, TileType as T } from "./constants";
import { outlook, runDelivery, truckCount, truckLoad } from "./delivery";
import {
  businessSpec,
  closeMonth,
  createInventory,
  writeInventory,
  type Business,
  type Inventory,
  type MonthReport,
} from "./inventory";
import { mulberry32 } from "./rng";
import { World } from "./world";

// 画面のない環境で World を作るため、描画の実行部分だけを空にする。
vi.mock("three", async (load) => {
  class WebGLRenderer {
    shadowMap = {};
    setPixelRatio() {}
    setSize() {}
    render() {}
  }
  return { ...(await load<typeof import("three")>()), WebGLRenderer };
});

const KEY = "easy-cities-3d-v2";
const N = 64;
const id = (x: number, z: number) => z * N + x;
const blank = () => Array.from({ length: N }, () => Array<number>(N).fill(T.EMPTY));
const sum = (values: Iterable<number>) => [...values].reduce((a, b) => a + b, 0);
const flow = (x: number, z: number, workers: number): CommuteFlow => ({
  home: id(x, z),
  job: id(x, z),
  workers,
  riders: 0,
  time: 1,
});

type Site = {
  allowed?: (x: number, z: number) => boolean;
  flows?: CommuteFlow[];
  month?: number;
  /** 道路の混雑の段階。数値なら全部の道路を同じ段階にする。 */
  levels?: number | Uint8Array;
};
/** 配送を入れた、災害も操作もない1か月。 */
function month(inventory: Inventory, map: number[][], { levels = 1, ...site }: Site = {}) {
  const traffic = typeof levels === "number" ? new Uint8Array(N * N).fill(levels) : levels;
  return closeMonth(
    inventory,
    runDelivery(inventory, { map, flows: [], month: 1, levels: traffic, ...site }),
  );
}
function at(inventory: Inventory, x: number, z: number): Business {
  const business = inventory.businesses.get(inventory.at.get(id(x, z)) ?? 0);
  if (!business) throw new Error(`事業所がありません ${x},${z}`);
  return business;
}
function rowOf(report: MonthReport, business: number | Business) {
  const row = report.rows.get(typeof business === "number" ? business : business.id);
  if (!row) throw new Error("月報に行がありません");
  return row;
}
/** 店の番号順の、届く予定の個数。 */
const heading = ({ transit }: Inventory) => {
  const totals = new Map<number, number>();
  for (const { shop, amount } of transit) totals.set(shop, (totals.get(shop) ?? 0) + amount);
  return totals;
};

/** 仕様2章の3つの式。 */
function checkBooks({ rows, totals }: MonthReport) {
  for (const row of rows.values()) {
    const { kind: _, rate: __, shortage: ___, leftover: ____, road: _____, ...counts } = row;
    const wrong = Object.entries(counts).filter(
      ([, value]) => !Number.isSafeInteger(value) || value < 0,
    );
    expect(wrong).toEqual([]);
    if (row.kind === "factory")
      expect(row.opening + row.returned + row.produced - row.shipped - row.discarded).toBe(
        row.closing,
      );
    else
      expect(row.opening + row.broughtIn + row.arrived - row.sold - row.discarded).toBe(
        row.closing,
      );
  }
  const { opening, carried, broughtIn, produced, sold, discarded, lost, closing, inTransit } =
    totals;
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

describe("運べる個数", () => {
  /** 在庫900個の工場Lv.1と、cells マス先の空の商店Lv.4。注文は5,000個なので、運搬力だけで決まる。 */
  function lane(cells: number, road = T.ROAD) {
    const map = blank();
    map[10].fill(road, 2, 3 + cells);
    map[9][2] = T.INDUSTRIAL_L1;
    map[11][2 + cells] = T.COMMERCIAL_L4;
    const inventory = createInventory(map);
    const [factory, shop] = [at(inventory, 2, 9), at(inventory, 2 + cells, 11)];
    [factory.stock, shop.stock] = [900, 0];
    return { map, inventory, factory, shop };
  }
  function carried(cells: number, road: T, levels: number, workers = 15) {
    const { map, inventory, factory, shop } = lane(cells, road);
    const report = month(inventory, map, { flows: [flow(2, 10, workers)], levels });
    checkBooks(report);
    const { shipped } = rowOf(report, factory);
    expect(inventory.transit).toEqual([{ factory: factory.id, shop: shop.id, amount: shipped }]);
    return shipped;
  }

  test("仕様の表のとおり、時間が延びるほど減る。10より短い時間は10とする", () => {
    const [main, local] = [T.ROAD, T.LOCAL_ROAD];
    const table: [cells: number, road: T, level: number, amount: number][] = [
      [1, main, 1, 300],
      [10, main, 1, 300],
      [20, main, 1, 150],
      [30, main, 1, 100],
      [40, main, 1, 75],
      [5, local, 1, 300],
      [10, local, 1, 150],
      [20, local, 1, 75],
      [40, local, 1, 37],
      // 混雑は、10より短いかを比べる前に入れる。
      [4, main, 2, 300],
      [4, main, 3, 250],
      [10, main, 2, 150],
      [10, main, 3, 100],
      [20, main, 2, 75],
      [40, main, 2, 37],
      [10, local, 2, 75],
      [10, local, 3, 50],
    ];
    for (const [cells, road, level, amount] of table)
      expect([cells, road, level, carried(cells, road, level)]).toEqual([
        cells,
        road,
        level,
        amount,
      ]);
  });

  test("稼働率40%では、運搬力も40%になる", () => {
    const amounts = [10, 20, 30, 40].map((cells) => carried(cells, T.ROAD, 1, 6));
    expect([...amounts, carried(40, T.LOCAL_ROAD, 1, 6)]).toEqual([120, 60, 40, 30, 15]);
  });

  test("同じ道路のマスに接する店へも、最低の時間10で運ぶ", () => {
    // 同じ道路で、工場の15人と店の250人が働く。
    expect(carried(0, T.ROAD, 1, 265)).toBe(300);
    expect(carried(0, T.ROAD, 3, 265)).toBe(300);
  });

  test("混雑は経路の道路ごとに数え、出発する道路は含めない", () => {
    const { map, inventory } = lane(20);
    const levels = new Uint8Array(N * N).fill(1);
    levels[id(2, 10)] = 3; // 出発する道路
    month(inventory, map, { flows: [flow(2, 10, 15)], levels });
    expect(inventory.transit[0].amount).toBe(150);

    const next = lane(20);
    for (let x = 8; x < 18; x++) levels[id(x, 10)] = 2;
    levels[id(22, 10)] = 3; // 到着する道路。合計は 20 + 10 + 2
    month(next.inventory, next.map, { flows: [flow(2, 10, 15)], levels });
    expect(next.inventory.transit[0].amount).toBe(Math.floor(3000 / 32));
  });

  test("台数は、個数に空いた道の時間を掛けて合計し、最後に切り上げる", () => {
    const { map, inventory, factory } = lane(20);
    const report = month(inventory, map, { flows: [flow(2, 10, 15)], levels: 2 });
    expect(rowOf(report, factory)).toMatchObject({ shipped: 75, hauled: 75 * 20 });
    expect([0, 1, 400, 401, 1500].map(truckCount)).toEqual([0, 1, 1, 2, 4]);
  });

  test("その月に作った商品も出荷し、店には翌月に届いて売れる", () => {
    const map = blank();
    map[10].fill(T.ROAD, 2, 12);
    map[9][2] = T.INDUSTRIAL_L1;
    map[9][8] = T.COMMERCIAL_L1;
    map[11][8] = T.RESIDENTIAL_L2; // 需要50個
    const inventory = createInventory(map);
    const [factory, shop] = [at(inventory, 2, 9), at(inventory, 8, 9)];
    shop.stock = 0;
    const flows = [flow(2, 10, 15), flow(8, 10, 5)];
    const first = month(inventory, map, { flows });
    checkBooks(first);
    expect(rowOf(first, factory)).toMatchObject({ produced: 150, shipped: 100, closing: 50 });
    expect(rowOf(first, shop)).toMatchObject({
      arrived: 0,
      sold: 0,
      lackOfStock: 50,
      ordered: 100,
    });
    expect(first.totals).toMatchObject({ carried: 0, inTransit: 100 });
    const second = month(inventory, map, { flows });
    checkBooks(second);
    expect(rowOf(second, shop)).toMatchObject({ opening: 0, arrived: 100, sold: 50, ordered: 50 });
    expect(second.totals).toMatchObject({ carried: 100, inTransit: 50 });
  });
});

describe("到着と返送", () => {
  /** 工場Lv.1と商店Lv.1が幹線でつながり、20個を輸送中。店の在庫は30個、工場は100個。 */
  function route(shopZ = 9) {
    const map = blank();
    map[10].fill(T.ROAD, 2, 13);
    map[9][2] = T.INDUSTRIAL_L1;
    map[shopZ][12] = T.COMMERCIAL_L1;
    const inventory = createInventory(map);
    const [shop, factory] = [at(inventory, 12, shopZ), at(inventory, 2, 9)];
    [shop.stock, factory.stock] = [30, 100];
    inventory.transit = [{ factory: factory.id, shop: shop.id, amount: 20 }];
    return { map, inventory, shop, factory };
  }
  const close = (inventory: Inventory, map: number[][], { x, z, id: key }: Business) => {
    map[z][x] = T.EMPTY;
    inventory.at.delete(id(x, z));
    inventory.businesses.delete(key);
  };

  test("店も工場も道もあれば、店に入る", () => {
    const { map, inventory, shop, factory } = route();
    const report = month(inventory, map);
    checkBooks(report);
    expect([shop.stock, factory.stock, inventory.transit]).toEqual([50, 100, []]);
    expect(rowOf(report, shop)).toMatchObject({ opening: 30, arrived: 20, closing: 50 });
    expect(report.totals).toMatchObject({ carried: 20, returned: 0, lost: 0, inTransit: 0 });
  });

  test("出発した工場がなくなっても、道の有無を問わず店に入る", () => {
    for (const cut of [false, true]) {
      const { map, inventory, shop, factory } = route();
      close(inventory, map, factory);
      if (cut) map[10][6] = T.EMPTY;
      checkBooks(month(inventory, map));
      expect(shop.stock).toBe(50);
    }
  });

  test("道が切れると工場に戻る。接続する道路がなくなっても同じ", () => {
    for (const cut of [[6], [12, 11, 10], [2, 3, 4]]) {
      const { map, inventory, shop, factory } = route();
      for (const x of cut) map[10][x] = T.EMPTY;
      const report = month(inventory, map);
      checkBooks(report);
      expect([shop.stock, factory.stock]).toEqual([30, 120]);
      expect(rowOf(report, factory)).toMatchObject({ opening: 100, returned: 20, closing: 120 });
      expect(report.totals).toMatchObject({ returned: 20, lost: 0 });
    }
  });

  test("川の対岸の道路は、2マス以内でも接続とみなさない", () => {
    const near = route(8); // 道路は z=10
    checkBooks(month(near.inventory, near.map));
    expect([near.shop.stock, near.factory.stock]).toEqual([50, 100]);
    const { map, inventory, shop, factory } = route(8);
    checkBooks(month(inventory, map, { allowed: (_, z) => z !== 9 }));
    expect([shop.stock, factory.stock]).toEqual([30, 120]);
  });

  test("店がなくなると、道の有無を問わず工場に戻る", () => {
    for (const cut of [false, true]) {
      const { map, inventory, shop, factory } = route();
      close(inventory, map, shop);
      if (cut) map[10][6] = T.EMPTY;
      const report = month(inventory, map);
      checkBooks(report);
      expect(factory.stock).toBe(120);
      expect(report.totals.lost).toBe(0);
    }
  });

  test("店も工場もなくなると捨て、全市の返送の廃棄に数える", () => {
    const { map, inventory, shop, factory } = route();
    close(inventory, map, shop);
    close(inventory, map, factory);
    const report = month(inventory, map);
    checkBooks(report);
    expect(report.rows.size).toBe(0);
    expect(report.totals).toMatchObject({ carried: 20, lost: 20, discarded: 0, inTransit: 0 });
  });

  test("工場には空きまで戻して残りを捨て、その月は空いた分だけ作る", () => {
    const { map, inventory, shop, factory } = route();
    close(inventory, map, shop);
    factory.stock = 885;
    const full = month(inventory, map, { flows: [flow(2, 10, 15)] });
    checkBooks(full);
    expect(rowOf(full, factory)).toMatchObject({ returned: 15, produced: 0, closing: 900 });
    expect(full.totals).toMatchObject({ lost: 5, discarded: 0 });

    const next = route();
    close(next.inventory, next.map, next.shop);
    next.factory.stock = 850;
    const almost = month(next.inventory, next.map, { flows: [flow(2, 10, 15)] });
    checkBooks(almost);
    // 上限900個まで、戻った20個を先に入れてから30個を作る。
    expect(rowOf(almost, next.factory)).toMatchObject({ returned: 20, produced: 30, closing: 900 });
  });

  test("複数の便が戻るときは、工場、店の番号順に入れる", () => {
    const { map, inventory, shop, factory } = route();
    close(inventory, map, shop);
    inventory.nextId = 9;
    inventory.transit = [
      { factory: factory.id, shop: 7, amount: 30 },
      { factory: factory.id, shop: 8, amount: 50 },
    ];
    factory.stock = 860;
    const report = month(inventory, map);
    checkBooks(report);
    expect(rowOf(report, factory)).toMatchObject({ returned: 40, closing: 900 });
    expect(report.totals.lost).toBe(40);
  });

  test("降格で上限を超えた店にも、届いた商品を全部入れ、注文は0になる", () => {
    const { map, inventory, shop } = route();
    shop.stock = 480; // Lv.1の上限は100個
    const report = month(inventory, map, { flows: [flow(2, 10, 15)] });
    checkBooks(report);
    expect(rowOf(report, shop)).toMatchObject({ arrived: 20, closing: 500, ordered: 0 });
    expect(inventory.transit).toEqual([]);
  });
});

describe("これから動く個数", () => {
  /** 工場(2,9)から、手前の店(6,9)へ20個、橋(9,10)の先の店(12,9)へ30個を輸送中。 */
  function route() {
    const map = blank();
    map[10].fill(T.ROAD, 2, 13);
    map[9][2] = T.INDUSTRIAL_L1;
    map[9][6] = map[9][12] = T.COMMERCIAL_L1;
    const inventory = createInventory(map);
    const [factory, near, far] = [at(inventory, 2, 9), at(inventory, 6, 9), at(inventory, 12, 9)];
    for (const shop of [near, far]) shop.stock = 0;
    inventory.transit = [
      { factory: factory.id, shop: near.id, amount: 20 },
      { factory: factory.id, shop: far.id, amount: 30 },
    ];
    const see = (allowed?: Site["allowed"]) =>
      [factory, near, far].map(({ id }) => outlook({ map, allowed, inventory }, id));
    return { map, inventory, factory, near, far, see };
  }
  const close = (inventory: Inventory, map: number[][], { x, z, id: key }: Business) => {
    map[z][x] = T.EMPTY;
    inventory.at.delete(id(x, z));
    inventory.businesses.delete(key);
  };

  test("今の地図で届く便と、道が切れて戻る便を分け、店と工場の両方で数える", () => {
    const { map, see } = route();
    expect(see()).toEqual([
      { arriving: 50, cut: 0, gone: 0 },
      { arriving: 20, cut: 0, gone: 0 },
      { arriving: 30, cut: 0, gone: 0 },
    ]);
    map[10][9] = T.EMPTY;
    expect(see()).toEqual([
      { arriving: 20, cut: 30, gone: 0 },
      { arriving: 20, cut: 0, gone: 0 },
      { arriving: 0, cut: 30, gone: 0 },
    ]);
    map[10][9] = T.ROAD;
    expect(see()[2]).toEqual({ arriving: 30, cut: 0, gone: 0 });
  });

  test("店がなくなった便は工場で数え、工場がなくなった便は道がなくても届く", () => {
    const { map, inventory, far, see } = route();
    close(inventory, map, far);
    expect(see()[0]).toEqual({ arriving: 20, cut: 0, gone: 30 });
    const next = route();
    close(next.inventory, next.map, next.factory);
    next.map[10][9] = T.EMPTY;
    expect(next.see()[2]).toEqual({ arriving: 30, cut: 0, gone: 0 });
  });

  test("川の対岸の道路は、2マス以内でも接続とみなさない", () => {
    const { map, inventory, far, see } = route();
    map[9][12] = T.EMPTY;
    map[8][12] = T.COMMERCIAL_L1;
    inventory.at.delete(id(12, 9));
    inventory.at.set(id(12, 8), far.id);
    far.z = 8;
    expect(see()[2]).toMatchObject({ arriving: 30, cut: 0 });
    expect(see((_, z) => z !== 9)[2]).toMatchObject({ arriving: 0, cut: 30 });
  });

  test("調べても在庫と輸送中は変わらず、次の月次更新の結果と一致する", () => {
    const { map, inventory, factory, near, far, see } = route();
    map[10][9] = T.EMPTY;
    // 倉庫の空きは10個。捨てる分は予測せず、戻る予定の全部を数える。
    factory.stock = 890;
    const before = JSON.stringify(writeInventory(inventory));
    const [home, first, second] = see();
    expect(JSON.stringify(writeInventory(inventory))).toBe(before);
    const report = month(inventory, map);
    expect([rowOf(report, near).arrived, rowOf(report, far).arrived]).toEqual([
      first.arriving,
      second.arriving,
    ]);
    expect(rowOf(report, factory).returned + report.totals.lost).toBe(home.cut);
    expect(report.totals.lost).toBe(20);
  });
});

describe("出荷先の決め方", () => {
  /** z=10 の幹線に、工場と商店を並べる。店の注文は orders の個数になる。 */
  function market(
    factories: readonly (readonly [x: number, stock: number])[],
    orders: readonly (readonly [x: number, amount: number])[],
    size = T.COMMERCIAL_L1,
  ) {
    const map = blank();
    map[10].fill(T.ROAD, 0, N);
    for (const [x] of factories) map[9][x] = T.INDUSTRIAL_L1;
    for (const [x] of orders) map[11][x] = size;
    const inventory = createInventory(map);
    for (const [x, stock] of factories) at(inventory, x, 9).stock = stock;
    const limit = businessSpec(size)?.storage ?? 0;
    for (const [x, amount] of orders) at(inventory, x, 11).stock = limit - amount;
    // 工場は満員。定格150個も作る。同じ道路の店の分も足りるように送る。
    const flows = factories.map(([x]) => flow(x, 10, 20));
    return { map, inventory, flows };
  }
  /** 工場の x と店の x ごとの個数。 */
  const sent = ({ transit, businesses }: Inventory) =>
    transit.map(({ factory, shop, amount }) => [
      businesses.get(factory)?.x,
      businesses.get(shop)?.x,
      amount,
    ]);

  test("在庫が足りなければ同じ割合に減らし、余りを店の番号順に1個ずつ配る", () => {
    // 作った150個を191個の注文に分ける。62.8、39.3、47.9で、余りは2個。
    const { map, inventory, flows } = market(
      [[4, 0]],
      [
        [2, 80],
        [5, 50],
        [6, 61],
      ],
    );
    const report = month(inventory, map, { flows });
    checkBooks(report);
    expect(sent(inventory)).toEqual([
      [4, 2, 63],
      [4, 5, 40],
      [4, 6, 47],
    ]);
    for (const { shop } of inventory.transit) expect(rowOf(report, shop).shortage).toBe("stock");
  });

  test("運搬力が足りなければ、遠い店の時間も含めた同じ割合に減らす", () => {
    // 運搬力3,000に、100×20＋90×30＝4,700が要る。63.8、57.4で、余った30は1個目の店に使う。
    const { map, inventory, flows } = market(
      [[2, 900]],
      [
        [22, 100],
        [32, 90],
      ],
    );
    const report = month(inventory, map, { flows });
    checkBooks(report);
    expect(sent(inventory)).toEqual([
      [2, 22, 64],
      [2, 32, 57],
    ]);
    for (const { shop } of inventory.transit) expect(rowOf(report, shop).shortage).toBe("power");
  });

  test("余りの運搬力が1個分に足りない店は飛ばし、残りの店まで1巡する", () => {
    // 番号は遠い店（時間30）が先、近い店（時間20）が後。運搬力は3,000。
    for (const [far, near, rest, sentFar, sentNear] of [
      [100, 87, 10, 63, 55], // 63.3、55.1。どちらにも足りない
      [100, 94, 30, 62, 57], // 61.5、57.8。遠い店に1個
      [93, 100, 20, 58, 63], // 58.2、62.6。遠い店を飛ばして近い店に1個
    ]) {
      const map = blank();
      map[10].fill(T.ROAD, 0, N);
      map[9][2] = T.INDUSTRIAL_L1;
      map[9][32] = map[11][22] = T.COMMERCIAL_L1;
      const inventory = createInventory(map);
      at(inventory, 2, 9).stock = 900;
      at(inventory, 32, 9).stock = 100 - far;
      at(inventory, 22, 11).stock = 100 - near;
      month(inventory, map, { flows: [flow(2, 10, 15)] });
      const scale = 3000 / (far * 30 + near * 20);
      expect(3000 - Math.floor(far * scale) * 30 - Math.floor(near * scale) * 20).toBe(rest);
      expect(sent(inventory)).toEqual([
        [2, 32, sentFar],
        [2, 22, sentNear],
      ]);
    }
  });

  test("いちばん近い工場を選び、同じ時間なら道路の番号が小さい方を選ぶ", () => {
    const near = market(
      [
        [2, 500],
        [20, 500],
      ],
      [
        [10, 60],
        [12, 60],
      ],
    );
    month(near.inventory, near.map, { flows: near.flows });
    expect(sent(near.inventory)).toEqual([
      [2, 10, 60],
      [20, 12, 60],
    ]);
    const even = market(
      [
        [2, 500],
        [20, 500],
      ],
      [[11, 60]],
    );
    month(even.inventory, even.map, { flows: even.flows });
    expect(sent(even.inventory)).toEqual([[2, 11, 60]]);
  });

  test("工場は、混雑ではなく空いた道の時間で選ぶ", () => {
    const { map, inventory, flows } = market(
      [
        [2, 900],
        [40, 900],
      ],
      [[20, 100]],
    );
    const levels = new Uint8Array(N * N).fill(1);
    for (let x = 3; x <= 20; x++) levels[id(x, 10)] = 3; // 近い工場から54、遠い工場から22
    month(inventory, map, { flows, levels });
    // 近い工場の運搬力で運べる55個のあと、残りを遠い工場が運ぶ。
    expect(sent(inventory)).toEqual([
      [2, 20, 55],
      [40, 20, 45],
    ]);
  });

  test("近い工場で足りない分は、次に近い工場から届く", () => {
    const { map, inventory, flows } = market(
      [
        [2, 0],
        [30, 0],
      ],
      [[8, 400]],
      T.COMMERCIAL_L2,
    );
    const report = month(inventory, map, { flows });
    checkBooks(report);
    // 近い工場は在庫の150個。遠い工場は時間22で、運搬力の136個。
    expect(sent(inventory)).toEqual([
      [2, 8, 150],
      [30, 8, 136],
    ]);
    // 最後に選んだ工場で足りなかった方を、理由にする。
    expect(rowOf(report, inventory.transit[0].shop)).toMatchObject({
      ordered: 400,
      shortage: "power",
    });
  });

  test("近い工場の運搬力が1個分に足りなければ、次の工場から届く", () => {
    const { map, inventory } = market(
      [
        [2, 500],
        [30, 500],
      ],
      [[8, 60]],
    );
    map[11][2] = T.OFFICE_L4; // 求人615に1人だけ来るので、運搬力は4
    const flows = [flow(2, 10, 1), flow(30, 10, 15)];
    const report = month(inventory, map, { flows });
    expect(rowOf(report, at(inventory, 2, 9)).power).toBeGreaterThan(0);
    expect(rowOf(report, at(inventory, 2, 9)).power).toBeLessThan(10);
    expect(sent(inventory)).toEqual([[30, 8, 60]]);
  });

  test("注文を満たしきれなかった出荷元は、在庫と運搬力が残っても、その月は選ばれない", () => {
    const map = blank();
    map[10].fill(T.ROAD, 0, N);
    map[9][2] = T.INDUSTRIAL_L1;
    map[9][62] = map[11][12] = T.COMMERCIAL_L1; // 番号は遠い店（時間60）が先
    const inventory = createInventory(map);
    at(inventory, 2, 9).stock = 900;
    at(inventory, 62, 9).stock = 0;
    at(inventory, 12, 11).stock = 10;
    const report = month(inventory, map, { flows: [flow(2, 10, 15)] });
    checkBooks(report);
    // 6,900が要り、43.5、39.1。残り30で近い店に1個。20残り、近い店はあと50個ほしいが打ち切る。
    expect(sent(inventory)).toEqual([
      [2, 62, 43],
      [2, 12, 40],
    ]);
    expect(rowOf(report, at(inventory, 12, 11))).toMatchObject({ ordered: 90, shortage: "power" });
  });

  test("同じ道路に接する工場は合わせて扱い、店の番号順に、番号の小さい工場の在庫から出す", () => {
    const map = blank();
    map[10].fill(T.ROAD, 0, N);
    map[9][5] = map[11][5] = T.INDUSTRIAL_L1;
    map[9][8] = map[9][10] = T.COMMERCIAL_L1;
    const inventory = createInventory(map);
    // 番号は、工場(5,9)、店8、店10、工場(5,11)の順。
    [at(inventory, 5, 9).stock, at(inventory, 5, 11).stock] = [70, 900];
    [at(inventory, 8, 9).stock, at(inventory, 10, 9).stock] = [50, 10];
    month(inventory, map, { flows: [] });
    expect(inventory.transit).toEqual([]); // 働き手がいなければ運べない
    // 稼働率10%。工場(5,9)は15個作って85個、工場(5,11)は満庫。
    const report = month(inventory, map, { flows: [flow(5, 10, 3)] });
    checkBooks(report);
    // 運搬力300ずつの60個を、50個と90個の注文に分ける。21.4、38.6で、余りは店8へ。
    expect(inventory.transit).toEqual([
      { factory: 1, shop: 2, amount: 22 },
      { factory: 1, shop: 3, amount: 38 },
    ]);
    // 工場(5,9)は85個のうち60個を出した。次の月は25＋15個で尽き、残りを工場(5,11)から出す。
    const next = month(inventory, map, { flows: [flow(5, 10, 3)] });
    checkBooks(next);
    expect(inventory.transit).toEqual([
      { factory: 1, shop: 2, amount: 21 },
      { factory: 1, shop: 3, amount: 19 },
      { factory: 4, shop: 3, amount: 20 },
    ]);
  });

  test("出荷元を選び直すのは8回まで。残りは翌月に注文し直す", () => {
    const factories = Array.from({ length: 10 }, (_, i) => [3 + i * 2, 0] as const);
    const { map, inventory, flows } = market(factories, [[2, 5000]], T.COMMERCIAL_L4);
    const report = month(inventory, map, { flows });
    checkBooks(report);
    expect(sent(inventory)).toEqual(factories.slice(0, 8).map(([x]) => [x, 2, 150]));
    const shop = at(inventory, 2, 11);
    expect(rowOf(report, shop)).toMatchObject({ ordered: 5000, shortage: "late" });
    const next = month(inventory, map, { flows });
    expect(rowOf(next, shop)).toMatchObject({ arrived: 1200, ordered: 3800 });
  });

  test("足りない理由を、道、打ち切り、最後に選んだ出荷元、在庫の有無の順に決める", () => {
    const reason = (edit: (map: number[][], inventory: Inventory) => void, workers = 15) => {
      const { map, inventory } = market([[4, 0]], [[8, 100]]);
      edit(map, inventory);
      const report = month(inventory, map, { flows: [flow(4, 10, workers)] });
      return rowOf(report, at(inventory, 8, 11)).shortage;
    };
    const stock = (amount: number) => (_: number[][], inventory: Inventory) => {
      at(inventory, 4, 9).stock = amount;
    };
    expect(reason(() => {})).toBeNull();
    expect(reason((map) => (map[10][6] = T.EMPTY))).toBe("road");
    expect(reason((map) => map[10].fill(T.EMPTY, 6, 11))).toBe("road");
    // 働き手が来ない工場。在庫がなければ在庫、あれば運搬力。
    expect(reason(stock(0), 0)).toBe("stock");
    expect(reason(stock(1), 0)).toBe("power");
    // 6人なら60個作り、120個運べる。1人なら10個作り、20個運べる。
    expect(reason(stock(0), 6)).toBe("stock");
    expect(reason(stock(900), 1)).toBe("power");
    // 運べる個数と在庫が同じなら在庫。1人で20個。
    expect(reason(stock(10), 1)).toBe("stock");
  });

  describe("工場に在庫が残った理由", () => {
    const reason = (
      stock: number,
      workers: number,
      order: number,
      edit: (map: number[][]) => void = () => {},
    ) => {
      const { map, inventory } = market([[4, stock]], [[8, order]]);
      edit(map);
      const report = month(inventory, map, { flows: [flow(4, 10, workers)] });
      checkBooks(report);
      return rowOf(report, at(inventory, 4, 9)).leftover;
    };
    const cut = (map: number[][]) => (map[10][6] = T.EMPTY);

    test("在庫を出し切れば、理由はない", () => {
      expect(reason(0, 0, 100)).toBeNull();
      expect(reason(0, 6, 60)).toBeNull();
      expect(reason(0, 6, 100)).toBeNull();
      // 運べる個数と在庫が同じなら、出し切れる。1人で20個。
      expect(reason(10, 1, 100)).toBeNull();
    });

    test("つながる店がなければ、働き手や運搬力より先に、道を理由にする", () => {
      expect(reason(500, 15, 100, cut)).toBe("road");
      expect(reason(500, 0, 100, cut)).toBe("road");
      // 工場に接する道路がないとき。
      expect(reason(500, 0, 100, (map) => map[10].fill(T.EMPTY, 2, 7))).toBe("road");
      expect(reason(0, 0, 100, (map) => map[10].fill(T.EMPTY, 2, 7))).toBeNull();
      // 店はあるが、どの店にも空きがないときは、道のせいにしない。
      expect(reason(500, 15, 0)).toBe("met");
      expect(reason(500, 15, 0, cut)).toBe("road");
    });

    test("働き手がいない、運搬力が足りない、注文を満たした、を分ける", () => {
      expect(reason(500, 0, 100)).toBe("staff");
      // 注文がなくても、動けない工場は働き手を理由にする。
      expect(reason(500, 0, 0)).toBe("staff");
      expect(reason(500, 1, 100)).toBe("power");
      expect(reason(500, 15, 100)).toBe("met");
    });

    test("8回で打ち切って選ばれなかった工場は、手配が間に合わない", () => {
      const factories = Array.from({ length: 10 }, (_, i) => [3 + i * 2, 0] as const);
      const { map, inventory, flows } = market(factories, [[2, 5000]], T.COMMERCIAL_L4);
      const report = month(inventory, map, { flows });
      expect(factories.map(([x]) => rowOf(report, at(inventory, x, 9)).leftover)).toEqual([
        ...Array<null>(8).fill(null),
        "late",
        "late",
      ]);
    });

    test("在庫の割合の方が小さいのに端数が残った工場は、運搬力ではなく手配を理由にする", () => {
      const map = blank();
      map[10].fill(T.ROAD, 0, N);
      map[9][4] = T.INDUSTRIAL_L1;
      // 時間45、10、17、20の店。番号もこの順になる。
      const wanted = [
        [49, 9, 38],
        [14, 11, 93],
        [21, 11, 86],
        [24, 11, 65],
      ];
      for (const [x, z] of wanted) map[z][x] = T.COMMERCIAL_L1;
      const inventory = createInventory(map);
      for (const [x, z, amount] of wanted) at(inventory, x, z).stock = 100 - amount;
      at(inventory, 4, 9).stock = 6;
      // 156個を282個の注文に分ける。余り2個のうち1個は、残った運搬力では運べない。
      const report = month(inventory, map, { flows: [flow(4, 10, 15)] });
      checkBooks(report);
      expect(rowOf(report, at(inventory, 4, 9))).toMatchObject({ closing: 1, leftover: "late" });
      for (const { shop } of inventory.transit) expect(rowOf(report, shop).shortage).toBe("stock");
    });

    test("同じ道路に接する工場は同じ理由になり、配送先の店は工場ごとに数える", () => {
      const map = blank();
      map[10].fill(T.ROAD, 0, N);
      map[9][5] = map[11][5] = T.INDUSTRIAL_L1;
      map[9][8] = map[9][10] = T.COMMERCIAL_L1;
      const inventory = createInventory(map);
      const pair = [at(inventory, 5, 9), at(inventory, 5, 11)];
      [pair[0].stock, pair[1].stock] = [10, 900];
      for (const x of [8, 10]) at(inventory, x, 9).stock = 0;
      // 稼働率10%。25個の工場と満庫の工場から、60個を店8と店10に30個ずつ運ぶ。
      const report = month(inventory, map, { flows: [flow(5, 10, 3)] });
      expect(inventory.transit).toEqual([
        { factory: 1, shop: 2, amount: 25 },
        { factory: 4, shop: 2, amount: 5 },
        { factory: 4, shop: 3, amount: 30 },
      ]);
      expect(pair.map((each) => rowOf(report, each))).toMatchObject([
        { closing: 0, destinations: 1, leftover: "power" },
        { closing: 865, destinations: 2, leftover: "power" },
      ]);
    });
  });

  test("大きな在庫と注文でも、計算があふれない", () => {
    const { map, inventory, flows } = market([[4, 0]], [[60, 5000]], T.COMMERCIAL_L4);
    at(inventory, 4, 9).stock = 2 ** 52;
    const report = month(inventory, map, { flows });
    checkBooks(report);
    expect(sent(inventory)).toEqual([[4, 60, Math.floor(3000 / 56)]]);
  });

  test("乱数で作った街でも、出荷は在庫と運搬力と注文を超えず、注文が残れば理由が付く", () => {
    const random = mulberry32(21);
    const pick = (n: number) => Math.floor(random() * n);
    const zones = [T.EMPTY, T.COMMERCIAL_L1, T.COMMERCIAL_L2, T.INDUSTRIAL_L1, T.INDUSTRIAL_L2];
    let moved = 0;
    for (let trial = 0; trial < 15; trial++) {
      const map = blank();
      for (let z = 0; z < 24; z++)
        for (let x = 0; x < 24; x++) {
          const road = (z % 4 === 0 || x % 5 === 0) && random() < 0.93;
          map[z][x] = road ? (random() < 0.7 ? T.ROAD : T.LOCAL_ROAD) : zones[pick(5)];
        }
      const inventory = createInventory(map);
      const levels = Uint8Array.from({ length: N * N }, () => 1 + pick(3));
      const flows = map.flatMap((row, z) =>
        row.flatMap((tile, x) => (tile < 0 ? [flow(x, z, pick(60))] : [])),
      );
      for (const business of inventory.businesses.values()) business.stock = pick(300);
      for (let i = 1; i <= 3; i++) {
        const report = month(inventory, map, { flows, levels, month: i });
        checkBooks(report);
        const coming = heading(inventory);
        const keys = inventory.transit.map(({ factory, shop }) => factory * 1e6 + shop);
        expect(keys).toEqual([...new Set(keys)].sort((a, b) => a - b));
        for (const [key, row] of report.rows) {
          if (row.kind === "factory") {
            const trips = inventory.transit.filter(({ factory }) => factory === key);
            expect(row.destinations).toBe(trips.length);
            // 在庫が残れば必ず理由が付き、注文が残る店があれば「満たした」とはしない。
            if (row.closing) expect(row.leftover).not.toBeNull();
            continue;
          }
          const amount = coming.get(key) ?? 0;
          expect(amount).toBeLessThanOrEqual(row.ordered);
          expect(row.shortage === null).toBe(amount === row.ordered);
        }
        const { shipped, power, hauled } = report.totals;
        expect(shipped).toBe(sum(coming.values()));
        // 混雑と最低の時間があるので、使った運搬力は台数の元になる値を下回らない。
        expect(hauled).toBeLessThanOrEqual(power);
        moved += shipped;
      }
    }
    expect(moved).toBeGreaterThan(0);
  }, 30_000);
});

/** 災害と成長を止めた街。z=20 の幹線に、西から住宅、工場、近い店、橋、遠い店、住宅が並ぶ。 */
function twoBanks() {
  const city = new City(false, "small");
  const { state } = city.engine;
  state.settings.disastersEnabled = false;
  city.autoStreets = false;
  state.map[20].fill(T.ROAD, 5, 41);
  state.map[21].fill(T.RESIDENTIAL_L1, 5, 11);
  state.map[21].fill(T.RESIDENTIAL_L1, 30, 36);
  city.engine.calculatePopulation();
  build(city, "industrial", 12, 19);
  build(city, "commercial", 14, 19);
  build(city, "commercial", 33, 19);
  vi.spyOn(city.engine, "grow").mockImplementation(() => {});
  const [factory, near, far] = [1, 2, 3];
  return { city, factory, near, far, bridge: { x: 22, z: 20 } };
}
type Mode = "commercial" | "industrial" | "demolish" | "road";
function build(city: City, mode: Mode, x: number, z: number) {
  city.engine.state.buildMode = mode;
  expect(city.engine.build(x, z)).toBe(true);
}
function ledger(city: City): Inventory {
  const { inventory } = city.engine;
  if (!inventory) throw new Error("在庫が止まっています");
  return inventory;
}
function tick(city: City): MonthReport {
  city.tick();
  if (!city.stockReport) throw new Error("月報がありません");
  checkBooks(city.stockReport);
  return city.stockReport;
}
const stockOf = (city: City, business: number) => ledger(city).businesses.get(business)?.stock;

function stubStorage() {
  let text: string | null = null;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === KEY ? text : null),
    setItem: (_: string, next: string) => (text = next),
  });
  return { read: () => JSON.parse(text ?? "null") };
}
function reopen(city: City): City {
  expect(city.save()).toBe(true);
  const loaded = City.load();
  if (!loaded) throw new Error("読み込めません");
  loaded.engine.canDevelop = city.engine.canDevelop;
  return loaded;
}

describe("道路の負荷", () => {
  /**
   * z=10 の幹線の西端に工場、20マス先に店。工場では隣の住宅の25人が働く。
   * x=14〜17 の住宅から400人が東へ通い、x=17〜22 の道路は容量ちょうどになる。
   */
  function corridor() {
    const city = new City(false, "small");
    const { state } = city.engine;
    const { map } = state;
    map[10].fill(T.ROAD, 2, 31);
    map[9][2] = T.INDUSTRIAL_L1;
    map[11][2] = T.COMMERCIAL_L1;
    map[9][3] = T.RESIDENTIAL_L2;
    map[9].splice(14, 4, T.RESIDENTIAL_L4, T.RESIDENTIAL_L3, T.RESIDENTIAL_L2, T.RESIDENTIAL_L2);
    map[9][22] = T.COMMERCIAL_L1;
    map[9][26] = T.OFFICE_L4;
    const inventory = createInventory(map);
    city.engine.inventory = inventory;
    const [factory, shop] = [at(inventory, 2, 9), at(inventory, 22, 9)];
    const truck = () => (inventory.transit = [{ factory: factory.id, shop: shop.id, amount: 20 }]);
    return { city, map, inventory, factory, shop, truck };
  }

  test("ちょうど400台の幹線にトラック1台を足すと、2台分の負荷で時間が2倍になる", () => {
    const { city, truck } = corridor();
    const before = city.commute();
    expect(before.commuters).toBe(425);
    expect(before.jams).toEqual({ trunk: 0, local: 0 });
    truck();
    const load = truckLoad(city.engine);
    // 出発と到着の道路にも負荷がかかる。
    expect(load && [1, 2, 3, 21, 22, 23].map((x) => load[id(x, 10)])).toEqual([0, 2, 2, 2, 2, 0]);
    const after = city.commute();
    const slowed = Array.from({ length: N }, (_, x) => x).filter(
      (x) => after.levels[id(x, 10)] > 1,
    );
    expect(slowed).toEqual([17, 18, 19, 20, 21, 22]);
    expect([after.levels[id(20, 10)], after.jams.trunk]).toEqual([2, 6]);
    // トラックの分を除けばちょうど容量なので、6マスとも空く。
    expect([before.truckJams, after.truckJams]).toEqual([0, 6]);
    // 通勤者、働き手、バスの人数には入らない。
    const { commuters, workers, riders, seats } = after;
    expect({ commuters, workers, riders, seats }).toEqual({
      commuters: 425,
      workers: 425,
      riders: 0,
      seats: 0,
    });
  });

  test("道が切れるか、店か工場がなくなった便は、負荷に数えない", () => {
    const cut = corridor();
    cut.truck();
    cut.map[10][15] = T.EMPTY;
    expect(truckLoad(cut.city.engine)).toBeUndefined();
    expect(cut.city.commute().jams.trunk).toBe(0);
    for (const gone of ["factory", "shop"] as const) {
      const { city, inventory, truck, [gone]: business } = corridor();
      truck();
      inventory.businesses.delete(business.id);
      expect(truckLoad(city.engine)).toBeUndefined();
    }
    const stopped = corridor();
    stopped.truck();
    stopped.city.engine.inventory = null;
    expect(truckLoad(stopped.city.engine)).toBeUndefined();
  });

  test("0の負荷を渡しても、渡さないときと同じ結果になる", () => {
    const { map } = corridor();
    map[9].fill(T.RESIDENTIAL_L4, 8, 12); // 混雑の2回目の計算も通す
    const plain = planCommute({ map });
    expect(plain.jams.trunk).toBeGreaterThan(0);
    expect(planCommute({ map, load: new Float64Array(N * N) })).toEqual(plain);
  });

  test("短い距離も時間10として、端数の台数を足し合わせる", () => {
    const { city, inventory, factory, shop } = corridor();
    shop.x = 5;
    inventory.transit = [{ factory: factory.id, shop: shop.id, amount: 3 }];
    const load = truckLoad(city.engine);
    // 3個×10÷400＝0.075台
    expect(load && [2, 5, 6].map((x) => load[id(x, 10)])).toEqual([0.15, 0.15, 0]);
  });

  test("同じ時間の道が複数あれば、1つ手前の番号が小さい方を通る", () => {
    // (4,10) から (8,14) へ、上回りと下回りがどちらも8マス。
    const map = blank();
    for (const z of [10, 14]) map[z].fill(T.ROAD, 4, 9);
    for (const x of [4, 8]) for (let z = 10; z <= 14; z++) map[z][x] = T.ROAD;
    map[9][4] = T.INDUSTRIAL_L1;
    map[15][8] = T.COMMERCIAL_L1;
    const inventory = createInventory(map);
    inventory.transit = [{ factory: 1, shop: 2, amount: 400 }];
    const loaded = () => {
      const load = truckLoad({ state: { map }, inventory });
      return load && [id(6, 10), id(8, 12), id(4, 12), id(6, 14)].map((cell) => load[cell] > 0);
    };
    expect(loaded()).toEqual([true, true, false, false]);
    map[10][6] = T.LOCAL_ROAD; // 上回りは1だけ遅くなる
    expect(loaded()).toEqual([false, false, true, true]);
  });

  test("画面の混雑も同じ負荷で計算し、描き直しと試算では在庫も輸送中も変わらない", () => {
    for (const [key, value] of [
      ["innerWidth", 1280],
      ["innerHeight", 720],
      ["devicePixelRatio", 1],
    ] as const)
      vi.stubGlobal(key, value);
    stubStorage();
    const { city, truck } = corridor();
    const world = new World({} as HTMLCanvasElement);
    world.reset(city.engine);
    expect(world.commute).toEqual(city.commute());
    expect(world.commute?.jams.trunk).toBe(0);
    truck();
    const before = JSON.stringify(writeInventory(ledger(city)));
    for (let i = 0; i < 2; i++) world.rebuild(city.engine);
    expect(world.commute?.jams.trunk).toBeGreaterThan(0);
    expect(world.commute).toEqual(city.commute());
    const line = {
      id: 1,
      name: "1号線",
      color: "#e5533d",
      stops: [],
      tracks: [],
      service: 0,
    };
    city.engine.rail = { ...city.engine.rail, lines: [line] };
    expect(city.tryService(line, 1).commute.levels).toEqual(world.commute?.levels);
    city.save();
    expect(JSON.stringify(writeInventory(ledger(city)))).toBe(before);
    expect(city.stockReport).toBeNull();
  });
});

describe("都市への反映", () => {
  test("前月に出荷したトラックの負荷を、翌月の通勤の計算に渡す", () => {
    const { city } = twoBanks();
    const seen: (number | undefined)[] = [];
    const commute = city.commute.bind(city);
    city.commute = (rail) => {
      seen.push(truckLoad(city.engine)?.[id(20, 20)]);
      return commute(rail);
    };
    tick(city);
    expect(ledger(city).transit.length).toBeGreaterThan(0);
    tick(city);
    expect(seen[0]).toBeUndefined();
    expect(seen[1]).toBeGreaterThan(0);
  });

  test("橋を切ると工場に戻り、対岸の店は売り切ってから欠品する。つなぎ直すと2か月後に売れる", () => {
    const { city, factory, near, far, bridge } = twoBanks();
    // 対岸の需要は月60個、上限は100個。運び始めるまで1か月進める。
    for (let i = 0; i < 3; i++) tick(city);
    const coming = heading(ledger(city));
    expect(coming.get(near)).toBeGreaterThan(0);
    expect(coming.get(far)).toBeGreaterThan(0);
    const [held, made] = [stockOf(city, far) ?? 0, stockOf(city, factory) ?? 0];
    expect(held).toBeGreaterThan(0);

    build(city, "demolish", bridge.x, bridge.z);
    const cut = tick(city);
    const home = rowOf(cut, factory);
    expect(home).toMatchObject({ opening: made, returned: coming.get(far) });
    expect(rowOf(cut, far)).toMatchObject({ arrived: 0, opening: held, shortage: "road" });
    expect(rowOf(cut, near).arrived).toBe(coming.get(near));
    let left = held - rowOf(cut, far).sold;
    for (let i = 0; i < 4; i++) {
      const report = tick(city);
      const shop = rowOf(report, far);
      expect(shop).toMatchObject({
        arrived: 0,
        sold: Math.min(left, shop.sold + shop.lackOfStock),
      });
      left -= shop.sold;
      expect(rowOf(report, near).arrived).toBeGreaterThan(0);
    }
    expect(left).toBe(0);
    expect(rowOf(tick(city), far)).toMatchObject({ sold: 0, closing: 0 });

    build(city, "road", bridge.x, bridge.z);
    const again = tick(city);
    expect(rowOf(again, far)).toMatchObject({ arrived: 0, sold: 0 });
    expect(rowOf(again, far).lackOfStock).toBeGreaterThan(0);
    const sent = heading(ledger(city)).get(far) ?? 0;
    expect(sent).toBeGreaterThan(0);
    const back = rowOf(tick(city), far);
    expect(back.arrived).toBe(sent);
    expect(back.sold).toBeGreaterThan(0);
  });

  test("月の途中で保存して開き直しても、輸送中、負荷、その後の推移が変わらない", () => {
    stubStorage();
    const random = (seed: number) => vi.spyOn(Math, "random").mockImplementation(mulberry32(seed));
    random(3);
    const start = () => {
      random(3);
      const city = new City(true, "small");
      for (let i = 0; i < 7; i++) city.tick();
      const [first] = ledger(city).businesses.values();
      build(city, "demolish", first.x, first.z);
      build(city, "commercial", first.x, first.z);
      return city;
    };
    const straight = start();
    expect(ledger(straight).transit.length).toBeGreaterThan(0);
    const loaded = reopen(reopen(start()));
    expect(ledger(loaded)).toEqual(ledger(straight));
    expect(truckLoad(loaded.engine)).toEqual(truckLoad(straight.engine));
    expect(truckLoad(loaded.engine)).toBeDefined();
    const track = (city: City) => {
      random(11);
      return Array.from({ length: 12 }, () => [
        tick(city),
        writeInventory(ledger(city)),
        city.engine.state.population,
        city.commute().levels,
      ]);
    };
    expect(track(loaded)).toEqual(track(straight));
  });

  test("店を撤去して建て直し、開き直した翌月、前の店あての商品は工場に戻る", () => {
    stubStorage();
    const { city, factory, far } = twoBanks();
    for (let i = 0; i < 3; i++) tick(city);
    const coming = heading(ledger(city)).get(far);
    const near = heading(ledger(city)).get(2);
    const made = stockOf(city, factory);
    build(city, "demolish", 33, 19);
    build(city, "commercial", 33, 19);
    const loaded = reopen(city);
    vi.spyOn(loaded.engine, "grow").mockImplementation(() => {});
    expect(ledger(loaded)).toEqual(ledger(city));
    const report = tick(loaded);
    expect(rowOf(report, factory)).toMatchObject({ opening: made, returned: coming });
    // 前の店の在庫は廃棄。新しい店には、持ち込みだけが入る。
    expect(rowOf(report, far)).toMatchObject({ arrived: 0, closing: 0 });
    expect(rowOf(report, 4)).toMatchObject({ opening: 0, broughtIn: 100, arrived: 0 });
    expect(rowOf(report, 2).arrived).toBe(near);
    expect(tick(city)).toEqual(report);
  });

  test("月末に焼失した工場が、その月に出荷した商品は、廃棄に入れず翌月に届く", () => {
    const { city, factory, near, far } = twoBanks();
    for (let i = 0; i < 3; i++) tick(city);
    const { state } = city.engine;
    state.settings.disastersEnabled = true;
    state.fireMap[19][12] = DISASTER_BALANCE.fire.destroyThreshold;
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const burnt = tick(city);
    expect(state.map[19][12]).toBe(T.EMPTY);
    const row = rowOf(burnt, factory);
    expect(row.shipped).toBeGreaterThan(0);
    expect(row.discarded).toBe(row.opening + row.returned + row.produced - row.shipped);
    expect(burnt.totals.inTransit).toBe(row.shipped);
    const coming = heading(ledger(city));
    const next = tick(city);
    for (const shop of [near, far]) expect(rowOf(next, shop).arrived).toBe(coming.get(shop) ?? 0);
    expect(next.totals).toMatchObject({
      carried: row.shipped,
      lost: 0,
      discarded: 0,
      inTransit: 0,
    });
  });

  test("建設、撤去、火災、降格、橋の切断と復旧を含む30か月で、毎月、数が一致する", () => {
    vi.spyOn(Math, "random").mockImplementation(mulberry32(5));
    const city = new City(true, "small");
    const { state } = city.engine;
    // 初期都市の東の幹線を、橋の先の新しい地区へ延ばす。
    state.map[34].fill(T.ROAD, 39, 56);
    state.map[33].fill(T.RESIDENTIAL_L2, 45, 50);
    state.money = 1e9;
    const stocks = () => sum([...ledger(city).businesses.values()].map(({ stock }) => stock));
    let previous = { closing: stocks(), inTransit: 0 };
    build(city, "commercial", 52, 33);
    build(city, "commercial", 53, 35);
    const done = { returned: 0, lost: 0, burnt: 0, lowered: 0, arrived: 0 };
    for (let i = 0; i < 30; i++) {
      const businesses = [...ledger(city).businesses.values()];
      if (i % 3 === 1) {
        const old = businesses[i % businesses.length];
        build(city, "demolish", old.x, old.z);
        if (i % 2) build(city, old.kind === "shop" ? "commercial" : "industrial", old.x, old.z);
      }
      if (i % 10 === 9) {
        // 輸送中の便の、工場と店を両方とも撤去する。
        const [{ factory, shop }] = ledger(city).transit;
        for (const key of [factory, shop]) {
          const old = ledger(city).businesses.get(key);
          if (old) build(city, "demolish", old.x, old.z);
          if (old) build(city, key === shop ? "commercial" : "industrial", old.x, old.z);
        }
      }
      // 火災は消防署が届かない橋の先の店で起こす。病気はその隣の店で起こし、空き地に降格させる。
      for (const [x, z] of [
        [52, 33],
        [53, 35],
      ])
        if (state.map[z][x] === T.EMPTY) build(city, "commercial", x, z);
      const target = i % 5 === 2 ? at(ledger(city), 52, 33) : at(ledger(city), 53, 35);
      const tile = state.map[target.z][target.x];
      if (i % 5 === 2) state.fireMap[target.z][target.x] = DISASTER_BALANCE.fire.destroyThreshold;
      if (i % 5 === 4)
        state.diseaseMap[target.z][target.x] = DISASTER_BALANCE.disease.outbreakThreshold;
      if (i % 8 === 3) build(city, "demolish", 42, 34);
      if (i % 8 === 6) build(city, "road", 42, 34);
      const { totals } = tick(city);
      const now = state.map[target.z][target.x];
      if (now === T.EMPTY && i % 5 === 2) done.burnt++;
      if (now !== tile && i % 5 === 4) done.lowered++;
      expect([totals.opening, totals.carried]).toEqual([previous.closing, previous.inTransit]);
      expect(totals.closing).toBe(stocks());
      expect(totals.inTransit).toBe(sum(heading(ledger(city)).values()));
      previous = totals;
      for (const key of ["returned", "lost", "arrived"] as const) done[key] += totals[key];
    }
    expect(state.gameOver).toBe(false);
    for (const [name, count] of Object.entries(done)) expect(count, name).toBeGreaterThan(0);
  });
});

import { roadAccess, type CommuteFlow, type CommuteSite } from "./commute";
import type { SalesFactors } from "./engine";
import {
  DELIVERY_MODEL,
  INVENTORY_MODEL,
  JOB_CAPACITY,
  POPULATION_TABLE,
  TileType,
} from "./constants";

export type BusinessKind = "factory" | "shop";
/** 1マスの工場か商店。番号は再利用しない。 */
export type Business = { id: number; x: number; z: number; kind: BusinessKind; stock: number };
/** 今月出荷し、翌月に届く商品。工場と店の番号は、なくなった事業所を指すことがある。 */
export type Shipment = { factory: number; shop: number; amount: number };

/** 都市ごとの台帳。GameEngine が持ち、建設や焼失のたびに書き換える。 */
export type Inventory = {
  /** 地図の1辺のマス数。 */
  n: number;
  nextId: number;
  /** 番号の昇順に並ぶ。 */
  businesses: Map<number, Business>;
  /** マス番号（z * n + x）から事業所の番号。 */
  at: Map<number, number>;
  /** 前回の月報を締めてから開業した事業所と、持ち込んだ個数。 */
  opened: Map<number, number>;
  /** 前回の月報を締めてから廃止した事業所。stock は廃棄した個数。 */
  closed: Business[];
  /** 輸送中の商品。工場、店の番号順で、同じ組は1件だけ。 */
  transit: Shipment[];
};

/**
 * 注文を満たせなかった理由。工場までの道がない、選び直しを打ち切った、
 * 工場の在庫が足りない、工場の運搬力が足りない。
 */
export type Shortage = "road" | "late" | "stock" | "power";
/**
 * 出荷の後も工場に在庫が残った理由。店までの道がない、働き手がいない、運搬力が足りない、
 * 手配を打ち切った、店の注文を満たした。
 */
export type Leftover = "road" | "staff" | "power" | "late" | "met";

/**
 * 1か月の1事業所の動き。
 * 工場は、月初＋返送＋生産－出荷－廃棄＝月末。商店は、月初＋持ち込み＋到着－販売－廃棄＝月末。
 */
export type BusinessMonth = {
  kind: BusinessKind;
  /** 計算したときに、出入りする道路があったか。なければ客も働き手も来ない。 */
  road: boolean;
  /** 働き手の到着人数を求人で割った値。0から1。 */
  rate: number;
  /** 稼働率を反映した月の能力。工場はこれより生産が少なければ満庫。 */
  staffed: number;
  /** 稼働率を反映した工場の運搬力（個数×時間）。 */
  power: number;
  opening: number;
  broughtIn: number;
  /** 店に届いた個数と、工場に戻って入った個数。 */
  arrived: number;
  returned: number;
  produced: number;
  demand: number;
  sold: number;
  /** 買えなかった個数。定格を超えた分、人手が足りない分、欠品した分の順に分ける。 */
  lackOfShops: number;
  lackOfStaff: number;
  lackOfStock: number;
  /** 工場が出荷した個数と、個数に空いた道の時間を掛けた合計。後者から台数を求める。 */
  shipped: number;
  hauled: number;
  /** 工場が出荷した先の店の数。後で店がなくなっても変えない。 */
  destinations: number;
  /** 同じ道路に接する工場を合わせた在庫が、出荷の後も残った理由。残らなければ null。 */
  leftover: Leftover | null;
  /** 店の注文と、満たせなかった理由。満たせたら null。 */
  ordered: number;
  shortage: Shortage | null;
  discarded: number;
  closing: number;
};

const COUNTS = [
  "power",
  "opening",
  "broughtIn",
  "arrived",
  "returned",
  "produced",
  "demand",
  "sold",
  "lackOfShops",
  "lackOfStaff",
  "lackOfStock",
  "shipped",
  "hauled",
  "ordered",
  "discarded",
  "closing",
] as const satisfies readonly (keyof BusinessMonth)[];

export type MonthReport = {
  /** 計算した月。翌月へ進む前の GameState.month。 */
  month: number;
  /** その月に廃止した事業所も含む。 */
  rows: Map<number, BusinessMonth>;
  /**
   * 全市の合計。outside は商圏に店がない住民の需要で、demand に含まない。
   * carried と inTransit は月初と月末の輸送中、lost は工場に戻せずに捨てた個数で、discarded に含まない。
   */
  totals: Record<(typeof COUNTS)[number] | "outside" | "carried" | "lost" | "inTransit", number>;
};

/** 前月の出荷を片付けた結果。生産と販売の計算の前に、台帳へ反映してある。 */
export type Received = {
  /** 到着と返送を入れる前の、事業所ごとの在庫。 */
  opening: ReadonlyMap<number, number>;
  /** 月初の輸送中の個数。 */
  carried: number;
  arrived: ReadonlyMap<number, number>;
  returned: ReadonlyMap<number, number>;
  lost: number;
};

/** 版1には輸送中の一覧がない。 */
export const INVENTORY_VERSION = 2;
/**
 * 読み込める次の番号の上限。遊んで届く数ではないため、超えた台帳は壊れたデータと同じに扱う。
 * 遊んでいる間に超えたときも、次の読込で在庫を止め、番号が安全な整数を超える前に発番を終える。
 */
const MAX_NEXT_ID = 2 ** 50;
/**
 * 読み込める在庫と輸送中の合計の上限。256マスを最大の工場で埋めても約22億個なので、遊んで届く数ではない。
 * ここまでなら、到着で1か所に集まり、道の時間を掛けても、安全な整数に収まる。
 */
const MAX_GOODS = 2 ** 34;

/** 用途番号から、工場か商店かと、定格の月産・月販、保管上限を求める。ほかの用途は null。 */
export function businessSpec(
  tile: number,
): { kind: BusinessKind; monthly: number; storage: number } | null {
  const kind =
    tile >= TileType.INDUSTRIAL_L1 && tile <= TileType.INDUSTRIAL_L4
      ? "factory"
      : tile >= TileType.COMMERCIAL_L1 && tile <= TileType.COMMERCIAL_L4
        ? "shop"
        : null;
  if (!kind) return null;
  const { perJob, storageMonths } = INVENTORY_MODEL[kind];
  const monthly = JOB_CAPACITY[tile] * perJob;
  return { kind, monthly, storage: monthly * storageMonths };
}

function emptyInventory(n: number): Inventory {
  return {
    n,
    nextId: 1,
    businesses: new Map(),
    at: new Map(),
    opened: new Map(),
    closed: [],
    transit: [],
  };
}

/** 新しい番号で登録する。工場は空、商店は保管上限まで持ち込んで始める。 */
function register(inventory: Inventory, x: number, z: number, tile: number): Business | null {
  const spec = businessSpec(tile);
  if (!spec) return null;
  const { kind, storage } = spec;
  const business = { id: inventory.nextId++, x, z, kind, stock: kind === "shop" ? storage : 0 };
  inventory.businesses.set(business.id, business);
  inventory.at.set(z * inventory.n + x, business.id);
  return business;
}

/**
 * 地図にある工場と商店を z・x 順に登録する。新しい都市、在庫の項目がない旧データ、
 * 地図へ直接書き込んで作る計測用の都市で使う。
 */
export function createInventory(map: readonly (readonly number[])[]): Inventory {
  const inventory = emptyInventory(map.length);
  map.forEach((row, z) => row.forEach((tile, x) => register(inventory, x, z, tile)));
  return inventory;
}

/** 建設したとき。工場と商店でなければ何もしない。 */
export function openBusiness(inventory: Inventory, x: number, z: number, tile: number): void {
  closeBusiness(inventory, x, z);
  const business = register(inventory, x, z, tile);
  if (business) inventory.opened.set(business.id, business.stock);
}

/** 撤去、焼失、空き地への降格のとき。残品は廃棄になる。 */
export function closeBusiness(inventory: Inventory, x: number, z: number): void {
  const { businesses, at, closed, n } = inventory;
  const business = businesses.get(at.get(z * n + x) ?? 0);
  if (!business) return;
  businesses.delete(business.id);
  at.delete(z * n + x);
  closed.push(business);
}

export type MonthSite = Pick<CommuteSite, "map" | "allowed"> & {
  /** 確定した通勤の割り当て。 */
  flows: readonly Pick<CommuteFlow, "job" | "workers">[];
  month: number;
};

/**
 * 1か月の生産と販売を在庫に反映する。月末の災害と降格を待って、closeMonth で締める。
 * 個数はすべて整数で、割り算は最後に一度だけ切り捨てる。
 * 配送を行う月は、先に台帳へ入れた到着と返送を received で受け取る。
 */
export function runMonth(inventory: Inventory, site: MonthSite, received?: Received): MonthReport {
  const { map, flows, month } = site;
  const { businesses, opened, n } = inventory;
  const { roads, roadAt, links, access } = roadAccess(site);

  // 職場側の道路ごとの求人と到着人数。住宅側の道路ごとの需要。
  const positions = new Float64Array(roads.length);
  const needs = new Float64Array(roads.length);
  const arrivals = new Float64Array(roads.length);
  let outside = 0;
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const tile = map[z][x];
      if (tile <= 0) continue;
      const road = access[z * n + x];
      const need = (POPULATION_TABLE[tile] ?? 0) * INVENTORY_MODEL.demandPerResident;
      if (road < 0) outside += need;
      else {
        needs[road] += need;
        positions[road] += JOB_CAPACITY[tile] ?? 0;
      }
    }
  for (const { job, workers } of flows) arrivals[roadAt[job]] += workers;

  const rows: MonthReport["rows"] = new Map();
  /** 番号の昇順。以下の添字は、この並びの順番を指す。 */
  const shops: { business: Business; row: BusinessMonth; monthly: number }[] = [];
  /** 道路ごとの最後の商店と、同じ道路の1つ前の商店。なければ -1。 */
  const lastShop = new Int32Array(roads.length).fill(-1);
  const previous = new Int32Array(businesses.size);
  for (const business of businesses.values()) {
    const { id, x, z, kind, stock } = business;
    const spec = businessSpec(map[z][x]);
    const road = access[z * n + x];
    const total = road < 0 ? 0 : positions[road];
    const present = total ? Math.min(arrivals[road], total) : 0;
    const broughtIn = opened.get(id) ?? 0;
    const row = blankRow(kind, (received?.opening.get(id) ?? stock) - broughtIn, broughtIn);
    row.arrived = received?.arrived.get(id) ?? 0;
    row.returned = received?.returned.get(id) ?? 0;
    row.road = road >= 0;
    rows.set(id, row);
    // 台帳と地図がずれた事業所は動かさず、在庫も変えない。保存したデータは読込時の検査で見つかる。
    if (spec?.kind !== kind || !total) continue;
    row.rate = present / total;
    row.staffed = Math.floor((spec.monthly * present) / total);
    if (kind === "factory") {
      const jobs = JOB_CAPACITY[map[z][x]];
      row.power = Math.floor((jobs * DELIVERY_MODEL.powerPerJob * present) / total);
      row.produced = Math.min(row.staffed, Math.max(0, spec.storage - stock));
      business.stock += row.produced;
      continue;
    }
    previous[shops.length] = lastShop[road];
    lastShop[road] = shops.length;
    shops.push({ business, row, monthly: spec.monthly });
  }

  // 住宅側の道路ごとに、商圏の中の店へ求人の比で分ける。定格は求人に比例する。
  // 256マスでは住宅側の道路が1万を超えるため、探索に使う配列は使い回す。
  const weights = Float64Array.from(shops, ({ monthly }) => monthly);
  const demand = new Float64Array(shops.length);
  const found = new Int32Array(shops.length);
  const queue = new Int32Array(roads.length);
  const seen = new Int32Array(roads.length).fill(-1);
  for (let home = 0; home < roads.length; home++) {
    const need = needs[home];
    if (!need) continue;
    let shopCount = 0;
    let total = 0;
    queue[0] = home;
    seen[home] = home;
    let reached = 1;
    for (let distance = 0, at = 0; at < reached; distance++) {
      // ここまでに並んだ道路が、住宅側の道路から distance 辺の範囲。
      for (const end = reached; at < end; at++) {
        const road = queue[at];
        for (let shop = lastShop[road]; shop >= 0; shop = previous[shop]) {
          found[shopCount++] = shop;
          total += weights[shop];
        }
        if (distance === INVENTORY_MODEL.shopReach) continue;
        for (let side = 0; side < 4; side++) {
          const next = links[road * 4 + side];
          if (next < 0 || seen[next] === home) continue;
          seen[next] = home;
          queue[reached++] = next;
        }
      }
    }
    if (!shopCount) {
      outside += need;
      continue;
    }
    const near = found.subarray(0, shopCount);
    let rest = need;
    for (const shop of near) {
      const share = Math.floor((need * weights[shop]) / total);
      demand[shop] += share;
      rest -= share;
    }
    if (!rest) continue;
    // 余りは店の数より少ない。番号順に1個ずつ配り、配り始める店を月ごとにずらす。
    near.sort();
    for (let i = 0; i < rest; i++) demand[near[(month + i) % shopCount]]++;
  }

  shops.forEach(({ business, row, monthly }, shop) => {
    row.demand = demand[shop];
    const within = Math.min(row.demand, monthly);
    const served = Math.min(within, row.staffed);
    row.sold = Math.min(served, business.stock);
    row.lackOfShops = row.demand - within;
    row.lackOfStaff = within - served;
    row.lackOfStock = served - row.sold;
    business.stock -= row.sold;
  });
  const { carried = 0, lost = 0 } = received ?? {};
  return { month, rows, totals: { ...zeros(), outside, carried, lost, inTransit: 0 } };
}

/** 来た客のうち、欠品せずに買えた割合。客が来ないか、働き手がいなければ1。税と店の成長に使う。 */
export function supplyRate({
  sold,
  lackOfStock,
}: Pick<BusinessMonth, "sold" | "lackOfStock">): number {
  return lackOfStock ? sold / (sold + lackOfStock) : 1;
}

/**
 * 今ある商店のマスごとに、税とレベルが上がる確率に掛ける倍率を求める。販売の計算の後、成長の前に呼ぶ。
 * 客が1人も来なかった店は、税を減らさず、成長だけを止める。
 */
export function salesFactors(
  { businesses, n }: Inventory,
  { rows }: Pick<MonthReport, "rows">,
): SalesFactors {
  const tax = new Float64Array(n * n).fill(1);
  const growth = new Float64Array(n * n).fill(1);
  for (const { id, x, z, kind } of businesses.values()) {
    const row = rows.get(id);
    if (kind !== "shop" || !row) continue;
    const at = z * n + x;
    tax[at] = supplyRate(row);
    growth[at] = row.demand ? tax[at] : 0;
  }
  return { tax, growth };
}

const zeros = () => ({
  power: 0,
  opening: 0,
  broughtIn: 0,
  arrived: 0,
  returned: 0,
  produced: 0,
  demand: 0,
  sold: 0,
  lackOfShops: 0,
  lackOfStaff: 0,
  lackOfStock: 0,
  shipped: 0,
  hauled: 0,
  ordered: 0,
  discarded: 0,
  closing: 0,
});
const blankRow = (kind: BusinessKind, opening: number, broughtIn: number): BusinessMonth => ({
  kind,
  rate: 0,
  staffed: 0,
  destinations: 0,
  leftover: null,
  road: false,
  shortage: null,
  ...zeros(),
  opening,
  broughtIn,
});

/**
 * 計算の前後に廃止した分の廃棄と、月末の在庫と輸送中を入れて月報を締める。
 * 月末に焼失した工場がその月に出荷した商品は、廃棄ではなく輸送中に残る。
 */
export function closeMonth(
  inventory: Inventory,
  { month, rows: running, totals }: MonthReport,
): MonthReport {
  const { businesses, opened, closed, transit } = inventory;
  const rows: MonthReport["rows"] = new Map();
  for (const { id, kind, stock } of closed) {
    const broughtIn = opened.get(id) ?? 0;
    // 計算の前に廃止した事業所は、生産も販売もしていない。
    const row = running.get(id) ?? blankRow(kind, stock - broughtIn, broughtIn);
    row.discarded = stock;
    rows.set(id, row);
  }
  for (const { id, stock } of businesses.values()) {
    const row = running.get(id);
    if (!row) continue;
    row.closing = stock;
    rows.set(id, row);
  }
  for (const row of rows.values()) for (const key of COUNTS) totals[key] += row[key];
  totals.inTransit = transit.reduce((sum, { amount }) => sum + amount, 0);
  opened.clear();
  closed.length = 0;
  return { month, rows, totals };
}

/**
 * 項目名を繰り返さず、番号、マス番号（z * n + x）、在庫の順に並べる。
 * 月報を締める前に開業した店と工場はまだ売買していないため、番号だけ残せば在庫が持ち込み数になる。
 * 輸送中の商品は、工場の番号、店の番号、個数の順。経路と道路の負荷は、地図から求め直す。
 */
export function writeInventory({ nextId, businesses, n, opened, closed, transit }: Inventory) {
  const pack = (list: Iterable<Business>, wanted: BusinessKind) => {
    const packed: number[] = [];
    for (const { id, x, z, kind, stock } of list)
      if (kind === wanted) packed.push(id, z * n + x, stock);
    return packed;
  };
  return {
    version: INVENTORY_VERSION,
    nextId,
    factories: pack(businesses.values(), "factory"),
    shops: pack(businesses.values(), "shop"),
    opened: [...opened.keys()],
    closedFactories: pack(closed, "factory"),
    closedShops: pack(closed, "shop"),
    transit: transit.flatMap(({ factory, shop, amount }) => [factory, shop, amount]),
  };
}

/** 保存した台帳を地図と照合して読む。1か所でも合わなければ null を返し、補充も修復もしない。 */
export function readInventory(raw: unknown, map: readonly (readonly number[])[]): Inventory | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { version, nextId, opened, ...lists } = raw as Record<string, unknown>;
  if ((version !== 1 && version !== INVENTORY_VERSION) || !isCount(nextId) || nextId > MAX_NEXT_ID)
    return null;
  const n = map.length;
  const found: Business[] = [];
  const closed: Business[] = [];
  const at = new Map<number, number>();
  const stocks = new Map<number, number>();
  for (const [kind, list, open] of [
    ["factory", lists.factories, true],
    ["shop", lists.shops, true],
    ["factory", lists.closedFactories, false],
    ["shop", lists.closedShops, false],
  ] as const) {
    if (!Array.isArray(list) || list.length % 3) return null;
    for (let i = 0; i < list.length; i += 3) {
      const [id, cell, stock]: unknown[] = list.slice(i, i + 3);
      if (!isCount(id) || !id || id >= nextId || stocks.has(id)) return null;
      if (!isCount(cell) || cell >= n * n || !isCount(stock)) return null;
      const [x, z] = [cell % n, Math.floor(cell / n)];
      stocks.set(id, stock);
      (open ? found : closed).push({ id, x, z, kind, stock });
      if (!open) continue;
      if (at.has(cell) || businessSpec(map[z][x])?.kind !== kind) return null;
      at.set(cell, id);
    }
  }
  const placed = map.reduce((sum, row) => sum + row.filter((tile) => businessSpec(tile)).length, 0);
  if (found.length !== placed || !Array.isArray(opened)) return null;
  const broughtIn = new Map<number, number>();
  for (const id of opened) {
    const stock = stocks.get(id);
    if (stock === undefined || broughtIn.has(id)) return null;
    broughtIn.set(id, stock);
  }
  const kinds = new Map([...found, ...closed].map(({ id, kind }) => [id, kind]));
  const transit = version === 1 ? [] : readTransit(lists.transit, nextId, kinds);
  if (!transit) return null;
  const goods = [...found, ...closed].reduce((sum, { stock }) => sum + stock, 0);
  if (transit.reduce((sum, { amount }) => sum + amount, goods) > MAX_GOODS) return null;
  for (const list of [found, closed]) list.sort((a, b) => a.id - b.id);
  return {
    ...emptyInventory(n),
    nextId,
    businesses: new Map(found.map((business) => [business.id, business])),
    at,
    opened: broughtIn,
    closed,
    transit,
  };
}

/** 輸送中の一覧。kinds にない番号は、以前になくなった事業所を指す正しいデータとして残す。 */
function readTransit(
  list: unknown,
  nextId: number,
  kinds: ReadonlyMap<number, BusinessKind>,
): Shipment[] | null {
  if (!Array.isArray(list) || list.length % 3) return null;
  const transit: Shipment[] = [];
  for (let i = 0; i < list.length; i += 3) {
    const [factory, shop, amount]: unknown[] = list.slice(i, i + 3);
    if (!isCount(factory) || !isCount(shop) || !isCount(amount)) return null;
    if (!factory || !shop || !amount || factory === shop) return null;
    if (factory >= nextId || shop >= nextId) return null;
    if ((kinds.get(factory) ?? "factory") !== "factory") return null;
    if ((kinds.get(shop) ?? "shop") !== "shop") return null;
    transit.push({ factory, shop, amount });
  }
  transit.sort((a, b) => a.factory - b.factory || a.shop - b.shop);
  const twice = transit.some(
    ({ factory, shop }, i) => transit[i - 1]?.factory === factory && transit[i - 1].shop === shop,
  );
  return twice ? null : transit;
}

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

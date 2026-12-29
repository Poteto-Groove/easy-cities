import type { CommuteSite } from "./commute";
import { INVENTORY_MODEL, TileType } from "./constants";
import { outlook, truckCount } from "./delivery";
import {
  businessSpec,
  supplyRate,
  type BusinessKind,
  type BusinessMonth,
  type Inventory,
  type Leftover,
  type MonthReport,
  type Shortage,
} from "./inventory";

/** 画面に出す値の元。どの関数も読むだけで、都市も乱数も変えない。 */
export type StockSource = {
  map: CommuteSite["map"];
  /** 川を越えて道路に接しないための判定。届く便を月次の計算と同じ規則で求める。 */
  allowed?: CommuteSite["allowed"];
  /** 在庫データを読めない間は null。 */
  inventory: Inventory | null;
  report: MonthReport | null;
  /** 前月に欠品で減った税収（円）。分からない間は null。 */
  lostTax?: number | null;
};
/** 確認欄で見ている工場か商店。在庫データを読めない間は番号がない。 */
export type StockTarget = { x: number; z: number; id: number | null };
/** 1行分の数。unit を省くと「個」。hint は、0でないときに添える理由と対策。 */
export type StockRow = { label: string; amount: number; unit?: string; hint?: string };
/** 商店の税収の、欠品がない場合に対する割合。note は、0%のときも添える説明。 */
export type ShopTax = { percent: number; note: string };
export type BusinessView = {
  name: string;
  /** 在庫データを読めない間は null。 */
  stock: { amount: number; storage: number } | null;
  /** 前月の結果。月報がない間と、前月の計算より後に開業した間は null。 */
  last: {
    month: string;
    rate: number;
    note: string;
    rows: StockRow[];
    /** 工場は null。 */
    tax: ShopTax | null;
  } | null;
};
/** 出荷しきれない理由か、注文に足りない理由。困りごとでなければ alert は false。 */
export type DeliveryReason = { title: string; text: string; alert: boolean };
export type DeliveryView = {
  /** 前月の配送。月報がない間と、前月の計算より後に開業した間は null。 */
  last: { rows: StockRow[]; reason: DeliveryReason | null } | null;
  /** 輸送中の一覧と今の地図から求めた、次の月次更新で動く個数。 */
  next: StockRow[];
};
export type CityDeliveryView = { inTransit: number; last: StockRow[] | null };
export type CityStockView = {
  factories: number;
  fullFactories: number;
  shops: number;
  emptyShops: number;
  last: { month: string; rows: StockRow[] } | null;
};

export const NO_REPORT = "次の月次更新後に表示";
export const SALES_EFFECT =
  "欠品した商店は、その分だけ税が減り、育ちにくくなります。トラックは道路を混ませます";
const NAMES: Record<BusinessKind, string> = { factory: "工場", shop: "商店" };
const LEFTOVERS: Record<Leftover, string> = {
  road: "店までの道がない",
  staff: "働き手がいないため、運べない",
  power: "運搬力が足りない",
  late: "配送の手配が間に合わない。来月に改めて出荷します",
  met: "店の注文を満たした",
};
const SHORTAGES: Record<Shortage, string> = {
  road: "工場までの道がない",
  late: "配送の手配が間に合わない。来月に改めて注文します",
  stock: "工場の在庫が足りない",
  power: "運搬力が足りない",
};

/** GameState.month を、都市の開始を2026年1月とする年月にする。 */
export function monthText(month: number): string {
  const passed = Math.max(0, month - 1);
  return `${2026 + Math.floor(passed / 12)}年 ${(passed % 12) + 1}月`;
}

/** そのマスの工場か商店。ほかの用途と地図の外は null。 */
export function targetAt(
  { map, inventory }: Pick<StockSource, "map" | "inventory">,
  x: number,
  z: number,
): StockTarget | null {
  if (!businessSpec(map[z]?.[x] ?? 0)) return null;
  if (!inventory) return { x, z, id: null };
  const id = inventory.at.get(z * inventory.n + x);
  return id === undefined ? null : { x, z, id };
}

/** 確認欄に出す値。撤去や焼失でなくなったか、同じ場所の別の事業所に替わっていれば null。 */
export function viewBusiness(source: StockSource, target: StockTarget): BusinessView | null {
  const { map, inventory, report } = source;
  const { x, z, id } = target;
  if (targetAt(source, x, z)?.id !== id) return null;
  const tile = map[z][x];
  const spec = businessSpec(tile);
  if (!spec) return null;
  // 用途番号の1の位が段階を表す。
  const name = `${NAMES[spec.kind]}　Lv. ${tile % 10}`;
  const business = id === null ? undefined : inventory?.businesses.get(id);
  if (!business) return { name, stock: null, last: null };
  const row = report?.rows.get(business.id);
  return {
    name,
    stock: { amount: business.stock, storage: spec.storage },
    last: report && row ? { month: monthText(report.month), ...lastMonth(row, tile) } : null,
  };
}

function lastMonth(row: BusinessMonth, tile: number) {
  // 働き手がそろうまで100%と表示しない。先に丸めるのは、29%が計算の誤差で28%になるのを防ぐため。
  const rate = Math.floor(Math.round(row.rate * 1e6) / 1e4);
  if (row.kind === "factory")
    return {
      rate,
      note: factoryNote(row),
      rows: [{ label: "生産", amount: row.produced }],
      tax: null,
    };
  return {
    rate,
    note: "",
    rows: [
      { label: "需要", amount: row.demand },
      { label: "販売", amount: row.sold },
      ...unmet(row),
    ],
    tax: shopTax(row, tile < TileType.COMMERCIAL_L4),
  };
}

/**
 * 切り捨てるので、欠品があれば100%にならない。1個でも売れれば1%以上にする。
 * 最大レベルの店はもう育たないので、canGrow を false にして成長の説明を省く。
 */
function shopTax(row: BusinessMonth, canGrow: boolean): ShopTax {
  // わずかに足すのは、29%が計算の誤差で28%になるのを防ぐため。
  const percent = Math.max(row.sold ? 1 : 0, Math.floor(supplyRate(row) * 100 + 1e-9));
  if (!row.demand) {
    const cause = `${row.road ? "" : "道路がなく、"}${canGrow ? "客が来ないため、店は育ちません" : "客が来ません"}`;
    const remedy = row.road ? "近くに住宅を増やしましょう" : "店の近くまで道路を通しましょう";
    return { percent, note: `${cause}。${remedy}` };
  }
  if (!row.lackOfStock) return { percent, note: "" };
  return {
    percent,
    note: canGrow ? "欠品した分だけ税が減り、店が育ちにくくなります" : "欠品した分だけ税が減ります",
  };
}

/** 工場が止まった理由。能力より生産が少なければ満庫、能力そのものがなければ人手不足。 */
function factoryNote({ produced, staffed, rate }: BusinessMonth): string {
  if (!staffed) return "人手不足で停止。道路と、働き手の通いやすさを確かめましょう";
  if (!produced) return "満庫で停止。倉庫が空くと、生産を再開します";
  if (produced < staffed) return "月の途中で満庫になり停止。倉庫が空くと、生産を再開します";
  return rate < 1 ? "稼働中。働き手が増えると、生産も増えます" : "稼働中";
}

/** 買えなかった個数の合計と、店が足りない、人手不足、欠品の順に分けた内訳。 */
function unmet({
  lackOfShops,
  lackOfStaff,
  lackOfStock,
}: Pick<BusinessMonth, "lackOfShops" | "lackOfStaff" | "lackOfStock">): StockRow[] {
  return [
    { label: "買えなかった", amount: lackOfShops + lackOfStaff + lackOfStock },
    { label: "うち店が足りない", amount: lackOfShops, hint: "近くに商業区を増やしましょう" },
    { label: "うち人手不足", amount: lackOfStaff, hint: "店に通勤しやすくしましょう" },
    {
      label: "うち欠品",
      amount: lackOfStock,
      hint: "工場から届く商品が足りません。工場と、そこまでの道路を確かめましょう",
    },
  ];
}

/**
 * 確認欄に出す配送の値。viewBusiness が null の事業所と、在庫データを読めない間は null。
 * 地図全体の道路を調べるため、開いたときと月が替わったときだけ呼ぶ。
 */
export function viewDelivery(source: StockSource, target: StockTarget): DeliveryView | null {
  const { map, allowed, inventory, report } = source;
  const { x, z, id } = target;
  if (!inventory || id === null || targetAt(source, x, z)?.id !== id) return null;
  const kind = inventory.businesses.get(id)?.kind;
  if (!kind) return null;
  const { arriving, cut, gone } = outlook({ map, allowed, inventory }, id);
  const row = report?.rows.get(id);
  return {
    last: row ? (kind === "factory" ? shippedLastMonth(row) : arrivedLastMonth(row)) : null,
    next: [
      ...(kind === "shop" ? [{ label: "次に届く見込み", amount: arriving }] : []),
      ...[
        { label: "道が切れたため工場に戻る見込み", amount: cut },
        { label: "店がなくなったため工場に戻る見込み", amount: gone },
      ].filter(({ amount }) => amount),
    ],
  };
}

function shippedLastMonth({ shipped, destinations, hauled, leftover }: BusinessMonth) {
  return {
    rows: [
      { label: "出荷", amount: shipped },
      { label: "配送先の商店", amount: destinations, unit: "店" },
      { label: "トラック", amount: truckCount(hauled), unit: "台" },
    ],
    reason: leftover && {
      title: "出荷しきれない理由",
      text: LEFTOVERS[leftover],
      alert: leftover !== "met",
    },
  };
}

function arrivedLastMonth({ arrived, ordered, shortage }: BusinessMonth) {
  return {
    rows: [
      { label: "届いた商品", amount: arrived },
      { label: "注文", amount: ordered },
    ],
    reason: shortage && {
      title: "注文に足りない理由",
      text: SHORTAGES[shortage],
      alert: true,
    },
  };
}

/** 都市統計に出す全市の配送。在庫データを読めない間は null。 */
export function viewCityDelivery({
  inventory,
  report,
}: Pick<StockSource, "inventory" | "report">): CityDeliveryView | null {
  if (!inventory) return null;
  const inTransit = inventory.transit.reduce((sum, { amount }) => sum + amount, 0);
  if (!report) return { inTransit, last: null };
  const { shipped, hauled, returned, lost } = report.totals;
  return {
    inTransit,
    last: [
      { label: "出荷", amount: shipped },
      { label: "トラック", amount: truckCount(hauled), unit: "台" },
      { label: "返送", amount: returned, hint: "店か道がなくなり、工場に戻った分です" },
      {
        label: "返送の廃棄",
        amount: lost,
        hint: "工場が満庫か、工場もなくなり、捨てた分です",
      },
    ],
  };
}

/** 都市統計に出す全市の集計。在庫データを読めない間は null。 */
export function viewCity({ map, inventory, report, lostTax }: StockSource): CityStockView | null {
  if (!inventory) return null;
  const count = { factories: 0, fullFactories: 0, shops: 0, emptyShops: 0 };
  for (const { x, z, kind, stock } of inventory.businesses.values()) {
    if (kind === "shop") {
      count.shops++;
      if (!stock) count.emptyShops++;
      continue;
    }
    count.factories++;
    if (stock >= (businessSpec(map[z][x])?.storage ?? Infinity)) count.fullFactories++;
  }
  if (!report) return { ...count, last: null };
  const { totals } = report;
  return {
    ...count,
    last: {
      month: monthText(report.month),
      rows: [
        { label: "生産", amount: totals.produced },
        // 商圏外を含めると、下の販売、買えなかった分、商圏外の合計に一致する。
        { label: "需要（商圏外を含む）", amount: totals.demand + totals.outside },
        { label: "販売", amount: totals.sold },
        ...unmet(totals),
        {
          label: "商圏外",
          amount: totals.outside,
          hint: `道路沿い${INVENTORY_MODEL.shopReach}マス以内に店がない住民の分です`,
        },
        ...(lostTax == null ? [] : [{ label: "欠品で減った税収", amount: lostTax, unit: "円" }]),
      ],
    },
  };
}

import { INVENTORY_MODEL } from "./constants";
import {
  businessSpec,
  type BusinessKind,
  type BusinessMonth,
  type Inventory,
  type MonthReport,
} from "./inventory";

/** 画面に出す値の元。どの関数も読むだけで、都市も乱数も変えない。 */
export type StockSource = {
  map: readonly (readonly number[])[];
  /** 在庫データを読めない間は null。 */
  inventory: Inventory | null;
  report: MonthReport | null;
};
/** 確認欄で見ている工場か商店。在庫データを読めない間は番号がない。 */
export type StockTarget = { x: number; z: number; id: number | null };
/** 1行分の個数。hint は、買えなかった人がいるときの理由と対策。 */
export type StockRow = { label: string; amount: number; hint?: string };
export type BusinessView = {
  name: string;
  /** 在庫データを読めない間は null。 */
  stock: { amount: number; storage: number } | null;
  /** 前月の結果。月報がない間と、前月の計算より後に開業した間は null。 */
  last: { month: string; rate: number; note: string; rows: StockRow[] } | null;
};
export type CityStockView = {
  factories: number;
  fullFactories: number;
  shops: number;
  emptyShops: number;
  last: { month: string; rows: StockRow[] } | null;
};

export const NO_REPORT = "次の月次更新後に表示";
export const NO_EFFECT =
  "売上と欠品は、まだ税収と街の成長に影響しません。トラックは道路を混ませます";
const NAMES: Record<BusinessKind, string> = { factory: "工場", shop: "商店" };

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
    last: report && row ? { month: monthText(report.month), ...lastMonth(row) } : null,
  };
}

function lastMonth(row: BusinessMonth) {
  // 働き手がそろうまで100%と表示しない。先に丸めるのは、29%が計算の誤差で28%になるのを防ぐため。
  const rate = Math.floor(Math.round(row.rate * 1e6) / 1e4);
  if (row.kind === "factory")
    return { rate, note: factoryNote(row), rows: [{ label: "生産", amount: row.produced }] };
  return {
    rate,
    note: "",
    rows: [
      { label: "需要", amount: row.demand },
      { label: "販売", amount: row.sold },
      ...unmet(row),
    ],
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

/** 都市統計に出す全市の集計。在庫データを読めない間は null。 */
export function viewCity({ map, inventory, report }: StockSource): CityStockView | null {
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
      ],
    },
  };
}

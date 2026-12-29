import { roadAccess, type CommuteSite } from "./commute";
import { COMMUTE_MODEL, DELIVERY_MODEL, TileType } from "./constants";
import {
  businessSpec,
  runMonth,
  type Business,
  type BusinessMonth,
  type Inventory,
  type Leftover,
  type MonthReport,
  type MonthSite,
  type Received,
  type Shortage,
} from "./inventory";

const { minTime, powerPerTruck, carsPerTruck, maxRounds } = DELIVERY_MODEL;

/** 運搬力と台数を求めるときの時間。 */
const billed = (time: number) => Math.max(minTime, time);
/** 個数に空いた道の時間を掛けた合計から、画面に出すトラックの台数を求める。 */
export const truckCount = (hauled: number) => Math.ceil(hauled / powerPerTruck);

type Network = ReturnType<typeof roadNetwork>;
/** 通勤と同じ接続道路に、空いた道路を通る時間と、つながった道路どうしの番号を加える。 */
function roadNetwork(site: Pick<CommuteSite, "map" | "allowed">) {
  const { map } = site;
  const n = map.length;
  const { roads, links, access } = roadAccess(site);
  const cost = Uint8Array.from(roads, (id) =>
    map[Math.floor(id / n)][id % n] === TileType.ROAD
      ? COMMUTE_MODEL.trunkTime
      : COMMUTE_MODEL.localTime,
  );
  const group = new Int32Array(roads.length).fill(-1);
  roads.forEach((_, first) => {
    if (group[first] >= 0) return;
    group[first] = first;
    const connected = [first];
    for (const road of connected)
      for (let side = 0; side < 4; side++) {
        const next = links[road * 4 + side];
        if (next < 0 || group[next] >= 0) continue;
        group[next] = first;
        connected.push(next);
      }
  });
  const roadOf = ({ x, z }: Business) => access[z * n + x];
  const linked = (a: number, b: number) => a >= 0 && b >= 0 && group[a] === group[b];
  return {
    roads,
    links,
    cost,
    group,
    /** 事業所の接続道路。なければ -1。 */
    roadOf,
    linked,
    /** 輸送中の商品が店に届くか。出発した工場がなくなっていれば、道を問わず届くものとする。 */
    arrives: (source: Business | undefined, target: Business) =>
      !source || linked(roadOf(source), roadOf(target)),
  };
}

/**
 * 出荷元の道路から、空いた道での最短の経路を求める。出荷先の決定と道路の負荷で同じ規則を使う。
 * 同じ時間なら、番号の小さい出荷元と、番号の小さい1つ手前の道路を選ぶ。
 * levels は道路のマスごとの混雑の段階で、経路は変えず、通る時間だけを slow に求める。
 */
function pathFinder({ roads, links, cost }: Network, levels?: ArrayLike<number>) {
  const time = new Int32Array(roads.length).fill(-1);
  const slow = new Int32Array(roads.length);
  const origin = new Int32Array(roads.length).fill(-1);
  const via = new Int32Array(roads.length).fill(-1);
  const awaited = new Uint8Array(roads.length);
  const span = Math.max(COMMUTE_MODEL.trunkTime, COMMUTE_MODEL.localTime) + 1;
  const rings: number[][] = Array.from({ length: span }, () => []);
  const reached: number[] = [];
  const reach = (road: number, arrival: number) => {
    time[road] = arrival;
    rings[arrival % span].push(road);
    reached.push(road);
  };
  /** goals を渡すと、全部に着いた所で終える。結果は次に呼ぶまで使える。 */
  const search = (from: Iterable<number>, goals?: Iterable<number>) => {
    for (const road of reached) {
      time[road] = origin[road] = via[road] = -1;
      slow[road] = awaited[road] = 0;
    }
    for (const ring of rings) ring.length = 0;
    reached.length = 0;
    for (const road of from) {
      origin[road] = road;
      reach(road, 0);
    }
    let left = goals ? 0 : Infinity;
    for (const road of goals ?? []) {
      left++;
      awaited[road] = 1;
    }
    let open = reached.length;
    for (let now = 0; open && left; now++) {
      const ring = rings[now % span];
      open -= ring.length;
      for (const road of ring) {
        if (now) {
          // 1つ手前の道路は、もう確定している。隣はマス番号の昇順に並ぶ。
          for (let side = 0; side < 4; side++) {
            const last = links[road * 4 + side];
            if (last < 0 || time[last] < 0 || time[last] + cost[road] !== now) continue;
            if (origin[road] >= 0 && origin[road] <= origin[last]) continue;
            origin[road] = origin[last];
            via[road] = last;
          }
          slow[road] = slow[via[road]] + cost[road] * (levels?.[roads[road]] ?? 1);
        }
        if (awaited[road]) {
          awaited[road] = 0;
          left--;
        }
        for (let side = 0; side < 4; side++) {
          const next = links[road * 4 + side];
          // 通る時間は入る道路だけで決まるため、最初に着いた時間がいちばん短い。
          if (next < 0 || time[next] >= 0) continue;
          reach(next, now + cost[next]);
          open++;
        }
      }
      ring.length = 0;
    }
  };
  return { search, time, slow, origin, via };
}

type Town = {
  state: { map: CommuteSite["map"] };
  canDevelop?: CommuteSite["allowed"];
  inventory: Inventory | null;
};
/**
 * 輸送中のトラックが道路に加える負荷。マスごとの乗用車の台数で、なければ undefined。
 * 輸送中の一覧と今の地図だけから求めるため、開き直しても描き直しても同じ値になる。
 * 個数×時間を整数で足し、最後に一度だけ割るので、足す順序にもよらない。
 */
export function truckLoad({ state, canDevelop, inventory }: Town): Float64Array | undefined {
  if (!inventory?.transit.length) return undefined;
  const { map } = state;
  const network = roadNetwork({ map, allowed: canDevelop });
  /** 工場側の道路から、店側の道路ごとの個数。 */
  const trips = new Map<number, Map<number, number>>();
  for (const { factory, shop, amount } of inventory.transit) {
    const [source, target] = [factory, shop].map((id) => inventory.businesses.get(id));
    if (!source || !target) continue;
    const from = network.roadOf(source);
    const to = network.roadOf(target);
    if (!network.linked(from, to)) continue;
    const goals = trips.get(from) ?? new Map<number, number>();
    goals.set(to, (goals.get(to) ?? 0) + amount);
    trips.set(from, goals);
  }
  if (!trips.size) return undefined;
  const { search, time, via } = pathFinder(network);
  const hauled = new Float64Array(network.roads.length);
  for (const [from, goals] of trips) {
    search([from], goals.keys());
    for (const [to, amount] of goals) {
      const work = amount * billed(time[to]);
      for (let road = to; road >= 0; road = via[road]) hauled[road] += work;
    }
  }
  const load = new Float64Array(map.length ** 2);
  network.roads.forEach((id, road) => {
    load[id] = (hauled[road] * carsPerTruck) / powerPerTruck;
  });
  return load;
}

/** これから動く個数。arriving は店に届く分、cut は道が切れて、gone は店がなくなって工場に戻る分。 */
export type Outlook = { arriving: number; cut: number; gone: number };
/**
 * 事業所が出荷したか受け取る輸送中の商品を、今の地図のまま月が替わったときの行き先に分ける。
 * 読むだけで、在庫も輸送中も変えない。工場が満庫で捨てる分は予測しない。
 */
export function outlook(
  { map, allowed, inventory }: Pick<CommuteSite, "map" | "allowed"> & { inventory: Inventory },
  id: number,
): Outlook {
  const { businesses, transit } = inventory;
  const total: Outlook = { arriving: 0, cut: 0, gone: 0 };
  const trips = transit.filter(({ factory, shop }) => factory === id || shop === id);
  if (!trips.length) return total;
  const { arrives } = roadNetwork({ map, allowed });
  for (const { factory, shop, amount } of trips) {
    const target = businesses.get(shop);
    if (!target) total.gone += amount;
    else if (arrives(businesses.get(factory), target)) total.arriving += amount;
    else total.cut += amount;
  }
  return total;
}

/** 前月の出荷を店に入れる。店がないか道が切れていれば工場に戻し、入りきらない分を捨てる。 */
function receive(inventory: Inventory, { arrives }: Network, map: MonthSite["map"]) {
  const { businesses, transit } = inventory;
  const opening = new Map([...businesses].map(([id, { stock }]) => [id, stock]));
  const arrived = new Map<number, number>();
  const returned = new Map<number, number>();
  let carried = 0;
  let lost = 0;
  const put = (to: Business, amount: number, record: Map<number, number>) => {
    to.stock += amount;
    record.set(to.id, (record.get(to.id) ?? 0) + amount);
  };
  // 工場、店の番号順に並んでいるため、戻す順もこの順になる。
  for (const { factory, shop, amount } of transit) {
    carried += amount;
    const source = businesses.get(factory);
    const target = businesses.get(shop);
    if (target && arrives(source, target)) put(target, amount, arrived);
    else if (source) {
      const { storage } = businessSpec(map[source.z][source.x]) ?? { storage: 0 };
      const kept = Math.min(amount, Math.max(0, storage - source.stock));
      put(source, kept, returned);
      lost += amount - kept;
    } else lost += amount;
  }
  inventory.transit = [];
  return { opening, carried, arrived, returned, lost } satisfies Received;
}

/** 店の注文。left は、まだ出荷元が決まっていない個数。 */
type Order = {
  shop: number;
  row: BusinessMonth;
  road: number;
  left: number;
  /** 最後に選んだ出荷元で足りなかったもの。 */
  short: Shortage | null;
};
/** 同じ道路に接する工場をまとめた出荷元。 */
type Source = {
  road: number;
  factories: { business: Business; row: BusinessMonth }[];
  stock: number;
  power: number;
  /** 注文を満たしきれずに、その月の出荷を終えたとき、足りなかったもの。 */
  short: Shortage | null;
  lots: { shop: number; amount: number; time: number }[];
};

/**
 * 1つの出荷元の在庫と運搬力を、選んだ店の注文へ分ける。wanted は店の番号順。
 * 足りなければ全部の店を同じ割合に減らし、余りを1個ずつ、足りる店にだけ1巡して配る。
 */
function share(
  { stock, power }: Pick<Source, "stock" | "power">,
  wanted: readonly { left: number; time: number }[],
): { sent: number[]; short: Shortage | null } {
  let amount = 0;
  let work = 0;
  for (const { left, time } of wanted) {
    amount += left;
    work += left * time;
  }
  if (amount <= stock && work <= power)
    return { sent: wanted.map(({ left }) => left), short: null };
  // 割合の小さい方で決める。掛けると安全な整数を超えることがあるため、比べる間だけ BigInt にする。
  const byStock = BigInt(stock) * BigInt(work) <= BigInt(power) * BigInt(amount);
  const [open, total] = byStock ? [stock, amount] : [power, work];
  const sent = wanted.map(({ left }) => Math.floor((left * open) / total));
  let rest = stock;
  let reach = power;
  sent.forEach((each, i) => {
    rest -= each;
    reach -= each * wanted[i].time;
  });
  wanted.forEach(({ left, time }, i) => {
    if (sent[i] === left || !rest || reach < time) return;
    sent[i]++;
    rest--;
    reach -= time;
  });
  return { sent, short: byStock ? "stock" : "power" };
}

/** 決まった個数を、店の番号順に、番号の小さい工場の在庫から引き当てる。 */
function dispatch({ factories, lots }: Source, inventory: Inventory) {
  let at = 0;
  // 満たしきれなかった出荷元は二度と選ばれないため、同じ店が2回並ぶことはない。
  for (const { shop, amount, time } of lots.sort((a, b) => a.shop - b.shop))
    for (let left = amount; left > 0; ) {
      const { business, row } = factories[at];
      const taken = Math.min(left, business.stock);
      if (taken) {
        inventory.transit.push({ factory: business.id, shop, amount: taken });
        business.stock -= taken;
        row.shipped += taken;
        row.hauled += taken * time;
        row.destinations++;
        left -= taken;
      }
      if (!business.stock) at++;
    }
}

/** 店の空きを注文とし、工場の在庫から出荷する。届くのは翌月。 */
function ship(
  inventory: Inventory,
  { rows }: MonthReport,
  network: Network,
  { map, levels }: DeliverySite,
) {
  const { roadOf, group } = network;
  const orders: Order[] = [];
  const sources = new Map<number, Source>();
  /** 店のある道路網。注文のない店も含める。 */
  const shopping = new Set<number>();
  // 事業所は番号の昇順に並ぶ。注文も、出荷元の中の工場も、この順になる。
  for (const business of inventory.businesses.values()) {
    const { id, x, z, kind, stock } = business;
    const spec = businessSpec(map[z][x]);
    const row = rows.get(id);
    if (!row || spec?.kind !== kind) continue;
    const road = roadOf(business);
    if (kind === "shop") {
      if (road >= 0) shopping.add(group[road]);
      row.ordered = Math.max(0, spec.storage - stock);
      if (row.ordered) orders.push({ shop: id, row, road, left: row.ordered, short: null });
    } else if (road >= 0) {
      const source: Source = sources.get(road) ?? {
        road,
        factories: [],
        stock: 0,
        power: 0,
        short: null,
        lots: [],
      };
      source.factories.push({ business, row });
      source.stock += stock;
      source.power += row.power;
      sources.set(road, source);
    } else if (stock) row.leftover = "road";
  }
  /** 工場につながる道路網と、そのうち在庫のある工場につながるもの。 */
  const served = new Set([...sources.keys()].map((road) => group[road]));
  const stocked = new Set(
    [...sources.values()].filter(({ stock }) => stock).map(({ road }) => group[road]),
  );
  const openSources = () =>
    [...sources.values()].filter(({ short, stock, power }) => !short && stock > 0 && power > 0);

  const { search, time, slow, origin } = pathFinder(network, levels);
  for (let round = 0; round < maxRounds; round++) {
    const open = openSources();
    const waiting = orders.filter(({ left }) => left);
    if (!open.length || !waiting.length) break;
    search(open.map(({ road }) => road));
    const chosen = new Map<Source, Order[]>();
    for (const order of waiting) {
      const source = order.road < 0 ? undefined : sources.get(origin[order.road]);
      if (!source) continue;
      const list = chosen.get(source);
      if (list) list.push(order);
      else chosen.set(source, [order]);
    }
    if (!chosen.size) break;
    for (const [source, list] of chosen) {
      const amounts = share(
        source,
        list.map(({ left, road }) => ({ left, time: billed(slow[road]) })),
      );
      list.forEach((order, i) => {
        const amount = amounts.sent[i];
        order.left -= amount;
        order.short = amounts.short;
        source.stock -= amount;
        source.power -= amount * billed(slow[order.road]);
        if (amount) source.lots.push({ shop: order.shop, amount, time: billed(time[order.road]) });
      });
      source.short = amounts.short;
    }
  }

  // 打ち切ったときにだけ、注文の残る店につながる出荷元が選べるまま残る。
  const spare = new Set(openSources().map(({ road }) => group[road]));
  for (const { row, road, left, short } of orders) {
    if (!left) continue;
    const net = road < 0 ? -1 : group[road];
    if (!served.has(net)) row.shortage = "road";
    else if (spare.has(net)) row.shortage = "late";
    else row.shortage = short ?? (stocked.has(net) ? "power" : "stock");
  }
  /** 注文が残る店のある道路網。 */
  const unmet = new Set(
    orders.filter(({ left, road }) => left && road >= 0).map(({ road }) => group[road]),
  );
  for (const { road, factories, stock, short } of sources.values()) {
    if (!stock) continue;
    let leftover: Leftover = "met";
    if (!shopping.has(group[road])) leftover = "road";
    else if (factories.every(({ row }) => !row.power)) leftover = "staff";
    else if (short === "power") leftover = "power";
    else if (unmet.has(group[road])) leftover = "late";
    for (const { row } of factories) row.leftover = leftover;
  }
  for (const source of sources.values()) dispatch(source, inventory);
  inventory.transit.sort((a, b) => a.factory - b.factory || a.shop - b.shop);
}

export type DeliverySite = MonthSite & {
  /** 今月の通勤で決まった、マスごとの混雑の段階。 */
  levels: ArrayLike<number>;
};
/** 前月の出荷の到着と返送、生産、販売、今月の出荷の順に、1か月分を在庫に反映する。 */
export function runDelivery(inventory: Inventory, site: DeliverySite): MonthReport {
  const network = roadNetwork(site);
  const report = runMonth(inventory, site, receive(inventory, network, site.map));
  ship(inventory, report, network, site);
  return report;
}

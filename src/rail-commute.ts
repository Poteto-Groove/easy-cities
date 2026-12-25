import { COMMUTE_MODEL, RAIL_MODEL } from "./constants";
import { trackLength, type Rail } from "./rail";

/** 道路から歩ける駅。stop は道路に接する駅の通し番号、distance は道路の長さ。 */
export type Walk = { stop: number; distance: number };
/** 1本の路線への乗車。from と to は駅の基準マスの番号。 */
export type RailRide = { line: number; from: number; to: number };
/** 住宅側の道路から職場側の道路まで。sections は通る区間と向きの番号を進む順に並べたもの。 */
export type RailRoute = { job: number; time: number; rides: RailRide[]; sections: number[] };

/**
 * 乗車してから職場までの残り。time は乗車と乗換の時間を含み、最初の乗車の分は含まない。
 * to は降りる駅、next は乗り換える路線、end は最後に降りる駅。
 */
type Hop = {
  time: number;
  job: number;
  end: number;
  to: number;
  next: { line: number; hop: Hop } | null;
};
/** ある駅から乗るときの最短。left は乗換の回数、time は最初の乗車を含む。 */
type Departure = { time: number; left: number; line: number; hop: Hop };
type Line = {
  id: number;
  /** 停車駅の番号。道路に接しない駅も含む。 */
  stops: number[];
  /** 隣の停車駅までの長さ。線路が欠けていれば無限大。 */
  lengths: number[];
  /** 最初の区間の番号。区間 i の向きは、2倍して順方向が0、逆方向が1。 */
  first: number;
};

const ascending = (a: number, b: number) => a - b;
/** 同じ時間と職場なら、降りる駅と次の路線の番号が小さい方を先にする。 */
const along = (a: Hop, b: Hop): number =>
  a.to - b.to ||
  (a.next && b.next ? a.next.line - b.next.line || along(a.next.hop, b.next.hop) : 0);
const compare = (a: Hop, b: Hop) => a.time - b.time || a.job - b.job || along(a, b);
/**
 * 最短と、最後に降りる駅がそれと違う中での最短の2件を残す。
 * 乗った駅へ戻るだけの経路を除いても、次の候補が失われない。
 */
function keep(best: Hop[], hop: Hop) {
  const [top, second] = best;
  if (!top || compare(hop, top) < 0) {
    if (top && top.end !== hop.end) best[1] = top;
    best[0] = hop;
  } else if (hop.end !== top.end && (!second || compare(hop, second) < 0)) best[1] = hop;
}

/**
 * 鉄道で通える職場を、決められた回数までの乗換を含めて探す。
 * platforms は道路に接する駅の基準マス番号、walks は道路ごとの歩ける駅。
 * 路線がなければ null。
 */
export function railCommute(
  rail: Pick<Rail, "tracks" | "lines">,
  platforms: readonly number[],
  n: number,
  walks: readonly (readonly Walk[])[],
  jobs: Iterable<number>,
) {
  const { far } = COMMUTE_MODEL;
  const { boardTime, transferTime, maxTransfers, tilesPerTime, walkReach } = RAIL_MODEL;
  // 保存された順や名前で結果が変わらないよう、駅も路線も番号の順にそろえる。
  const sorted = [...rail.lines]
    .filter(({ stops }) => stops.length > 1)
    .sort((a, b) => a.id - b.id);
  if (!sorted.length) return null;
  const tiles = [
    ...new Set(sorted.flatMap(({ stops }) => stops.map(({ x, z }) => z * n + x))),
  ].sort(ascending);
  const nodeAt = new Map(tiles.map((id, node) => [id, node]));
  const tracks = new Map(rail.tracks.map((track) => [track.id, track]));
  /** 区間ごとの線路と定員、路線の順方向が線路の from から to へ向かうか。 */
  const sections: { track: number; along: boolean; seats: number }[] = [];
  /** 区間ごとの、路線の並び順。 */
  const owner: number[] = [];
  /** 駅ごとの、乗れる路線とその中での位置。 */
  const calls: { line: number; index: number }[][] = tiles.map(() => []);
  const lines = sorted.map((line, order): Line => {
    const stops = line.stops.map(({ x, z }) => nodeAt.get(z * n + x) ?? -1);
    stops.forEach((node, index) => calls[node].push({ line: order, index }));
    const first = sections.length;
    const lengths = line.tracks.slice(0, stops.length - 1).map((id, i) => {
      const track = tracks.get(id);
      const { x, z } = line.stops[i];
      owner.push(order);
      const { seats } = RAIL_MODEL.services[line.service];
      sections.push({ track: id, along: track?.from.x === x && track.from.z === z, seats });
      return track ? trackLength(track) : Infinity;
    });
    return { id: line.id, stops, lengths, first };
  });

  /** 道路に接する駅だけが持つ、降りてから歩ける職場。近い順、同じ近さなら番号の順。 */
  const exits: { job: number; distance: number }[][] = tiles.map(() => []);
  const nodeOf = platforms.map((id) => nodeAt.get(id) ?? -1);
  for (const job of [...jobs].sort(ascending))
    for (const { stop, distance } of walks[job])
      if (distance <= walkReach && nodeOf[stop] >= 0) exits[nodeOf[stop]].push({ job, distance });
  for (const list of exits) list.sort((a, b) => a.distance - b.distance);

  /** 残りの乗換回数、路線、駅の位置と長さの端数ごとの候補。 */
  type Table = Hop[][][];
  /**
   * 1路線を両方向に1回ずつたどり、各駅から乗るときの最短を求める。
   * 長さの端数は乗換後も持ち越し、全体で一度だけ切り上げる。
   */
  const sweep = (
    tables: Table[],
    left: number,
    order: number,
    nearest: Int32Array,
    full: Uint8Array,
  ) => {
    const { stops, lengths, first } = lines[order];
    const last = stops.length - 1;
    const best: Hop[][] = Array.from({ length: stops.length * tilesPerTime }, () => []);
    const alight = stops.flatMap((node) =>
      Array.from({ length: tilesPerTime }, (_, rest): Hop[] => {
        if (!left) {
          const exit = exits[node][nearest[node]];
          const time = (rest ? 1 : 0) + (exit?.distance ?? 0);
          return exit ? [{ time, job: exit.job, end: node, to: node, next: null }] : [];
        }
        const found: Hop[] = [];
        for (const { line, index } of calls[node])
          if (line !== order)
            for (const hop of tables[left - 1][line][index * tilesPerTime + rest])
              keep(found, {
                time: transferTime + hop.time,
                job: hop.job,
                end: hop.end,
                to: node,
                next: { line, hop },
              });
        return found;
      }),
    );
    for (const way of [0, 1]) {
      let ahead: Hop[][] = Array.from({ length: tilesPerTime }, () => []);
      for (let step = 1; step <= last; step++) {
        const from = way ? step : last - step;
        const to = way ? from - 1 : from + 1;
        const section = Math.min(from, to);
        const length = lengths[section];
        const open = length < Infinity && !full[(first + section) * 2 + way];
        ahead = ahead.map((_, rest) => {
          const here: Hop[] = [];
          if (!open) return here;
          const passed = Math.floor((rest + length) / tilesPerTime);
          const carry = (rest + length) % tilesPerTime;
          for (const hops of [alight[to * tilesPerTime + carry], ahead[carry]])
            for (const hop of hops)
              if (passed + hop.time <= far)
                keep(here, {
                  time: passed + hop.time,
                  job: hop.job,
                  end: hop.end,
                  to: hop.to,
                  next: hop.next,
                });
          for (const hop of here) keep(best[from * tilesPerTime + rest], hop);
          return here;
        });
      }
    }
    return best;
  };

  const all = lines.map((_, order) => order);
  const start: Table[] = [];
  const untouched = new Int32Array(tiles.length);
  const empty = new Uint8Array(sections.length * 2);
  for (let left = 0; left <= maxTransfers; left++)
    start.push(all.map((order) => sweep(start, left, order, untouched, empty)));

  /** 全員の割り当て1回分。満員の職場と区間を除きながら使う。 */
  const search = () => {
    const tables = start.map((table) => [...table]);
    const nearest = new Int32Array(tiles.length);
    const filled = new Set<number>();
    const full = new Uint8Array(sections.length * 2);
    let known = new Map<Hop, RailRoute>();
    /** 駅ごとの、そこから乗るときの最短。候補が変わるまで使い回す。 */
    let departures: (Departure | null | undefined)[] = [];
    /** 変わった路線だけを求め直し、値が変わった駅で乗り換えられる路線へ広げる。 */
    const refresh = (stale: Set<number>[]) => {
      known = new Map();
      departures = [];
      stale.forEach((orders, left) => {
        for (const order of orders) {
          const before = tables[left][order];
          const after = sweep(tables, left, order, nearest, full);
          tables[left][order] = after;
          if (left === maxTransfers) continue;
          after.forEach((hops, at) => {
            const old = before[at];
            if (hops.length === old.length && hops.every((hop, i) => !compare(hop, old[i]))) return;
            for (const { line } of calls[lines[order].stops[Math.floor(at / tilesPerTime)]])
              if (line !== order) stale[left + 1].add(line);
          });
        }
      });
    };
    const depart = (from: number) => {
      let best: Departure | null = null;
      for (const { line, index } of calls[from])
        for (let left = 0; left <= maxTransfers; left++) {
          const hop = tables[left][line][index * tilesPerTime].find(({ end }) => end !== from);
          if (!hop) continue;
          const time = boardTime + hop.time;
          const order =
            best &&
            (time - best.time || left - best.left || hop.job - best.hop.job || line - best.line);
          if (order === null || order < 0) best = { time, left, line, hop };
        }
      return best;
    };
    return {
      /** 満員になった職場と区間を、以後の候補から外す。 */
      close(jobs: Iterable<number>, crowded: Iterable<number>) {
        const stale = tables.map(() => new Set<number>());
        for (const job of jobs) {
          filled.add(job);
          for (const { stop } of walks[job]) {
            const node = nodeOf[stop];
            if (node < 0) continue;
            const before = nearest[node];
            while (filled.has(exits[node][nearest[node]]?.job)) nearest[node]++;
            if (nearest[node] !== before) for (const { line } of calls[node]) stale[0].add(line);
          }
        }
        for (const section of crowded) {
          full[section] = 1;
          for (const orders of stale) orders.add(owner[Math.floor(section / 2)]);
        }
        if (stale.some((orders) => orders.size)) refresh(stale);
      },
      /** 満員の区間だけを空きに戻す。職場の空きは変えない。 */
      reopen() {
        full.fill(0);
        refresh(tables.map(() => new Set(all)));
      },
      /**
       * 空きのある職場までの最短。同じ時間なら乗換の少ない方、
       * 次に職場、路線、乗車駅、降車駅の番号が小さい方。
       */
      find(home: number) {
        let best: (Departure & { from: number }) | null = null;
        for (const { stop, distance } of walks[home]) {
          const from = nodeOf[stop];
          if (distance > walkReach || from < 0) continue;
          let found = departures[from];
          if (found === undefined) departures[from] = found = depart(from);
          const time = found ? distance + found.time : Infinity;
          if (!found || time > far) continue;
          const order =
            best &&
            (time - best.time ||
              found.left - best.left ||
              found.hop.job - best.hop.job ||
              found.line - best.line ||
              from - best.from);
          if (order === null || order < 0) best = { ...found, time, from };
        }
        return best;
      },
      /** find の結果を、乗車ごとの駅と通る区間に展開する。 */
      expand({ time, line, from, hop }: { time: number; line: number; from: number; hop: Hop }) {
        const same = known.get(hop);
        if (same) return { ...same, time };
        const route: RailRoute = { job: hop.job, time, rides: [], sections: [] };
        let at = from;
        let ride: Hop["next"] = { line, hop };
        while (ride) {
          const { id, stops, first } = lines[ride.line];
          const { to, next }: Hop = ride.hop;
          route.rides.push({ line: id, from: tiles[at], to: tiles[to] });
          const [a, b] = [stops.indexOf(at), stops.indexOf(to)];
          for (let i = a; i < b; i++) route.sections.push((first + i) * 2);
          for (let i = a; i > b; i--) route.sections.push((first + i - 1) * 2 + 1);
          at = to;
          ride = next;
        }
        known.set(hop, route);
        return route;
      },
    };
  };
  return { sections, search };
}

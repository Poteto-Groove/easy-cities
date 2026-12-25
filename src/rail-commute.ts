import { COMMUTE_MODEL, RAIL_MODEL } from "./constants";
import { trackLength, type Rail } from "./rail";

/** 道路から歩ける駅。stop は駅の通し番号（マス番号の昇順）、distance は道路の長さ。 */
export type Walk = { stop: number; distance: number };
/** 直通の1乗車。from と to は駅の基準マスの番号。 */
export type RailRide = { line: number; from: number; to: number };
/** 住宅側の道路から、空きのある職場側の道路まで。 */
export type RailRoute = RailRide & { job: number; time: number };

/** 住宅からの徒歩を除いた、ある駅から乗るときの最短。 */
type Leg = { time: number; job: number; to: number };
type Line = { id: number; stops: { stop: number; at: number }[] };

const ascending = (a: number, b: number) => a - b;

/**
 * 直通の鉄道で通える職場を探す。乗換はしない。
 * stations は道路に接する駅の基準マス番号、walks は道路ごとの歩ける駅。
 * 通える路線がなければ null。
 */
export function railCommute(
  rail: Pick<Rail, "tracks" | "lines">,
  stations: readonly number[],
  n: number,
  walks: readonly (readonly Walk[])[],
  jobs: Iterable<number>,
) {
  const { far } = COMMUTE_MODEL;
  const { boardTime, tilesPerTime, walkReach } = RAIL_MODEL;
  const stopAt = new Map(stations.map((id, stop) => [id, stop]));
  const tracks = new Map(rail.tracks.map((track) => [track.id, track]));
  const lines: Line[] = [];
  /** 駅ごとの、乗れる路線とその中での位置。 */
  const boarding: { line: number; index: number }[][] = stations.map(() => []);
  // 保存された順や名前で結果が変わらないよう、番号の順にそろえる。
  for (const line of [...rail.lines].sort((a, b) => a.id - b.id)) {
    const stops: Line["stops"] = [];
    let at = 0;
    line.stops.forEach(({ x, z }, i) => {
      if (i) {
        const track = tracks.get(line.tracks[i - 1]);
        at += track ? trackLength(track) : Infinity;
      }
      // 道路に接しない駅は、通過はできるが乗り降りできない。
      const stop = stopAt.get(z * n + x);
      if (stop !== undefined) stops.push({ stop, at });
    });
    if (stops.length < 2) continue;
    stops.forEach(({ stop }, index) => boarding[stop].push({ line: lines.length, index }));
    lines.push({ id: line.id, stops });
  }
  if (!lines.length) return null;

  /** 駅ごとの、降りてから歩ける職場。近い順、同じ近さなら番号の順。 */
  const exits: { job: number; distance: number }[][] = stations.map(() => []);
  for (const job of [...jobs].sort(ascending))
    for (const { stop, distance } of walks[job])
      if (distance <= walkReach) exits[stop].push({ job, distance });
  for (const list of exits) list.sort((a, b) => a.distance - b.distance);

  const legsOf = ({ stops }: Line, nearest: Int32Array): (Leg | null)[] =>
    stops.map((from) => {
      let best: Leg | null = null;
      for (const to of stops) {
        const exit = exits[to.stop][nearest[to.stop]];
        if (to === from || !exit) continue;
        const time =
          boardTime + Math.ceil(Math.abs(to.at - from.at) / tilesPerTime) + exit.distance;
        // 途中の線路が欠けた区間は、時間が有限にならずここで外れる。
        if (!(time <= far)) continue;
        if (!best || (time - best.time || exit.job - best.job || to.stop - best.to) < 0)
          best = { time, job: exit.job, to: to.stop };
      }
      return best;
    });
  const first = lines.map((line) => legsOf(line, new Int32Array(stations.length)));

  /** 全員の割り当て1回分。満員の職場を除きながら使う。 */
  return () => {
    const nearest = new Int32Array(stations.length);
    const full = new Set<number>();
    const legs = [...first];
    return {
      /** 満員の職場を候補から外し、影響する路線だけを求め直す。 */
      close(jobs: Iterable<number>) {
        const stale = new Set<number>();
        for (const job of jobs) {
          full.add(job);
          for (const { stop } of walks[job]) {
            const before = nearest[stop];
            while (full.has(exits[stop][nearest[stop]]?.job)) nearest[stop]++;
            if (nearest[stop] !== before) for (const { line } of boarding[stop]) stale.add(line);
          }
        }
        for (const line of stale) legs[line] = legsOf(lines[line], nearest);
      },
      /** 空きのある職場までの最短。同じ時間なら職場、路線、乗車駅、降車駅の番号が小さい方。 */
      find(home: number): RailRoute | null {
        let time = far + 1;
        let best: { leg: Leg; line: number; from: number } | null = null;
        for (const { stop, distance } of walks[home]) {
          if (distance > walkReach) continue;
          for (const { line, index } of boarding[stop]) {
            const leg = legs[line][index];
            if (!leg || distance + leg.time > far) continue;
            const order =
              best &&
              (distance + leg.time - time ||
                leg.job - best.leg.job ||
                line - best.line ||
                stop - best.from);
            if (order !== null && order >= 0) continue;
            time = distance + leg.time;
            best = { leg, line, from: stop };
          }
        }
        return (
          best && {
            line: lines[best.line].id,
            from: stations[best.from],
            to: stations[best.leg.to],
            job: best.leg.job,
            time,
          }
        );
      },
    };
  };
}

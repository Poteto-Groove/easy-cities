import {
  COMMUTE_MODEL,
  DEMAND_MODEL,
  isRoad,
  JOB_CAPACITY,
  POPULATION_TABLE,
  TileType,
} from "./constants";

/** 住宅と空き地の通勤状況。値は Commute.states に入る。 */
export enum CommuteState {
  NONE = 0, // 対象外（道路・住宅以外の建物・川・道路から離れた空き地）
  NEAR,
  FAR,
  NO_ROAD,
  NO_JOBS, // 通える時間内に職場がない
  FULL, // 職場はあるが空きがない
}

/** 住宅側の道路から職場側の道路へ通う人数。マスは z * n + x。 */
export interface CommuteFlow {
  home: number;
  job: number;
  workers: number;
  time: number;
}

export interface Commute {
  states: Uint8Array;
  /** 住宅の成長倍率。 */
  factors: Float32Array;
  flows: CommuteFlow[];
  workers: number;
  commuters: number;
  /** states ごとのマス数。 */
  counts: number[];
}

export interface CommuteSite {
  map: readonly (readonly number[])[];
  /** 川を歩いて渡らないための判定。 */
  allowed?: (x: number, z: number) => boolean;
}

const DIRECTIONS = [
  [0, -1],
  [-1, 0],
  [1, 0],
  [0, 1],
] as const;

export function planCommute({ map, allowed }: CommuteSite): Commute {
  const n = map.length;
  const { near, far, trunkTime, localTime, rounds, farFactor, unreachableFactor } = COMMUTE_MODEL;
  const states = new Uint8Array(n * n);
  const factors = new Float32Array(n * n).fill(1);
  const flows: CommuteFlow[] = [];
  const counts = Array<number>(6).fill(0);
  const inside = (x: number, z: number) => x >= 0 && z >= 0 && x < n && z < n;

  // 地図の大半は道路ではないため、道路だけに番号を振って計算する。番号はマス番号の昇順。
  const roads: number[] = [];
  const roadAt = new Int32Array(n * n).fill(-1);
  const occupied: number[] = [];
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const tile = map[z][x];
      if (tile > 0) occupied.push(z * n + x);
      else if (tile !== TileType.EMPTY && isRoad(tile)) {
        roadAt[z * n + x] = roads.length;
        roads.push(z * n + x);
      }
    }

  // 徒歩2マス以内の最寄りの道路。近さが同じならマス番号の小さい道路を選ぶ。
  const access = new Int32Array(n * n).fill(-1);
  const links = new Int32Array(roads.length * 4).fill(-1);
  roads.forEach((id, road) => {
    const x = id % n;
    const z = Math.floor(id / n);
    DIRECTIONS.forEach(([dx, dz], side) => {
      if (!inside(x + dx, z + dz)) return;
      const next = (z + dz) * n + x + dx;
      links[road * 4 + side] = roadAt[next];
      if (access[next] < 0) access[next] = road;
    });
  });
  const second: [number, number][] = [];
  roads.forEach((id, road) => {
    const x = id % n;
    const z = Math.floor(id / n);
    for (const [dx, dz] of DIRECTIONS) {
      if (!inside(x + dx, z + dz) || (allowed && !allowed(x + dx, z + dz))) continue;
      for (const [ex, ez] of DIRECTIONS)
        if (inside(x + dx + ex, z + dz + ez))
          second.push([(z + dz + ez) * n + x + dx + ex, road]);
    }
  });
  for (const [id, road] of second) if (access[id] < 0) access[id] = road;

  const homes = new Map<number, number>();
  const jobs = new Map<number, number>();
  // 求人が働き手の約80%あれば住宅が育つ、全市の規則と境目をそろえる。
  const slack = DEMAND_MODEL.neutralDemand / DEMAND_MODEL.minHousingGrowthDemand;
  let workers = 0;
  let positions = 0;
  for (const id of occupied) {
    const tile = map[Math.floor(id / n)][id % n];
    const people = (POPULATION_TABLE[tile] ?? 0) * DEMAND_MODEL.employmentRate;
    const capacity = JOB_CAPACITY[tile] ?? 0;
    const road = access[id];
    workers += people;
    positions += capacity;
    if (road < 0) continue;
    if (people) homes.set(road, (homes.get(road) ?? 0) + people);
    if (capacity) jobs.set(road, (jobs.get(road) ?? 0) + capacity * slack);
  }
  // 住民も求人もない都市では、最初の住宅を妨げない。
  if (!workers && !positions) return { states, factors, flows, workers, commuters: 0, counts };

  const cost = roads.map((id) =>
    map[Math.floor(id / n)][id % n] === TileType.ROAD ? trunkTime : localTime,
  );
  /** 職場側の道路から、通える時間内の道路へ時間と行き先を広げる。 */
  const spread = (sources: Iterable<number>) => {
    const time = new Int32Array(roads.length).fill(far + 1);
    const target = new Int32Array(roads.length).fill(-1);
    const buckets: number[][] = Array.from({ length: far + 1 }, () => []);
    for (const road of sources) {
      time[road] = 0;
      target[road] = road;
      buckets[0].push(road);
    }
    for (let now = 0; now <= far; now++)
      for (const road of buckets[now]) {
        if (time[road] !== now) continue;
        for (let side = 0; side < 4; side++) {
          const next = links[road * 4 + side];
          if (next < 0) continue;
          const arrival = now + cost[next];
          if (arrival > far || arrival >= time[next]) continue;
          time[next] = arrival;
          target[next] = target[road];
          buckets[arrival].push(next);
        }
      }
    return { time, target };
  };

  const reach = spread(jobs.keys());
  let open = reach;
  let commuters = 0;
  // 最寄りの職場へ割り当て、あふれた人は空きのある次の職場へ回す。1人未満の空きは満員とみなす。
  for (let round = 0; round < rounds; round++) {
    const demand = new Map<number, number>();
    for (const [home, people] of homes) {
      const job = open.target[home];
      if (job >= 0) demand.set(job, (demand.get(job) ?? 0) + people);
    }
    if (!demand.size) break;
    const share = new Map<number, number>();
    for (const [job, people] of demand) share.set(job, Math.min(1, (jobs.get(job) ?? 0) / people));
    for (const [home, people] of homes) {
      const job = open.target[home];
      if (job < 0) continue;
      const moved = people * (share.get(job) ?? 0);
      flows.push({ home: roads[home], job: roads[job], workers: moved, time: open.time[home] });
      commuters += moved;
      jobs.set(job, (jobs.get(job) ?? 0) - moved);
      if (people - moved < 1e-6) homes.delete(home);
      else homes.set(home, people - moved);
    }
    for (const [job, vacancy] of jobs) if (vacancy < 1) jobs.delete(job);
    open = spread(jobs.keys());
  }

  const judge = (road: number) => {
    if (road < 0) return CommuteState.NO_ROAD;
    if (open.time[road] <= near) return CommuteState.NEAR;
    if (open.time[road] <= far) return CommuteState.FAR;
    return reach.time[road] > far ? CommuteState.NO_JOBS : CommuteState.FULL;
  };
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const tile = map[z][x];
      if (tile < TileType.EMPTY || tile > TileType.RESIDENTIAL_L4) continue;
      const id = z * n + x;
      const state = judge(access[id]);
      if (state !== CommuteState.NEAR)
        factors[id] = state === CommuteState.FAR ? farFactor : unreachableFactor;
      // 川と、道路から離れた空き地は、画面の色分けと集計に含めない。
      if (tile === TileType.EMPTY && (access[id] < 0 || (allowed && !allowed(x, z)))) continue;
      states[id] = state;
      counts[state]++;
    }
  return { states, factors, flows, workers, commuters, counts };
}

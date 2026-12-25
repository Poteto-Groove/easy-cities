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

/** 通勤圏内の働き手の割合（%、切り捨て）。働き手がいなければ null。 */
export function commuteRate({ workers, commuters }: Pick<Commute, "workers" | "commuters">) {
  if (!workers) return null;
  return Math.floor((100 * commuters) / workers);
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
  const { near, far, trunkTime, localTime, farFactor, unreachableFactor } = COMMUTE_MODEL;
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
    if (capacity) jobs.set(road, (jobs.get(road) ?? 0) + capacity);
  }
  // つながった道路に同じ番号を付ける。職場のある道路網だけを調べる。
  const network = new Int32Array(roads.length).fill(-1);
  const listed: number[] = [];
  // 端数を職場ごとに捨てず、累計を切り捨てた差を渡して、道路網ごとの合計を保つ。
  // 累計を道路網で分けるのは、つながっていない地域の求人が影響しないようにするため。
  for (const [job, capacity] of jobs) {
    if (network[job] < 0) {
      const connected = [job];
      network[job] = listed.length;
      for (const road of connected)
        for (let side = 0; side < 4; side++) {
          const next = links[road * 4 + side];
          if (next < 0 || network[next] >= 0) continue;
          network[next] = listed.length;
          connected.push(next);
        }
      listed.push(0);
    }
    const before = listed[network[job]];
    listed[network[job]] = before + capacity;
    jobs.set(job, Math.floor((before + capacity) * slack) - Math.floor(before * slack));
  }
  // 住民も求人もない都市では、最初の住宅を妨げない。
  if (!workers && !positions) return { states, factors, flows, workers, commuters: 0, counts };

  const cost = roads.map((id) =>
    map[Math.floor(id / n)][id % n] === TileType.ROAD ? trunkTime : localTime,
  );
  // 空きのある最寄りの職場と、そこまでの時間。同じ時間なら番号の小さい職場を選ぶ。
  const time = new Int32Array(roads.length).fill(far + 1);
  const target = new Int32Array(roads.length).fill(-1);
  const buckets: number[][] = Array.from({ length: far + 1 }, () => []);
  const offer = (road: number, arrival: number, job: number) => {
    if (arrival < time[road]) {
      time[road] = arrival;
      target[road] = job;
      buckets[arrival].push(road);
    } else if (arrival === time[road] && job < target[road]) target[road] = job;
  };
  /** 近い順に確定しながら、通える時間内の道路へ広げる。 */
  const spread = () => {
    for (let now = 0; now <= far; now++) {
      for (const road of buckets[now]) {
        if (time[road] !== now) continue;
        for (let side = 0; side < 4; side++) {
          const next = links[road * 4 + side];
          if (next >= 0 && now + cost[next] <= far) offer(next, now + cost[next], target[road]);
        }
      }
      buckets[now].length = 0;
    }
  };
  /** 満員の職場が受け持っていた範囲だけを、周囲の空きのある職場で埋め直す。 */
  const release = (closed: readonly number[]) => {
    const area: number[] = [];
    const clear = (road: number) => {
      time[road] = far + 1;
      target[road] = -1;
      area.push(road);
    };
    for (const job of closed) {
      const first = area.length;
      clear(job);
      for (let i = first; i < area.length; i++)
        for (let side = 0; side < 4; side++) {
          const next = links[area[i] * 4 + side];
          if (next >= 0 && target[next] === job) clear(next);
        }
    }
    // 範囲の外にある時間は変わらないため、境目から広げれば全体を計算し直した結果と一致する。
    const edge: [number, number, number][] = [];
    for (const road of area)
      for (let side = 0; side < 4; side++) {
        const next = links[road * 4 + side];
        if (next >= 0 && target[next] >= 0 && time[next] + cost[road] <= far)
          edge.push([road, time[next] + cost[road], target[next]]);
      }
    for (const [road, arrival, job] of edge) offer(road, arrival, job);
    spread();
  };

  for (const job of jobs.keys()) offer(job, 0, job);
  spread();
  const reachable = target.map((job) => (job >= 0 ? 1 : 0));

  let commuters = 0;
  // 最寄りの職場へ割り当て、あふれた人は空きのある次の職場へ回す。人数はすべて整数で扱う。
  // あふれた職場は必ず満員になって候補から外れるため、繰り返しは職場側の道路の数までに終わる。
  const vacancyOf = (job: number) => jobs.get(job) ?? 0;
  let pending = [...homes].filter(([home]) => target[home] >= 0);
  while (pending.length) {
    const demand = new Map<number, number>();
    for (const [home, people] of pending)
      demand.set(target[home], (demand.get(target[home]) ?? 0) + people);
    const closed = [...demand].filter(([job, people]) => people >= vacancyOf(job)).map(([job]) => job);
    const queued = new Map<number, number>();
    const seated = new Map<number, number>();
    const waiting: [number, number][] = [];
    for (const [home, people] of pending) {
      const job = target[home];
      const total = demand.get(job) ?? people;
      const before = seated.get(job) ?? 0;
      const line = (queued.get(job) ?? 0) + people;
      // 空きを人数の比で分ける。累計を切り捨てた差を渡すと、1人単位でも合計が空きと一致する。
      const after = Math.floor((line * Math.min(total, vacancyOf(job))) / total);
      queued.set(job, line);
      seated.set(job, after);
      const moved = after - before;
      if (moved)
        flows.push({ home: roads[home], job: roads[job], workers: moved, time: time[home] });
      commuters += moved;
      if (people > moved) waiting.push([home, people - moved]);
    }
    for (const [job, people] of seated) jobs.set(job, vacancyOf(job) - people);
    release(closed);
    pending = waiting.filter(([home]) => target[home] >= 0);
  }

  const judge = (road: number) => {
    if (road < 0) return CommuteState.NO_ROAD;
    if (time[road] <= near) return CommuteState.NEAR;
    if (time[road] <= far) return CommuteState.FAR;
    return reachable[road] ? CommuteState.FULL : CommuteState.NO_JOBS;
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

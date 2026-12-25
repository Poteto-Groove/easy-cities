import {
  BUILDING_SIZES,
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
  JAMMED, // 道路が空いていれば、空きのある職場に通える
}

/** 住宅側の道路から職場側の道路へ通う人数。マスは z * n + x。 */
export interface CommuteFlow {
  home: number;
  job: number;
  workers: number;
  /** workers のうちバスに乗る人数。残りは車で通う。 */
  riders: number;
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
  /** 車で通りたい人数による道路の混雑。0は道路以外、1は容量以下、2は容量の2倍以下、3はそれ以上。通る時間の倍率を兼ねる。 */
  levels: Uint8Array;
  /** 容量を超えた道路のマス数。 */
  jams: { trunk: number; local: number };
  /** バスに乗る人数と、道路に接する駅の定員の合計。 */
  riders: number;
  seats: number;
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
  const { trunkCapacity, localCapacity, busSeats, busReach } = COMMUTE_MODEL;
  const states = new Uint8Array(n * n);
  const factors = new Float32Array(n * n).fill(1);
  const counts = Array<number>(7).fill(0);
  const levels = new Uint8Array(n * n);
  const jams = { trunk: 0, local: 0 };
  const inside = (x: number, z: number) => x >= 0 && z >= 0 && x < n && z < n;

  // 地図の大半は道路ではないため、道路だけに番号を振って計算する。番号はマス番号の昇順。
  const roads: number[] = [];
  const roadAt = new Int32Array(n * n).fill(-1);
  const trunk: boolean[] = [];
  const stations: number[] = [];
  const occupied: number[] = [];
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const tile = map[z][x];
      if (tile > 0) occupied.push(z * n + x);
      else if (tile === TileType.STATION) stations.push(z * n + x);
      else if (tile !== TileType.EMPTY && isRoad(tile)) {
        roadAt[z * n + x] = roads.length;
        roads.push(z * n + x);
        trunk.push(tile === TileType.ROAD);
        levels[z * n + x] = 1;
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
  // 駅に接する道路から広げ、最寄りの駅を選ぶ。同じ近さなら番号の小さい駅を選ぶ。
  const stopAt = new Int32Array(roads.length).fill(-1);
  const seats: number[] = [];
  const platforms = new Set<number>();
  let ring: number[] = [];
  for (const id of stations) {
    if (platforms.has(id)) continue;
    const { width, height } = BUILDING_SIZES[TileType.STATION];
    const doors: number[] = [];
    for (let dz = 0; dz < height; dz++)
      for (let dx = 0; dx < width; dx++) {
        const x = (id % n) + dx;
        const z = Math.floor(id / n) + dz;
        platforms.add(z * n + x);
        for (const [ex, ez] of DIRECTIONS)
          if (inside(x + ex, z + ez)) doors.push(roadAt[(z + ez) * n + x + ex]);
      }
    if (!doors.some((road) => road >= 0)) continue;
    for (const road of doors)
      if (road >= 0 && stopAt[road] < 0) {
        stopAt[road] = seats.length;
        ring.push(road);
      }
    seats.push(busSeats);
  }
  for (let step = 0; step < busReach; step++) {
    const outer: number[] = [];
    for (const road of ring)
      for (let side = 0; side < 4; side++) {
        const next = links[road * 4 + side];
        if (next < 0 || stopAt[next] >= 0) continue;
        stopAt[next] = stopAt[road];
        outer.push(next);
      }
    ring = outer;
  }

  const capacity = seats.length * busSeats;
  // 住民も求人もない都市では、最初の住宅を妨げない。
  if (!workers && !positions)
    return {
      states,
      factors,
      flows: [],
      workers,
      commuters: 0,
      counts,
      levels,
      jams,
      riders: 0,
      seats: capacity,
    };

  /** 渋滞の段階を固定して、limit までの時間で通う人の行き先と道路ごとの交通量を求める。 */
  const assign = (congestion: Uint8Array, people = homes, limit = far) => {
    // 空きのある最寄りの職場と、そこまでの時間。同じ時間なら番号の小さい職場を選ぶ。
    const vacancies = new Map(jobs);
    const flows: CommuteFlow[] = [];
    const cost = trunk.map((main, road) => (main ? trunkTime : localTime) * congestion[road]);
    const volume = new Float64Array(roads.length);
    const left = [...seats];
    let riders = 0;
    const time = new Int32Array(roads.length).fill(limit + 1);
    const target = new Int32Array(roads.length).fill(-1);
    // 職場へ向かって次に通る道路。
    const via = new Int32Array(roads.length).fill(-1);
    const buckets: number[][] = Array.from({ length: limit + 1 }, () => []);
    const offer = (road: number, arrival: number, job: number, from: number) => {
      if (arrival < time[road]) {
        time[road] = arrival;
        target[road] = job;
        via[road] = from;
        buckets[arrival].push(road);
      } else if (arrival === time[road] && job < target[road]) {
        target[road] = job;
        via[road] = from;
      }
    };
    /** 近い順に確定しながら、通える時間内の道路へ広げる。 */
    const spread = () => {
      for (let now = 0; now <= limit; now++) {
        for (const road of buckets[now]) {
          if (time[road] !== now) continue;
          for (let side = 0; side < 4; side++) {
            const next = links[road * 4 + side];
            if (next >= 0 && now + cost[next] <= limit)
              offer(next, now + cost[next], target[road], road);
          }
        }
        buckets[now].length = 0;
      }
    };
    /** 満員の職場が受け持っていた範囲だけを、周囲の空きのある職場で埋め直す。 */
    const release = (closed: readonly number[]) => {
      const area: number[] = [];
      const clear = (road: number) => {
        time[road] = limit + 1;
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
      const edge: [number, number, number, number][] = [];
      for (const road of area)
        for (let side = 0; side < 4; side++) {
          const next = links[road * 4 + side];
          if (next >= 0 && target[next] >= 0 && time[next] + cost[road] <= limit)
            edge.push([road, time[next] + cost[road], target[next], next]);
        }
      for (const [road, arrival, job, from] of edge) offer(road, arrival, job, from);
      spread();
    };

    for (const job of jobs.keys()) offer(job, 0, job, -1);
    spread();
    const reachable = target.map((job) => (job >= 0 ? 1 : 0));

    let commuters = 0;
    // 最寄りの職場へ割り当て、あふれた人は空きのある次の職場へ回す。人数はすべて整数で扱う。
    // あふれた職場は必ず満員になって候補から外れるため、繰り返しは職場側の道路の数までに終わる。
    const vacancyOf = (job: number) => vacancies.get(job) ?? 0;
    let pending = [...people].filter(([home]) => target[home] >= 0);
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
        if (moved) {
          // 別々の駅の近くを行き来する人は、定員までバスに乗る。あふれた人は車で道路を通る。
          const stop = stopAt[home];
          const bus =
            stop >= 0 && stopAt[job] >= 0 && stopAt[job] !== stop ? Math.min(moved, left[stop]) : 0;
          if (bus) left[stop] -= bus;
          riders += bus;
          commuters += moved;
          flows.push({
            home: roads[home],
            job: roads[job],
            workers: moved,
            riders: bus,
            time: time[home],
          });
          if (moved > bus) for (let at = home; at >= 0; at = via[at]) volume[at] += moved - bus;
        }
        if (people > moved) waiting.push([home, people - moved]);
      }
      for (const [job, people] of seated) vacancies.set(job, vacancyOf(job) - people);
      release(closed);
      pending = waiting.filter(([home]) => target[home] >= 0);
    }
    return { time, reachable, flows, commuters, riders, volume };
  };
  const measure = (volume: Float64Array) =>
    Uint8Array.from(volume, (people, road) => {
      const capacity = trunk[road] ? trunkCapacity : localCapacity;
      return people <= capacity ? 1 : people <= capacity * 2 ? 2 : 3;
    });

  // 空いた道路で1回、その混雑を入れてもう1回流し、平均した交通量で混雑を決める。
  // 前月の結果を引き継がないため、同じ地図なら同じ結果になり、判定が毎月揺れない。
  const free = assign(new Uint8Array(roads.length).fill(1));
  let plan = free;
  let congestion = measure(free.volume);
  if (congestion.some((level) => level > 1)) {
    // 渋滞で通えなくなる人も道路を通りたい人数に含める。除くと、混む道路ほど空いて見える。
    const wanting = new Map<number, number>();
    for (const { home, workers: people } of free.flows)
      wanting.set(roadAt[home], (wanting.get(roadAt[home]) ?? 0) + people);
    const detour = assign(congestion, wanting, far * 3);
    congestion = measure(detour.volume.map((people, road) => (people + free.volume[road]) / 2));
    plan = assign(congestion);
  }
  const { time, flows, commuters, riders } = plan;
  roads.forEach((id, road) => {
    levels[id] = congestion[road];
    if (congestion[road] > 1) jams[trunk[road] ? "trunk" : "local"]++;
  });

  const judge = (road: number) => {
    if (road < 0) return CommuteState.NO_ROAD;
    if (time[road] <= near) return CommuteState.NEAR;
    if (time[road] <= far) return CommuteState.FAR;
    if (free.time[road] <= far) return CommuteState.JAMMED;
    return free.reachable[road] ? CommuteState.FULL : CommuteState.NO_JOBS;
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
  return {
    states,
    factors,
    flows,
    workers,
    commuters,
    counts,
    levels,
    jams,
    riders,
    seats: capacity,
  };
}

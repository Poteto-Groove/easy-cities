import {
  BUILDING_SIZES,
  COMMUTE_MODEL,
  DEMAND_MODEL,
  isRoad,
  JOB_CAPACITY,
  POPULATION_TABLE,
  RAIL_MODEL,
  TileType,
} from "./constants";
import type { Rail } from "./rail";
import { railCommute, type RailRide, type RailRoute, type Walk } from "./rail-commute";

/** 住宅と空き地の通勤状況。値は Commute.states に入る。 */
export enum CommuteState {
  NONE = 0, // 対象外（道路・住宅以外の建物・川・道路から離れた空き地）
  NEAR,
  FAR,
  NO_ROAD,
  NO_JOBS, // 通える時間内に職場がない（鉄道を含む）
  FULL, // 職場はあるが空きがない
  JAMMED, // 道路が空いていれば、空きのある職場に通える
  CROWDED, // 鉄道に席があれば、空きのある職場に通える
}

/** 住宅側の道路から職場側の道路へ通う人数。マスは z * n + x。 */
export interface CommuteFlow {
  home: number;
  job: number;
  workers: number;
  /** workers のうちバスに乗る人数。鉄道でなければ、残りは車で通う。 */
  riders: number;
  time: number;
  /** 全員が鉄道で通う場合の、乗車ごとの路線と乗降駅。道路は通らない。 */
  rail?: RailRide[];
}

/** 隣り合う駅の間の、片方向の利用。 */
export interface RailSection {
  /** 路線の運行規模で決まる定員。 */
  seats: number;
  riders: number;
  /** 求人に空きがあるのに、ここが満員で希望の経路に乗れなかった人数。1人につき最初の1か所だけ数える。 */
  denied: number;
  /** denied のうち、別の経路か職場で通えた人数。 */
  rerouted: number;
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
  /** 容量を超えた道路のうち、通勤の車だけなら容量以下のマス数。車の行き先と道は変えずに数える。 */
  truckJams: number;
  /** バスに乗る人数と、道路に接する駅の定員の合計。 */
  riders: number;
  seats: number;
  /** 鉄道で通う人数と、そのうち乗り換える人数。 */
  railRiders: number;
  transferRiders: number;
  /** 路線の番号ごとの利用者。乗り換える人は、使った路線のそれぞれに1人ずつ数える。 */
  lineRiders: Map<number, number>;
  /** 線路の番号ごとの利用。0は線路の from から to、1は逆向き。 */
  railSections: Map<number, [RailSection, RailSection]>;
}

/** 通勤圏内の働き手の割合（%、切り捨て）。働き手がいなければ null。 */
export function commuteRate({ workers, commuters }: Pick<Commute, "workers" | "commuters">) {
  if (!workers) return null;
  return Math.floor((100 * commuters) / workers);
}

/** 「交通」レイヤーの凡例。 */
export function trafficKey({
  jams,
  truckJams,
  riders,
  seats,
}: Pick<Commute, "jams" | "truckJams" | "riders" | "seats">) {
  const [jammed, trucks, aboard, places] = [jams.trunk + jams.local, truckJams, riders, seats].map(
    (count) => count.toLocaleString("ja-JP"),
  );
  return `交通　🟢 空いている　🟡 混雑　🔴 渋滞
混雑した道路 ${jammed} マス（トラックがなければ空く ${trucks} マス）
バス ${aboard} / 定員 ${places}人`;
}

export interface CommuteSite {
  map: readonly (readonly number[])[];
  /** 川を歩いて渡らないための判定。 */
  allowed?: (x: number, z: number) => boolean;
  /** 確定済みの線路と路線。 */
  rail?: Pick<Rail, "tracks" | "lines">;
  /** マスごとの、通勤以外で道路を通る車の台数。混雑の判定だけに使い、通勤者には数えない。 */
  load?: ArrayLike<number>;
}

const DIRECTIONS = [
  [0, -1],
  [-1, 0],
  [1, 0],
  [0, 1],
] as const;

/** 1つの道路から同じ行き先へ向かう人。refused は、最初に満員で乗れなかった鉄道の区間。 */
export type Choice = {
  home: number;
  people: number;
  refused: number;
  job: number;
  train: RailRoute | null;
};

/**
 * 応募した人を、求人と鉄道の席に人数の比で割り当てる。taken は choices と同じ順の、決まった人数。
 * ふだんは求人だけで分ける。それでも席が足りない区間があれば、そこを使う人と、
 * その人たちと求人や席を取り合う人だけを、必要な枠のうちいちばん厳しい比率で分け直す。
 */
export function allot(
  choices: readonly Choice[],
  vacancyOf: (job: number) => number,
  places: ArrayLike<number>,
) {
  /** 職場と、鉄道の区間ごとの応募人数。 */
  const demand = new Map<number, number>();
  const load = new Map<number, number>();
  for (const { job, people, train } of choices) {
    demand.set(job, (demand.get(job) ?? 0) + people);
    if (train) for (const at of train.sections) load.set(at, (load.get(at) ?? 0) + people);
  }
  const queued = new Map<number, number>();
  const seated = new Map<number, number>();
  const taken = choices.map(({ job, people }) => {
    const total = demand.get(job) ?? people;
    const before = seated.get(job) ?? 0;
    const line = (queued.get(job) ?? 0) + people;
    // 累計を切り捨てた差を渡すと、1人単位でも合計が空きと一致する。
    const after = Math.floor((line * Math.min(total, vacancyOf(job))) / total);
    queued.set(job, line);
    seated.set(job, after);
    return after - before;
  });
  const result = { taken, demand, load };

  const boarding = new Map<number, number>();
  choices.forEach(({ train }, i) => {
    if (train)
      for (const at of train.sections) boarding.set(at, (boarding.get(at) ?? 0) + taken[i]);
  });
  const short = [...boarding].filter(([at, people]) => people > places[at]).map(([at]) => at);
  if (!short.length) return result;
  // 職場は負の番号にして、区間と同じ表で扱う。足りない枠だけが人どうしを結ぶ。
  const users = new Map<number, number[]>();
  const limits = choices.map(({ job, train }, i) => {
    const keys = (train?.sections ?? []).filter((at) => (load.get(at) ?? 0) > places[at]);
    if ((demand.get(job) ?? 0) > vacancyOf(job)) keys.push(-1 - job);
    for (const key of keys) {
      const list = users.get(key);
      if (list) list.push(i);
      else users.set(key, [i]);
    }
    return keys;
  });
  const reached = new Set<number>(short);
  const group = new Set<number>();
  for (const key of reached)
    for (const i of users.get(key) ?? []) {
      group.add(i);
      for (const next of limits[i]) reached.add(next);
    }

  const left = new Map([...reached].map((at) => [at, at < 0 ? vacancyOf(-1 - at) : places[at]]));
  const wanted = (at: number) => (at < 0 ? demand.get(-1 - at) : load.get(at)) ?? 1;
  const rows = [...group].map((i) => {
    const { people, home } = choices[i];
    const keys = limits[i];
    let [open, total] = [1, 1];
    for (const at of keys) {
      const room = left.get(at) ?? 0;
      if (room * total < open * wanted(at)) [open, total] = [room, wanted(at)];
    }
    const seats = Math.floor((people * open) / total);
    return { i, home, keys, seats, rest: ((people * open) % total) / total };
  });
  const take = (keys: readonly number[], people: number) => {
    for (const at of keys) left.set(at, (left.get(at) ?? 0) - people);
  };
  for (const { keys, seats } of rows) take(keys, seats);
  // 並びは住宅側の道路ごとに1行なので、番号だけで順が決まる。
  rows.sort((a, b) => b.rest - a.rest || a.home - b.home);
  for (const { i, keys, seats, rest } of rows) {
    const extra = rest && keys.every((at) => (left.get(at) ?? 0) > 0) ? 1 : 0;
    if (extra) take(keys, 1);
    taken[i] = seats + extra;
  }
  return result;
}

/**
 * 道路の並びと、各マスから歩いて出る道路。道路の番号はマス番号の昇順で、-1 は道路なし。
 * links は道路ごとに、DIRECTIONS の順で隣の道路を持つ。通勤と在庫の計算で共用する。
 */
export function roadAccess({ map, allowed }: Pick<CommuteSite, "map" | "allowed">) {
  const n = map.length;
  const inside = (x: number, z: number) => x >= 0 && z >= 0 && x < n && z < n;
  // 地図の大半は道路ではないため、道路だけに番号を振って計算する。
  const roads: number[] = [];
  const roadAt = new Int32Array(n * n).fill(-1);
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++)
      if (isRoad(map[z][x])) {
        roadAt[z * n + x] = roads.length;
        roads.push(z * n + x);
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
  roads.forEach((id, road) => {
    const x = id % n;
    const z = Math.floor(id / n);
    for (const [dx, dz] of DIRECTIONS) {
      if (!inside(x + dx, z + dz) || (allowed && !allowed(x + dx, z + dz))) continue;
      for (const [ex, ez] of DIRECTIONS) {
        const id = (z + dz + ez) * n + x + dx + ex;
        if (inside(x + dx + ex, z + dz + ez) && access[id] < 0) access[id] = road;
      }
    }
  });
  return { roads, roadAt, links, access };
}

export function planCommute({ map, allowed, rail, load }: CommuteSite): Commute {
  const n = map.length;
  const { near, far, trunkTime, localTime, farFactor, unreachableFactor } = COMMUTE_MODEL;
  const { trunkCapacity, localCapacity, busSeats, busReach } = COMMUTE_MODEL;
  const states = new Uint8Array(n * n);
  const factors = new Float32Array(n * n).fill(1);
  const counts = Array<number>(8).fill(0);
  const levels = new Uint8Array(n * n);
  const jams = { trunk: 0, local: 0 };
  const lineRiders = new Map(rail?.lines.map(({ id }) => [id, 0]));
  // 誰も乗らない線路も0人として返し、確定前の線路と区別できるようにする。
  const unused = (seats: number): RailSection => ({ seats, riders: 0, denied: 0, rerouted: 0 });
  const railSections: Commute["railSections"] = new Map();
  for (const { tracks, service } of rail?.lines ?? []) {
    const { seats } = RAIL_MODEL.services[service];
    for (const id of tracks) railSections.set(id, [unused(seats), unused(seats)]);
  }
  const inside = (x: number, z: number) => x >= 0 && z >= 0 && x < n && z < n;

  const { roads, roadAt, links, access } = roadAccess({ map, allowed });
  const trunk: boolean[] = [];
  const stations: number[] = [];
  const occupied: number[] = [];
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const tile = map[z][x];
      if (tile > 0) occupied.push(z * n + x);
      else if (tile === TileType.STATION) stations.push(z * n + x);
      else if (tile !== TileType.EMPTY && isRoad(tile)) {
        trunk.push(tile === TileType.ROAD);
        levels[z * n + x] = 1;
      }
    }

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
  // 道路ごとに、歩ける範囲の駅を近い順に並べる。同じ近さなら番号の小さい駅を先にする。
  const walks: Walk[][] = roads.map(() => []);
  const walkReach = lineRiders.size ? Math.max(busReach, RAIL_MODEL.walkReach) : busReach;
  const stops: number[] = [];
  const reached = new Int32Array(roads.length).fill(-1);
  const seats: number[] = [];
  const platforms = new Set<number>();
  for (const id of stations) {
    if (platforms.has(id)) continue;
    const { width, height } = BUILDING_SIZES[TileType.STATION];
    const stop = seats.length;
    let ring: number[] = [];
    const arrive = (road: number, distance: number, to: number[]) => {
      if (road < 0 || reached[road] === stop) return;
      reached[road] = stop;
      walks[road].push({ stop, distance });
      to.push(road);
    };
    for (let dz = 0; dz < height; dz++)
      for (let dx = 0; dx < width; dx++) {
        const x = (id % n) + dx;
        const z = Math.floor(id / n) + dz;
        platforms.add(z * n + x);
        for (const [ex, ez] of DIRECTIONS)
          if (inside(x + ex, z + ez)) arrive(roadAt[(z + ez) * n + x + ex], 0, ring);
      }
    if (!ring.length) continue;
    seats.push(busSeats);
    stops.push(id);
    for (let distance = 1; distance <= walkReach; distance++) {
      const outer: number[] = [];
      for (const road of ring)
        for (let side = 0; side < 4; side++) arrive(links[road * 4 + side], distance, outer);
      ring = outer;
    }
  }
  for (const list of walks) if (list.length > 1) list.sort((a, b) => a.distance - b.distance);
  const trains = rail && railCommute(rail, stops, n, walks, jobs.keys());
  const stopsAt =
    walkReach > busReach
      ? walks.map((list) => list.filter(({ distance }) => distance <= busReach))
      : walks;
  /** 職場側に別の駅がある駅へ、近い順に定員まで乗せる。left を減らし、乗れた人数を返す。 */
  const board = (home: number, job: number, people: number, left: number[]) => {
    const exits = stopsAt[job];
    if (!exits.length) return 0;
    let aboard = 0;
    for (const { stop } of stopsAt[home]) {
      if (exits.length === 1 && exits[0].stop === stop) continue;
      const taken = Math.min(people - aboard, left[stop]);
      left[stop] -= taken;
      aboard += taken;
      if (aboard === people) break;
    }
    return aboard;
  };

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
      truckJams: 0,
      riders: 0,
      seats: capacity,
      railRiders: 0,
      transferRiders: 0,
      lineRiders,
      railSections,
    };

  /** 渋滞の段階を固定して、全員の行き先と道路ごとの交通量を求める。 */
  const assign = (congestion: Uint8Array, people = homes) => {
    // 空きのある最寄りの職場と、そこまでの時間。同じ時間なら番号の小さい職場を選ぶ。
    const vacancies = new Map(jobs);
    const flows: CommuteFlow[] = [];
    const cost = trunk.map((main, road) => (main ? trunkTime : localTime) * congestion[road]);
    const volume = new Float64Array(roads.length);
    // バスに乗れるかもしれない人。全員の行き先が決まってから乗せる。
    const queue: { flow: CommuteFlow; home: number; job: number; route: number[] }[] = [];
    const time = new Int32Array(roads.length).fill(far + 1);
    const target = new Int32Array(roads.length).fill(-1);
    // 職場へ向かって次に通る道路。
    const via = new Int32Array(roads.length).fill(-1);
    const buckets: number[][] = Array.from({ length: far + 1 }, () => []);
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
      for (let now = 0; now <= far; now++) {
        for (const road of buckets[now]) {
          if (time[road] !== now) continue;
          for (let side = 0; side < 4; side++) {
            const next = links[road * 4 + side];
            if (next >= 0 && now + cost[next] <= far)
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
      const edge: [number, number, number, number][] = [];
      for (const road of area)
        for (let side = 0; side < 4; side++) {
          const next = links[road * 4 + side];
          if (next >= 0 && target[next] >= 0 && time[next] + cost[road] <= far)
            edge.push([road, time[next] + cost[road], target[next], next]);
        }
      for (const [road, arrival, job, from] of edge) offer(road, arrival, job, from);
      spread();
    };

    for (const job of jobs.keys()) offer(job, 0, job, -1);
    spread();
    const direct = trains?.search();
    const places = Int32Array.from(trains?.sections.flatMap(({ seats }) => [seats, seats]) ?? []);
    // 区間ごとの、満員で乗れなかった人数と、そのうち別の経路で通えた人数。
    const denied = new Map<number, { denied: number; rerouted: number }>();
    /** 道路より遅くない鉄道。同じ時間なら鉄道を選ぶ。 */
    const ride = (home: number) => {
      const found = direct?.find(home);
      return found && found.time <= time[home] ? found : null;
    };
    const reachable = target.map((job, road) => (job >= 0 || ride(road) ? 1 : 0));
    /** まだ行き先のない人。refused は、最初に満員で乗れなかった鉄道の区間。 */
    type Waiting = { home: number; people: number; refused: number };
    /** 空きのある職場が残る人の、いちばん近い行き先。道路と鉄道は同じ求人を取り合う。 */
    const choose = (waiting: Iterable<Waiting>) => {
      const choices: Choice[] = [];
      for (const { home, people, refused } of waiting) {
        const found = ride(home);
        const train = found && direct ? direct.expand(found) : null;
        const job = train ? train.job : target[home];
        if (job >= 0) choices.push({ home, people, refused, job, train });
      }
      return choices;
    };

    let commuters = 0;
    // 最寄りの職場へ割り当て、あふれた人は空きのある次の職場へ回す。人数はすべて整数で扱う。
    // 毎回、職場か鉄道の区間が1つは満員になって候補から外れるため、その数までに終わる。
    const vacancyOf = (job: number) => vacancies.get(job) ?? 0;
    let pending = choose([...people].map(([home, people]) => ({ home, people, refused: -1 })));
    while (pending.length) {
      const { taken, demand, load } = allot(pending, vacancyOf, places);
      const waiting: Waiting[] = [];
      pending.forEach(({ home, job, train, refused }, i) => {
        const moved = taken[i];
        if (!moved) return;
        const flow: CommuteFlow = {
          home: roads[home],
          job: roads[job],
          workers: moved,
          riders: 0,
          time: train ? train.time : time[home],
        };
        flows.push(flow);
        commuters += moved;
        const record = denied.get(refused);
        if (record) record.rerouted += moved;
        // 鉄道の人は駅まで歩き、車にもバスにも数えない。
        if (train) flow.rail = train.rides;
        else if (stopsAt[home].length && stopsAt[job].length) {
          // 職場が満員になると via が書き換わるため、今の道順を控えておく。
          const route: number[] = [];
          for (let at = home; at >= 0; at = via[at]) route.push(at);
          queue.push({ flow, home, job, route });
        } else for (let at = home; at >= 0; at = via[at]) volume[at] += moved;
      });
      pending.forEach(({ job, train }, i) => {
        vacancies.set(job, vacancyOf(job) - taken[i]);
        if (train) for (const at of train.sections) places[at] -= taken[i];
      });
      pending.forEach(({ home, people, job, train, refused }, i) => {
        const rest = people - taken[i];
        if (!rest) return;
        // 同じ経路にまだ席があれば次の回に乗れる。求人も尽きていれば、求人の不足とする。
        const crowded = vacancyOf(job) ? train?.sections.find((at) => !places[at]) : undefined;
        const first = refused < 0 && crowded !== undefined;
        if (first) {
          const record = denied.get(crowded);
          if (record) record.denied += rest;
          else denied.set(crowded, { denied: rest, rerouted: 0 });
        }
        waiting.push({ home, people: rest, refused: first ? crowded : refused });
      });
      const closed = [...demand.keys()].filter((job) => !vacancyOf(job));
      release(closed);
      direct?.close(
        closed,
        [...load.keys()].filter((at) => !places[at]),
      );
      pending = choose(waiting);
    }
    // 残った空きまでの時間にも、鉄道を入れる。
    if (direct)
      for (let road = 0; road < roads.length; road++) time[road] = ride(road)?.time ?? time[road];
    /** 遠くへ通う人から定員までバスに乗せ、あふれた人を車として道路に流す。 */
    const boardAll = (left: number[]) => {
      let riders = 0;
      for (const { flow, home, job, route } of queue.sort((a, b) => b.flow.time - a.flow.time)) {
        flow.riders = board(home, job, flow.workers, left);
        riders += flow.riders;
        const cars = flow.workers - flow.riders;
        if (cars) for (const road of route) volume[road] += cars;
      }
      return riders;
    };
    /** 鉄道に席があれば、空きのある職場に通える道路。 */
    const crowded = () => {
      if (!direct || !places.some((left) => !left)) return null;
      direct.reopen();
      return roads.map((_, road) => direct.find(road) !== null);
    };
    return { time, reachable, flows, commuters, volume, boardAll, places, denied, crowded };
  };
  /** 行き先を固定した車を、渋滞の段階を入れた最短の道に流して volume に足す。 */
  const detour = (
    congestion: Uint8Array,
    trips: ReadonlyMap<number, readonly [number, number][]>,
    volume: Float64Array,
  ) => {
    // 空いた道路で far 以内の道なので、すべてが3倍に混んでもこの時間で着く。
    const limit = far * 3;
    const cost = trunk.map((main, road) => (main ? trunkTime : localTime) * congestion[road]);
    const time = new Int32Array(roads.length).fill(limit + 1);
    const via = new Int32Array(roads.length).fill(-1);
    const awaited = new Uint8Array(roads.length);
    const buckets: number[][] = Array.from({ length: limit + 1 }, () => []);
    for (const [job, cars] of trips) {
      let remaining = 0;
      for (const [home] of cars) {
        if (!awaited[home]) remaining++;
        awaited[home] = 1;
      }
      const touched = [job];
      time[job] = 0;
      via[job] = -1;
      buckets[0].push(job);
      for (let now = 0; now <= limit; now++) {
        // 全員の道が決まったら、残りは次の職場のために空にするだけでよい。
        for (const road of remaining ? buckets[now] : []) {
          if (time[road] !== now) continue;
          if (awaited[road]) {
            awaited[road] = 0;
            remaining--;
          }
          for (let side = 0; side < 4; side++) {
            const next = links[road * 4 + side];
            if (next < 0) continue;
            const arrival = now + cost[next];
            if (arrival > limit || arrival >= time[next]) continue;
            if (time[next] > limit) touched.push(next);
            time[next] = arrival;
            via[next] = road;
            buckets[arrival].push(next);
          }
        }
        buckets[now].length = 0;
      }
      for (const [home, people] of cars)
        for (let at = home; at >= 0; at = via[at]) volume[at] += people;
      for (const road of touched) time[road] = limit + 1;
    }
  };
  // 空いた道路での判定と、平均した後の判定のどちらにも、通勤以外の車を足す。
  const capacityOf = (road: number) => (trunk[road] ? trunkCapacity : localCapacity);
  const measure = (volume: Float64Array) =>
    Uint8Array.from(volume, (people, road) => {
      const capacity = capacityOf(road);
      const cars = people + (load?.[roads[road]] ?? 0);
      return cars <= capacity ? 1 : cars <= capacity * 2 ? 2 : 3;
    });

  // 空いた道路で1回、その混雑を入れてもう1回流し、平均した交通量で混雑を決める。
  // 前月の結果を引き継がないため、同じ地図なら同じ結果になり、判定が毎月揺れない。
  const free = assign(new Uint8Array(roads.length).fill(1));
  let plan = free;
  let riders = free.boardAll([...seats]);
  /** 混雑の判定に使った、通勤の車の数。 */
  let judged = free.volume;
  let congestion = measure(judged);
  if (congestion.some((level) => level > 1)) {
    const wanting = new Map<number, number>();
    for (const { home, workers: people } of free.flows)
      wanting.set(roadAt[home], (wanting.get(roadAt[home]) ?? 0) + people);
    const { flows: kept, volume, boardAll } = assign(congestion, wanting);
    // 渋滞で通えなくなる人も、通うはずだった職場まで混雑を避けて走る車に数える。
    // 除くと混む道路ほど空いて見え、別の職場へ流すと誰も通わない職場を足すだけで渋滞が消える。
    let lost = free.flows.map((flow) => ({ flow, people: flow.workers }));
    let found = kept.map((flow) => ({ flow, people: flow.workers }));
    /** 空いた道路での通勤と混雑を入れた通勤を、key が同じ人どうしで照合し、両方から除く。 */
    const settle = (key: (flow: CommuteFlow) => number) => {
      const pool = new Map<number, number>();
      const used = new Map<number, number>();
      for (const { flow, people } of found)
        pool.set(key(flow), (pool.get(key(flow)) ?? 0) + people);
      const take = (rows: typeof lost, from: Map<number, number>, to?: Map<number, number>) => {
        for (const row of rows) {
          const at = key(row.flow);
          const left = from.get(at) ?? 0;
          const people = Math.min(row.people, left);
          if (!people) continue;
          row.people -= people;
          from.set(at, left - people);
          to?.set(at, (to.get(at) ?? 0) + people);
        }
      };
      take(lost, pool, used);
      take(found, used);
      lost = lost.filter(({ people }) => people);
      found = found.filter(({ people }) => people);
    };
    // 住宅の人数だけで照合すると、別の職場や鉄道へ移った人の分まで、混む道の車が減る。
    // 同じ職場に同じ手段で通う人から順に照合し、最後に職場も手段も変えた人を除く。
    const mode = ({ rail }: CommuteFlow) => (rail ? 1 : 0);
    settle((flow) => (flow.home * n * n + flow.job) * 2 + mode(flow));
    settle((flow) => flow.home * n * n + flow.job);
    settle((flow) => flow.home * 2 + mode(flow));
    settle((flow) => flow.home);
    // 通えなくなるほど遠い人が先に乗る。
    const left = [...seats];
    const deterred = new Map<number, [number, number][]>();
    for (const { flow, people } of lost.sort((a, b) => b.flow.time - a.flow.time)) {
      // 鉄道から締め出された人は、もともと車ではない。
      if (flow.rail) continue;
      const home = roadAt[flow.home];
      const job = roadAt[flow.job];
      const cars = people - board(home, job, people, left);
      if (!cars) continue;
      const trips = deterred.get(job);
      if (trips) trips.push([home, cars]);
      else deterred.set(job, [[home, cars]]);
    }
    boardAll(left);
    detour(congestion, deterred, volume);
    judged = volume.map((people, road) => (people + free.volume[road]) / 2);
    congestion = measure(judged);
    plan = assign(congestion);
    riders = plan.boardAll([...seats]);
  }
  const { time, flows, commuters } = plan;
  let railRiders = 0;
  let transferRiders = 0;
  for (const { rail, workers: people } of flows)
    if (rail) {
      railRiders += people;
      if (rail.length > 1) transferRiders += people;
      for (const line of new Set(rail.map(({ line }) => line)))
        lineRiders.set(line, (lineRiders.get(line) ?? 0) + people);
    }
  trains?.sections.forEach(({ track, along, seats }, i) => {
    const [ahead, back] = [i * 2, i * 2 + 1].map((at) => ({
      ...unused(seats),
      riders: seats - plan.places[at],
      ...plan.denied.get(at),
    }));
    railSections.set(track, along ? [ahead, back] : [back, ahead]);
  });
  const crowded = plan.crowded();
  let truckJams = 0;
  roads.forEach((id, road) => {
    levels[id] = congestion[road];
    if (congestion[road] === 1) return;
    jams[trunk[road] ? "trunk" : "local"]++;
    if (judged[road] <= capacityOf(road)) truckJams++;
  });

  const judge = (road: number) => {
    if (road < 0) return CommuteState.NO_ROAD;
    if (time[road] <= near) return CommuteState.NEAR;
    if (time[road] <= far) return CommuteState.FAR;
    if (free.time[road] <= far) return CommuteState.JAMMED;
    if (crowded?.[road]) return CommuteState.CROWDED;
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
    truckJams,
    riders,
    seats: capacity,
    railRiders,
    transferRiders,
    lineRiders,
    railSections,
  };
}

import { BUILDING_SIZES, TileType } from "./constants";
import type { GameEngine } from "./engine";
import { mulberry32 } from "./rng";

interface Agent {
  x: number;
  z: number;
  angle: number;
  kind: "car" | "bus" | "person";
  color: string;
}

interface Trip extends Agent {
  route: number[];
  progress: number;
  speed: number;
}

const paint = ["#fdf6e7", "#e36648", "#527192", "#fff9e9", "#f9bf44", "#479994", "#37394a"];

/** 道路上の代表的な往復を抽出する。都市シミュレーションの乱数・セーブには含めない。 */
export class Traffic {
  private trips: Trip[] = [];
  private size = 0;
  readonly congestion = new Map<number, number>();
  busLines = 0;

  get agents(): readonly Agent[] {
    return this.trips;
  }

  rebuild(engine: GameEngine): void {
    const { map, gridSize: n } = engine.state;
    this.size = n;
    this.congestion.clear();
    this.busLines = 0;
    const previous = this.trips;
    this.trips = [];
    const random = mulberry32(73);
    const neighbors: number[][] = [];
    const contacts: number[][] = [];
    const stations = new Map<number, number>();
    const { width, height } = BUILDING_SIZES[TileType.STATION];
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const id = z * n + x;
        if (map[z][x] === TileType.STATION && !stations.has(id)) {
          for (let dz = 0; dz < height; dz++) {
            for (let dx = 0; dx < width; dx++) {
              if (map[z + dz]?.[x + dx] === TileType.STATION) {
                stations.set(id + dz * n + dx, id);
              }
            }
          }
        }
        if (map[z][x] !== TileType.ROAD) continue;
        const roads: number[] = [];
        const lots: number[] = [];
        for (const [cx, cz] of [
          [x - 1, z],
          [x + 1, z],
          [x, z - 1],
          [x, z + 1],
        ]) {
          const tile = map[cz]?.[cx];
          if (tile === undefined || tile === TileType.EMPTY) continue;
          (tile === TileType.ROAD ? roads : lots).push(cz * n + cx);
        }
        neighbors[id] = roads;
        contacts[id] = lots;
        this.congestion.set(id, 0);
      }
    }

    // 道路網ごとに分割。孤立した道路や別の島への架空の移動を除く。
    const seen = new Set<number>();
    const networks: number[][] = [];
    for (const start of this.congestion.keys()) {
      if (seen.has(start)) continue;
      const roads = [start];
      seen.add(start);
      for (const road of roads) {
        for (const next of neighbors[road]) {
          if (seen.has(next)) continue;
          seen.add(next);
          roads.push(next);
        }
      }
      if (roads.length > 1) networks.push(roads);
    }

    // 等距離の道路なので幅優先探索で最短経路を得る。探索ごとに配列を再確保しない。
    const parent = new Int32Array(n * n);
    const queue = new Int32Array(n * n);
    const visited = new Int32Array(n * n);
    let search = 0;
    const shortest = (start: number, end: number): number[] => {
      search++;
      queue[0] = start;
      visited[start] = search;
      let tail = 1;
      for (let i = 0; i < tail && visited[end] !== search; i++) {
        const here = queue[i];
        for (const next of neighbors[here]) {
          if (visited[next] === search) continue;
          visited[next] = search;
          parent[next] = here;
          queue[tail++] = next;
        }
      }
      const route = [end];
      for (let at = end; at !== start; at = parent[at]) route.push(parent[at]);
      return route;
    };

    const add = (kind: Trip["kind"], route: number[], speed: number) => {
      const old = previous[this.trips.length];
      const progress = random() * (route.length - 1) * 2;
      const color = kind === "bus" ? "#ffc33c" : paint[Math.floor(random() * paint.length)];
      if (
        old?.kind === kind &&
        old.route.length === route.length &&
        route.every((id, i) => old.route[i] === id)
      ) {
        this.trips.push(old);
      } else {
        this.trips.push({ kind, route, speed, color, progress, x: 0, z: 0, angle: 0 });
      }
    };

    let cars = 0;
    let walkers = 0;
    for (const roads of networks.sort((a, b) => b.length - a.length)) {
      const stops = new Map<number, number>();
      const homes: number[] = [];
      const jobs: number[] = [];
      for (const road of roads) {
        for (const lot of contacts[road]) {
          const station = stations.get(lot);
          if (station !== undefined && !stops.has(station)) stops.set(station, road);
          const tile = map[Math.floor(lot / n)][lot % n];
          if (tile > 0 && tile <= TileType.RESIDENTIAL_L4) homes.push(road);
          else jobs.push(road);
        }
      }

      // 同じ駅に隣接する複数マスは一つの停留所に集約する。
      const line = [...new Set(stops.values())];
      const serviced = new Set<number>();
      for (let i = 1; i < line.length && this.busLines < 24; i++) {
        const route = shortest(line[i - 1], line[i]);
        for (const id of route) serviced.add(id);
        add("bus", route, 1.25);
        this.busLines++;
      }

      const pick = (lots: number[]) => lots[Math.floor(random() * lots.length)];
      const count = Math.ceil((roads.length + homes.length + jobs.length) / 7);
      for (let i = 0; i < count && cars < 144; i++) {
        const start = pick(homes.length ? homes : roads);
        const destinations = jobs.length ? jobs : roads;
        let end = pick(destinations);
        // 広い街では近場の通勤を優先し、毎回マップ全域を探索する負荷を抑える。
        if (roads.length > 500) {
          const distance = (id: number) =>
            Math.abs((id % n) - (start % n)) + Math.abs(Math.floor(id / n) - Math.floor(start / n));
          for (let j = 0; j < 8; j++) {
            const candidate = pick(destinations);
            if (candidate !== start && (end === start || distance(candidate) < distance(end))) {
              end = candidate;
            }
          }
        }
        if (end === start) end = roads[0] === start ? roads[roads.length - 1] : roads[0];
        const route = shortest(start, end);
        add("car", route, 1.4 + random() * 0.7);
        cars++;
        if (walkers < 96 && (jobs.length || homes.length)) {
          add("person", route, 0.28 + random() * 0.18);
          walkers++;
        }
        // 複数の通勤経路が重なる区間ほど減速。バス路線は自動車需要を軽減する。
        for (const id of route) {
          const demand = serviced.has(id) ? 0.09 : 0.16;
          this.congestion.set(id, Math.min(1, (this.congestion.get(id) ?? 0) + demand));
        }
      }
    }
    this.update(0);
  }

  update(seconds: number): void {
    const n = this.size;
    for (const agent of this.trips) {
      const { route, kind } = agent;
      const last = route.length - 1;
      const at = (i: number) => route[last - Math.abs(last - i)];
      const load =
        kind === "person" ? 0 : (this.congestion.get(at(Math.floor(agent.progress))) ?? 0);
      agent.progress = (agent.progress + seconds * agent.speed * (1 - load * 0.72)) % (2 * last);
      const index = Math.floor(agent.progress);
      const t = agent.progress - index;
      const a = at(index);
      const b = at(index + 1);
      const dx = (b % n) - (a % n);
      const dz = Math.floor(b / n) - Math.floor(a / n);
      const lane = kind === "person" ? 0.405 : 0.145;
      // 折れ点・折り返しでは中心に寄せて車線の切り替え時の位置飛びを防ぐ。
      const entry = index === 0 || a - at(index - 1) !== b - a;
      const exit = index + 1 === 2 * last || at(index + 2) - b !== b - a;
      const offset = lane * Math.min(1, entry ? 3 * t : 1, exit ? 3 * (1 - t) : 1);
      agent.x = (a % n) + dx * t + dz * offset;
      agent.z = Math.floor(a / n) + dz * t - dx * offset;
      agent.angle = Math.atan2(dx, dz);
    }
  }
}

// 性能計測で使う6都市。描画なしとブラウザの計測で同じ都市を使う。
import { City } from "../../src/city";
import type { Commute } from "../../src/commute";
import {
  BUILDING_SIZES,
  JOB_CAPACITY,
  MAP_SIZES,
  TileType as T,
  type MapSize,
} from "../../src/constants";
import {
  applyDraft,
  draftFaults,
  draftOf,
  emptyRail,
  extendDraft,
  railSites,
  setService,
  type Rail,
  type RailDraft,
  type RailPoint,
} from "../../src/rail";
import { createInventory } from "../../src/inventory";
import { sectionUsage } from "../../src/rail-usage";
import { mulberry32, type RNG } from "../../src/rng";
import { river } from "../../src/world";

/** 都市の生成と月次処理では、別の乱数列を使う。 */
export const CITY_SEED = 7;
export const MONTH_SEED = 11;

export type Fixture = {
  id: string;
  kind: "initial" | "dense";
  size: MapSize;
  /** City.save() が書いた文字列。毎回ここから開き直す。 */
  saved: string;
};

const SIZES: MapSize[] = ["small", "medium", "large"];
export const FIXTURES = (["initial", "dense"] as const).flatMap((kind) =>
  SIZES.map((size) => ({ id: `${kind}-${MAP_SIZES[size].gridSize}`, kind, size })),
);

/** 計測用のプロセスだけで使う。並列に呼ぶと乱数列が混ざるため、同期の処理だけを渡す。 */
export function withRandom<R>(random: RNG, run: () => R): R {
  const original = Math.random;
  Math.random = random;
  try {
    return run();
  } finally {
    Math.random = original;
  }
}

/** 保存先をメモリに替える。ブラウザへの書き込み時間は含まれない。 */
export function withStorage<R>(initial: string | null, run: (read: () => string) => R): R {
  let value = initial;
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => value, setItem: (_: string, next: string) => (value = next) },
  });
  try {
    return run(() => value ?? "");
  } finally {
    if (before) Object.defineProperty(globalThis, "localStorage", before);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

const canDevelop = (n: number) => (x: number, z: number) => !river(x, z, n);

export function saveCity(city: City): string {
  return withStorage(null, (read) => {
    if (!city.save()) throw new Error("都市を保存できません");
    return read();
  });
}

/** 描画側の World.reset と同じ川の判定も設定する。 */
export function openCity(saved: string): City {
  const city = withStorage(saved, () => City.load());
  if (!city) throw new Error("都市を開けません");
  city.engine.canDevelop = canDevelop(city.engine.state.gridSize);
  return city;
}

export function createFixture({ id, kind, size }: Omit<Fixture, "saved">): Fixture {
  const city = withRandom(mulberry32(CITY_SEED), () =>
    kind === "initial" ? new City(true, size) : dense(size),
  );
  // 火災と病気で街が変わらないようにし、比較の条件をそろえる。
  city.engine.state.settings.disastersEnabled = false;
  return { id, kind, size, saved: settle(saveCity(city)) };
}

/**
 * 復元すると項目の並び順が変わるため、一度開き直した形にそろえる。
 * 再保存すると鉄道を修復した記録が消えるので、その前に検査する。
 */
export function settle(saved: string): string {
  const city = openCity(saved);
  const broken = violations(city);
  if (broken.length) throw new Error(broken.join("、"));
  return saveCity(city);
}

/** 道路建設の計測に使う空き地。ブラウザの計測で、始点から終点まで道路を引く。 */
export function roadStrip(n: number): { from: RailPoint; to: RailPoint } {
  const at = Math.floor(n / 32) * 8;
  return { from: { x: at + 1, z: at + 4 }, to: { x: at + 7, z: at + 4 } };
}

/** 街の大部分。住宅と職場が混ざる。 */
const MIXED_ZONES = [
  T.EMPTY,
  T.RESIDENTIAL_L1,
  T.RESIDENTIAL_L2,
  T.RESIDENTIAL_L2,
  T.RESIDENTIAL_L3,
  T.RESIDENTIAL_L4,
  T.COMMERCIAL_L1,
  T.COMMERCIAL_L2,
  T.INDUSTRIAL_L1,
  T.OFFICE_L1,
  T.OFFICE_L2,
  T.OFFICE_L3,
];
/** 横1号線の沿線だけ、32マス幅で交互に並べる。隣の地区へ通う人で、必ず乗り残しが出る。 */
const HOUSING_ZONES = [
  T.EMPTY,
  T.RESIDENTIAL_L1,
  T.RESIDENTIAL_L2,
  T.RESIDENTIAL_L2,
  T.RESIDENTIAL_L3,
  T.RESIDENTIAL_L4,
  T.COMMERCIAL_L1,
  T.COMMERCIAL_L2,
];
const WORK_ZONES = [
  T.EMPTY,
  T.RESIDENTIAL_L1,
  T.RESIDENTIAL_L2,
  T.COMMERCIAL_L2,
  T.INDUSTRIAL_L1,
  T.OFFICE_L1,
  T.OFFICE_L2,
  T.OFFICE_L3,
];

/** 8マス間隔の格子道路を、育った建物と駅で埋めた街。 */
function dense(size: MapSize): City {
  const city = new City(false, size);
  const { state } = city.engine;
  const { map, gridSize: n } = state;
  const random = mulberry32(CITY_SEED);
  const dry = canDevelop(n);
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const zones = z >= 16 ? MIXED_ZONES : Math.floor(x / 32) % 2 ? WORK_ZONES : HOUSING_ZONES;
      const zone = zones[Math.floor(random() * zones.length)];
      map[z][x] = z % 8 === 0 || x % 8 === 0 ? T.ROAD : dry(x, z) ? zone : T.EMPTY;
    }

  // 横は8マス、縦は16マスおき。川に掛かる場所には置かない。
  const rows: (RailPoint | null)[][] = [];
  for (let z = 1; z < n - 8; z += 16) {
    const row: (RailPoint | null)[] = [];
    for (let x = 1; x < n - 8; x += 8) {
      const fits = [0, 1].every((j) => [0, 1].every((i) => dry(x + i, z + j)));
      if (fits) for (const j of [z, z + 1]) map[j].fill(T.STATION, x, x + 2);
      row.push(fits ? { x, z } : null);
    }
    rows.push(row);
  }
  // 発電所は20マス、浄水場は15マス以内に届く。
  for (let z = 12; z < n; z += 16)
    for (let x = 12; x < n; x += 16) {
      const at = [x, x + 1, x - 1, x + 2, x - 2].find((u) => dry(u, z) && dry(u, z + 1));
      if (at === undefined) continue;
      map[z][at] = T.POWER_PLANT;
      map[z + 1][at] = T.WATER_TREATMENT;
    }
  const { from, to } = roadStrip(n);
  for (let x = from.x; x <= to.x; x++) map[from.z][x] = T.EMPTY;

  // 横の全列と、縦の1列おき。交わる駅で乗り換えられる。
  const sites = railSites(map);
  let rail = emptyRail();
  const colors = ["#e5533d", "#2f7fd1"];
  const lay = (stops: (RailPoint | null)[], name: string, color: string) => {
    let draft: RailDraft = { id: null, name, color, stops: [], tracks: [] };
    for (const stop of stops) {
      if (!stop) continue;
      const next = extendDraft(rail, sites, draft, stop);
      if ("fault" in next) throw new Error(`${name}を引けません（${next.fault}）`);
      draft = next.draft;
    }
    rail = applyDraft(rail, draft);
  };
  rows.forEach((row, i) => lay(row, `横${i + 1}号線`, colors[0]));
  for (let k = 0; k < rows[0].length; k += 2)
    lay(
      rows.map((row) => row[k]),
      `縦${k / 2 + 1}号線`,
      colors[1],
    );
  city.engine.rail = rail;
  city.engine.inventory = createInventory(map);
  state.money = 100_000_000;
  city.engine.calculatePopulation();
  return city;
}

/** 建設規則に反する所を返す。なければ空。 */
export function violations(city: City): string[] {
  const { state, rail } = city.engine;
  const { map, gridSize: n } = state;
  const found: string[] = [];
  const seen = new Set<number>();
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const type = map[z][x];
      if (type === T.EMPTY || seen.has(z * n + x)) continue;
      if (river(x, z, n) && type !== T.ROAD) found.push(`川の上の施設 ${x},${z}`);
      const { width, height } = BUILDING_SIZES[type] ?? { width: 1, height: 1 };
      for (let j = z; j < z + height; j++)
        for (let i = x; i < x + width; i++) {
          seen.add(j * n + i);
          if (map[j]?.[i] !== type) found.push(`欠けた施設 ${x},${z}`);
        }
    }
  const sites = railSites(map);
  for (const line of rail.lines)
    if (draftFaults(rail, sites, draftOf(rail, line)).length) found.push(`線形の不備 ${line.name}`);
  const { tracks, lines, services } = city.railIssues;
  if (tracks || lines || services) found.push("復元時に鉄道が修復された");
  if (city.inventoryLocked) found.push("在庫の台帳が地図と合わない");
  return found;
}

const count = (map: readonly number[][], test: (tile: number) => boolean) =>
  map.reduce((sum, row) => sum + row.filter(test).length, 0);

export const deniedOf = ({ railSections }: Commute) =>
  [...railSections.values()].flat().reduce((sum, { denied }) => sum + denied, 0);

/** 計測条件として残す値。 */
export function facts(city: City) {
  const { state, rail } = city.engine;
  const { map, settings } = state;
  const commute = city.commute();
  return {
    month: state.month,
    money: Math.round(state.money),
    tax: city.tax,
    budget: city.budget,
    disasters: settings.disastersEnabled,
    autoStreets: city.autoStreets,
    homes: count(map, (t) => t >= T.RESIDENTIAL_L1 && t <= T.RESIDENTIAL_L4),
    workplaces: count(map, (t) => t in JOB_CAPACITY),
    population: state.population,
    jobs: map.flat().reduce((sum, t) => sum + (JOB_CAPACITY[t] ?? 0), 0),
    roads: count(map, (t) => t === T.ROAD),
    streets: count(map, (t) => t === T.LOCAL_ROAD),
    stations: railSites(map).stations.length,
    lines: rail.lines.length,
    sections: rail.tracks.length,
    commuters: commute.commuters,
    railRiders: commute.railRiders,
    transferRiders: commute.transferRiders,
    denied: deniedOf(commute),
  };
}

/** 標準運行で乗り残しが最も多い区間と、その路線を1段階増発したときの変化。 */
export function crowdedLine(rail: Rail, commuteOf: (rail: Rail) => Commute) {
  const before = commuteOf(rail);
  let worst: { line: number; from: number; to: number; denied: number } | null = null;
  for (const line of rail.lines) {
    if (line.service !== 0) continue;
    line.tracks.forEach((id, i) => {
      const track = rail.tracks.find((t) => t.id === id);
      const ways = track && sectionUsage(track, line.stops[i], before);
      ways?.forEach(({ denied }, way) => {
        if (denied > (worst?.denied ?? 0))
          worst = { line: line.id, from: i + 1 + way, to: i + 2 - way, denied };
      });
    });
  }
  // コールバック内の代入は型に反映されないため、宣言した型へ戻す。
  const found = worst as { line: number; from: number; to: number; denied: number } | null;
  if (!found) return null;
  const after = commuteOf(setService(rail, found.line, 1));
  return {
    ...found,
    commuters: [before.commuters, after.commuters],
    allDenied: [deniedOf(before), deniedOf(after)],
  };
}

/**
 * 永続化する内容と、そこから求め直す通勤の結果。都市が同じかを比べる。
 * 在庫と輸送中の一覧は除き、在庫を入れる前の照合値と比べられるようにする。
 * トラックが道路を混ませる影響は、通勤の結果と街の成長に表れる。
 */
export function outcome(city: City): string {
  // truckJams は凡例のために足した値。混雑そのものは levels と jams で照合する。
  const {
    states,
    factors,
    levels,
    lineRiders,
    railSections,
    truckJams: _trucks,
    ...rest
  } = city.commute();
  const { inventory: _, ...town }: Record<string, unknown> = JSON.parse(saveCity(city));
  return JSON.stringify([
    JSON.stringify(town),
    { ...rest, states: [...states], factors: [...factors], levels: [...levels] },
    [...lineRiders],
    [...railSections],
  ]);
}

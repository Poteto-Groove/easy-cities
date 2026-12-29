import { BUILDING_SIZES, RAIL_MODEL, TileType } from "./constants";

/** 線路の格子点。(x, z) は 2×2 駅の左上マスと同じ番号で、敷地の中心 (x + 0.5, z + 0.5) を指す。 */
export type RailPoint = { x: number; z: number };

/** 物理的な線路。路線からは id で参照する。path は曲がり角だけを残した折れ線。 */
export type RailTrack = {
  id: number;
  from: RailPoint;
  to: RailPoint;
  via: RailPoint[];
  path: RailPoint[];
};
/** 運行路線。tracks[i] は stops[i] と stops[i + 1] を結ぶ。 */
export type RailLine = {
  id: number;
  name: string;
  color: string;
  stops: RailPoint[];
  tracks: number[];
  /** 運行規模。RAIL_MODEL.services の番号。 */
  service: number;
};
export type Rail = {
  nextTrack: number;
  nextLine: number;
  tracks: RailTrack[];
  lines: RailLine[];
};

/** 確定前の線路。新設する区間は id が null。 */
export type DraftTrack = Omit<RailTrack, "id"> & { id: number | null };
export type RailDraft = {
  id: number | null;
  name: string;
  color: string;
  stops: RailPoint[];
  tracks: DraftTrack[];
};

/** station: 駅がない、stop: 駅や経由点の重複、point: 置けない場所、route: 通れない */
export type RailFault = "station" | "stop" | "point" | "route";
type Planned = { path: RailPoint[] } | { fault: RailFault };

/** 版1には運行規模がなく、すべて標準として読む。 */
export const RAIL_VERSION = 2;
export const NAME_LIMIT = 24;
export const emptyRail = (): Rail => ({ nextTrack: 1, nextLine: 1, tracks: [], lines: [] });
export const samePoint = (a: RailPoint, b: RailPoint) => a.x === b.x && a.z === b.z;
const distance = (a: RailPoint, b: RailPoint) => Math.abs(a.x - b.x) + Math.abs(a.z - b.z);

/** 線路が避ける敷地。lots は駅と空港のマスだけ、その施設の左上マスの番号を持つ。 */
export type RailSites = {
  n: number;
  stations: RailPoint[];
  centers: Set<number>;
  lots: Int32Array;
};

export function railSites(map: readonly number[][]): RailSites {
  const n = map.length;
  const lots = new Int32Array(n * n).fill(-1);
  const stations: RailPoint[] = [];
  const centers = new Set<number>();
  // 撤去・描画と同じ行優先順で敷地を復元し、隣接する同種施設を区別する。
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const type = map[z][x];
      const id = z * n + x;
      if ((type !== TileType.STATION && type !== TileType.LANDMARK_AIRPORT) || lots[id] >= 0)
        continue;
      const { width, height } = BUILDING_SIZES[type];
      for (let j = z; j < z + height; j++)
        for (let i = x; i < x + width; i++) if (map[j]?.[i] === type) lots[j * n + i] = id;
      if (type === TileType.STATION) {
        stations.push({ x, z });
        centers.add(id);
      }
    }
  return { n, stations, centers, lots };
}

/** 駅のどのマスからでも、同じ駅の基準座標を返す。 */
export function stationAt({ n, centers, lots }: RailSites, x: number, z: number): RailPoint | null {
  if (x < 0 || z < 0 || x >= n || z >= n) return null;
  const id = lots[z * n + x];
  return centers.has(id) ? { x: id % n, z: Math.floor(id / n) } : null;
}

const onGrid = (n: number, { x, z }: RailPoint) =>
  Number.isInteger(x) && Number.isInteger(z) && x >= 0 && z >= 0 && x < n - 1 && z < n - 1;

/** 折れ線を1マスごとの格子点に展開する。斜めや同じ点の連続は null。 */
export function railPoints(path: readonly RailPoint[]): RailPoint[] | null {
  const points = path.slice(0, 1);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const dx = Math.sign(b.x - a.x);
    const dz = Math.sign(b.z - a.z);
    if ((dx === 0) === (dz === 0)) return null;
    for (let step = 1; step <= distance(a, b); step++)
      points.push({ x: a.x + dx * step, z: a.z + dz * step });
  }
  return points;
}

/** 同一直線上の途中の点を省く。 */
function corners(points: readonly RailPoint[]): RailPoint[] {
  return points.filter((p, i) => {
    const a = points[i - 1];
    const b = points[i + 1];
    return !a || !b || !((a.x === p.x && p.x === b.x) || (a.z === p.z && p.z === b.z));
  });
}

export const trackLength = ({ path }: Pick<RailTrack, "path">) =>
  path.reduce((sum, p, i) => (i ? sum + distance(path[i - 1], p) : 0), 0);

/** 向きによらず同じ値になる格子辺の一覧。 */
function trackEdges({ path }: Pick<RailTrack, "path">): string[] {
  const points = railPoints(path) ?? [];
  return points.slice(1).map((b, i) => {
    const a = points[i];
    return `${Math.min(a.x, b.x)},${Math.min(a.z, b.z)},${a.x === b.x ? "z" : "x"}`;
  });
}

/** 線路が使っている格子点。 */
export function railTaken(n: number, tracks: readonly Pick<RailTrack, "path">[]): Set<number> {
  const taken = new Set<number>();
  for (const { path } of tracks)
    for (const { x, z } of railPoints(path) ?? []) taken.add(z * n + x);
  return taken;
}

/** (ax, az) と (bx, bz) を結ぶ辺が空港の敷地の内側を通るか。敷地の境目は通れる。 */
function crossesAirport(
  { n, centers, lots }: RailSites,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): boolean {
  const x = Math.max(ax, bx);
  const z = Math.max(az, bz);
  const one = lots[z * n + x];
  const other = lots[ax === bx ? z * n + x + 1 : (z + 1) * n + x];
  return one >= 0 && one === other && !centers.has(one);
}

const DIRECTIONS = [
  { x: 1, z: 0 },
  { x: 0, z: 1 },
  { x: -1, z: 0 },
  { x: 0, z: -1 },
];
const headingOf = (a: RailPoint, b: RailPoint) =>
  DIRECTIONS.findIndex((d) => d.x === Math.sign(b.x - a.x) && d.z === Math.sign(b.z - a.z));

/** 1区間分の最短経路。同じ距離なら曲がりの少ないものを選ぶ。戻り値は始点を含む。 */
function findLeg(
  n: number,
  from: RailPoint,
  to: RailPoint,
  heading: number,
  open: (ax: number, az: number, bx: number, bz: number) => boolean,
): RailPoint[] | null {
  // 終点からの距離を、始点に届くまで広げる。届かなければ通れない。
  const start = from.z * n + from.x;
  const goal = to.z * n + to.x;
  const distances = new Int32Array(n * n).fill(-1);
  const reached = [goal];
  distances[goal] = 0;
  for (let i = 0; i < reached.length && distances[start] < 0; i++) {
    const id = reached[i];
    const x = id % n;
    const z = (id - x) / n;
    for (const { x: dx, z: dz } of DIRECTIONS) {
      const next = (z + dz) * n + x + dx;
      if (!open(x, z, x + dx, z + dz) || distances[next] >= 0) continue;
      distances[next] = distances[id] + 1;
      reached.push(next);
    }
  }
  if (distances[start] < 0) return null;

  // 距離が1ずつ減る辺だけをたどり、進入方向ごとに曲がりの最小値を求める。
  const bends = new Int32Array(n * n * 4).fill(-1);
  const previous = new Int32Array(n * n * 4).fill(-1);
  const relax = (id: number, facing: number, count: number, state: number, next: number[]) => {
    const x = id % n;
    const z = (id - x) / n;
    DIRECTIONS.forEach((step, d) => {
      const to = (z + step.z) * n + x + step.x;
      if (distances[to] !== distances[id] - 1 || !open(x, z, x + step.x, z + step.z)) return;
      const target = to * 4 + d;
      const total = count + (facing >= 0 && facing !== d ? 1 : 0);
      if (bends[target] < 0) next.push(target);
      else if (bends[target] <= total) return;
      bends[target] = total;
      previous[target] = state;
    });
  };
  let frontier: number[] = [];
  relax(start, heading, 0, -1, frontier);
  for (let left = distances[start] - 1; left > 0; left--) {
    const next: number[] = [];
    for (const state of frontier) relax(state >> 2, state & 3, bends[state], state, next);
    frontier = next;
  }
  // 同点なら縦に着く方、つまり道路と同じく先に横へ進む方を選ぶ。
  let last = -1;
  for (const d of [3, 1, 2, 0]) {
    const state = goal * 4 + d;
    if (bends[state] >= 0 && (last < 0 || bends[state] < bends[last])) last = state;
  }
  const points: RailPoint[] = [];
  for (let state = last; state >= 0; state = previous[state]) {
    const id = state >> 2;
    points.push({ x: id % n, z: Math.floor(id / n) });
  }
  return [from, ...points.reverse()];
}

/**
 * stops（始点、経由点、終点）を指定順に通る線路を作る。
 * taken は他の線路が使う格子点。両端は共通駅として通れる。
 */
export function planTrack(
  sites: RailSites,
  stops: readonly RailPoint[],
  taken: ReadonlySet<number>,
): Planned {
  const { n, centers } = sites;
  const id = (p: RailPoint) => p.z * n + p.x;
  if (stops.some((p) => !onGrid(n, p))) return { fault: "point" };
  if (new Set(stops.map(id)).size < stops.length) return { fault: "stop" };
  if (stops.slice(1, -1).some((p) => centers.has(id(p)) || taken.has(id(p))))
    return { fault: "point" };
  // 通った点と、これから寄る点を避ける。自己交差と逆走を防ぐ。
  const blocked = new Uint8Array(n * n);
  for (const group of [centers, taken, stops.map(id)]) for (const v of group) blocked[v] = 1;
  const points = [stops[0]];
  for (const to of stops.slice(1)) {
    const from = points[points.length - 1];
    const heading = points.length > 1 ? headingOf(points[points.length - 2], from) : -1;
    const ends = [id(from), id(to)];
    const open = (ax: number, az: number, bx: number, bz: number) =>
      bx >= 0 &&
      bz >= 0 &&
      bx < n - 1 &&
      bz < n - 1 &&
      (!blocked[bz * n + bx] || ends.includes(bz * n + bx)) &&
      !crossesAirport(sites, ax, az, bx, bz);
    const leg = findLeg(n, from, to, heading, open);
    if (!leg) return { fault: "route" };
    for (const p of leg.slice(1)) {
      blocked[id(p)] = 1;
      points.push(p);
    }
  }
  return { path: corners(points) };
}

/** 既存の線路が、今の地図と他の線路に対して成り立つか。確定時と読込時に使う。 */
export function trackFault(
  sites: RailSites,
  track: Pick<RailTrack, "from" | "to" | "via" | "path">,
  taken: ReadonlySet<number>,
): RailFault | null {
  const { n, centers } = sites;
  const { from, to, via, path } = track;
  const id = (p: RailPoint) => p.z * n + p.x;
  if (![from, to, ...via, ...path].every((p) => onGrid(n, p))) return "point";
  if (!centers.has(id(from)) || !centers.has(id(to))) return "station";
  const points = railPoints(path);
  if (!points || points.length < 2) return "route";
  if (!samePoint(points[0], from) || !samePoint(points[points.length - 1], to)) return "route";
  const order = new Map(points.map((p, i) => [id(p), i]));
  if (order.size < points.length) return "route";
  let last = 0;
  for (const p of via) {
    const at = order.get(id(p));
    if (at === undefined || at <= last || at >= points.length - 1) return "point";
    last = at;
  }
  for (let i = 1; i < points.length; i++) {
    if (i < points.length - 1 && (centers.has(id(points[i])) || taken.has(id(points[i]))))
      return "route";
    if (crossesAirport(sites, points[i - 1].x, points[i - 1].z, points[i].x, points[i].z))
      return "route";
  }
  return null;
}

/** 施設の敷地の内側を高架が通るか。高架下に建てられない駅と空港だけを調べる。 */
export function underRail(rail: Rail, type: number, x: number, z: number): boolean {
  if ((type !== TileType.STATION && type !== TileType.LANDMARK_AIRPORT) || !rail.tracks.length)
    return false;
  const { width, height } = BUILDING_SIZES[type];
  return rail.tracks.some((track) =>
    (railPoints(track.path) ?? []).some((b, i, points) => {
      const a = points[i - 1];
      if (!a) return false;
      const [ex, ez] = [Math.max(a.x, b.x), Math.max(a.z, b.z)];
      // 辺の両側のマスが、どちらも同じ敷地に入る。
      const [ox, oz] = a.x === b.x ? [ex + 1, ez] : [ex, ez + 1];
      return ex >= x && ez >= z && ox < x + width && oz < z + height;
    }),
  );
}

// ---- 下書き ----

export function draftOf(rail: Rail, line: RailLine): RailDraft {
  const byId = new Map(rail.tracks.map((t) => [t.id, t]));
  const { id, name, color, stops } = line;
  return {
    id,
    name,
    color,
    stops,
    tracks: line.tracks.map((t) => byId.get(t)).filter((t) => t !== undefined),
  };
}

/** 下書きの線路が避ける点。元の路線の線路は除き、同じ下書きの他区間（skip以外）を含める。 */
export function draftTaken(rail: Rail, n: number, draft: RailDraft, skip = -1): Set<number> {
  const own = new Set(rail.lines.find((l) => l.id === draft.id)?.tracks);
  return railTaken(n, [
    ...rail.tracks.filter((t) => !own.has(t.id)),
    ...draft.tracks.filter((_, i) => i !== skip),
  ]);
}

type Edited = { draft: RailDraft } | { fault: RailFault };

/** 下書きの端から駅へ延ばす。pending は端から順に置いた経由点。 */
export function extendDraft(
  rail: Rail,
  sites: RailSites,
  draft: RailDraft,
  station: RailPoint,
  pending: readonly RailPoint[] = [],
  head = false,
): Edited {
  const { stops, tracks } = draft;
  if (stops.some((p) => samePoint(p, station))) return { fault: "stop" };
  if (!stops.length) return { draft: { ...draft, stops: [station] } };
  // 始点側へ延ばすときも、線路の向きは停車順に合わせる。
  const from = head ? station : stops[stops.length - 1];
  const to = head ? stops[0] : station;
  const via = head ? [...pending].reverse() : [...pending];
  const plan = planTrack(sites, [from, ...via, to], draftTaken(rail, sites.n, draft));
  if ("fault" in plan) return plan;
  const track: DraftTrack = { id: null, from, to, via, path: plan.path };
  return {
    draft: head
      ? { ...draft, stops: [station, ...stops], tracks: [track, ...tracks] }
      : { ...draft, stops: [...stops, station], tracks: [...tracks, track] },
  };
}

/** 指定区間の経由点を差し替える。他の区間は変えない。 */
export function rerouteDraft(
  rail: Rail,
  sites: RailSites,
  draft: RailDraft,
  index: number,
  via: RailPoint[],
): Edited {
  const track = draft.tracks[index];
  const taken = draftTaken(rail, sites.n, draft, index);
  const plan = planTrack(sites, [track.from, ...via, track.to], taken);
  if ("fault" in plan) return plan;
  const next = { ...track, via, path: plan.path };
  return { draft: { ...draft, tracks: draft.tracks.map((t, i) => (i === index ? next : t)) } };
}

/** 新しい経由点を、線路に沿った並びのどこへ入れるか。 */
export function viaIndex({ path, via }: DraftTrack, point: RailPoint): number {
  const points = railPoints(path) ?? [];
  let nearest = 0;
  points.forEach((p, i) => {
    if (distance(p, point) < distance(points[nearest], point)) nearest = i;
  });
  return via.filter((v) => points.findIndex((p) => samePoint(p, v)) < nearest).length;
}

/** 新設する辺だけを数えた建設費と、確定後の長さ。 */
export function quoteDraft(rail: Rail, draft: RailDraft) {
  const line = rail.lines.find((l) => l.id === draft.id);
  const own = new Set(line?.tracks);
  const before = rail.tracks.filter((t) => own.has(t.id));
  const built = new Set(before.flatMap(trackEdges));
  const added = draft.tracks.flatMap(trackEdges).filter((e) => !built.has(e)).length;
  const length = draft.tracks.reduce((sum, t) => sum + trackLength(t), 0);
  const change = length - before.reduce((sum, t) => sum + trackLength(t), 0);
  return {
    length,
    added,
    cost: added * RAIL_MODEL.buildCost,
    upkeepChange: change * serviceUpkeep(line?.service ?? 0),
  };
}

/** ある運行規模での、線路1マスの維持費（月額）。 */
export const serviceUpkeep = (service: number) =>
  RAIL_MODEL.upkeep + RAIL_MODEL.services[service].upkeep;

/** 線路の長さと運行規模による、1路線の維持費。両方向の分を含む。 */
export function lineUpkeep(rail: Pick<Rail, "tracks">, line: RailLine, service = line.service) {
  const own = new Set(line.tracks);
  const length = rail.tracks.reduce((sum, t) => sum + (own.has(t.id) ? trackLength(t) : 0), 0);
  return length * serviceUpkeep(service);
}

/** 線路は路線の間で共有しないため、路線ごとの合計が全体の維持費になる。 */
export const railUpkeep = (rail: Pick<Rail, "tracks" | "lines">) =>
  rail.lines.reduce((sum, line) => sum + lineUpkeep(rail, line), 0);

/** 1路線の運行規模だけを変える。 */
export const setService = (rail: Rail, lineId: number, service: number): Rail => ({
  ...rail,
  lines: rail.lines.map((line) => (line.id === lineId ? { ...line, service } : line)),
});

/** 今の地図で成り立たない区間。 */
export function draftFaults(
  rail: Rail,
  sites: RailSites,
  draft: RailDraft,
): { index: number; fault: RailFault }[] {
  return draft.tracks.flatMap((track, index) => {
    const fault = trackFault(sites, track, draftTaken(rail, sites.n, draft, index));
    return fault ? [{ index, fault }] : [];
  });
}

/** 検証済みの下書きを反映する。どの路線も使わない線路は残さない。 */
export function applyDraft(rail: Rail, draft: RailDraft): Rail {
  let { nextTrack, nextLine } = rail;
  const current = rail.lines.find((l) => l.id === draft.id);
  const own = new Set(current?.tracks);
  const built = draft.tracks.map((t) => ({ ...t, id: t.id ?? nextTrack++ }));
  const line: RailLine = {
    id: draft.id ?? nextLine++,
    name: draft.name,
    color: draft.color,
    stops: draft.stops,
    tracks: built.map((t) => t.id),
    service: current?.service ?? 0,
  };
  return {
    nextTrack,
    nextLine,
    tracks: [...rail.tracks.filter((t) => !own.has(t.id)), ...built],
    lines:
      draft.id === null
        ? [...rail.lines, line]
        : rail.lines.map((l) => (l.id === draft.id ? line : l)),
  };
}

// ---- 撤去と分割 ----

/** 元の名前に番号を付け、他の路線と区別する。 */
function splitName(name: string, used: ReadonlySet<string>): string {
  const base = [...name.replace(/（\d+）$/, "")];
  for (let i = 2; ; i++) {
    const suffix = `（${i}）`;
    const next = base.slice(0, NAME_LIMIT - suffix.length).join("") + suffix;
    if (!used.has(next)) return next;
  }
}

/** keep が偽の区間で路線を切る。先頭側が元の路線を引き継ぎ、残りは新しい路線になる。 */
function cutLines(rail: Rail, keep: (line: RailLine, index: number) => boolean): Rail {
  let nextLine = rail.nextLine;
  const names = new Set(rail.lines.map((l) => l.name));
  const lines = rail.lines.flatMap((line) => {
    if (line.tracks.every((_, i) => keep(line, i))) return [line];
    const parts: RailLine[] = [];
    for (let start = 0; start < line.tracks.length; start++) {
      if (!keep(line, start)) continue;
      let end = start;
      while (end < line.tracks.length && keep(line, end)) end++;
      const name = parts.length ? splitName(line.name, names) : line.name;
      names.add(name);
      parts.push({
        ...line,
        id: parts.length ? nextLine++ : line.id,
        name,
        stops: line.stops.slice(start, end + 1),
        tracks: line.tracks.slice(start, end),
      });
      start = end;
    }
    return parts;
  });
  const used = new Set(lines.flatMap((l) => l.tracks));
  return { ...rail, nextLine, lines, tracks: rail.tracks.filter((t) => used.has(t.id)) };
}

/** 駅の撤去・焼失。無関係なら同じオブジェクトを返す。 */
export function cutStation(rail: Rail, station: RailPoint): Rail {
  if (!rail.lines.some((l) => l.stops.some((p) => samePoint(p, station)))) return rail;
  return cutLines(
    rail,
    ({ stops }, i) => !samePoint(stops[i], station) && !samePoint(stops[i + 1], station),
  );
}
export const cutTrack = (rail: Rail, lineId: number, index: number): Rail =>
  cutLines(rail, (line, i) => line.id !== lineId || i !== index);
export const removeLine = (rail: Rail, lineId: number): Rail =>
  cutLines(rail, (line) => line.id !== lineId);

// ---- 保存 ----

export const writeRail = (rail: Rail) => ({ version: RAIL_VERSION, ...rail });

export type RailLoad = {
  rail: Rail;
  /** 読めない新しい版。編集せず、保存時に元のまま書き戻す。 */
  foreign: unknown;
  /** 切断した区間、除外した路線、標準に戻した運行規模の数。 */
  dropped: { tracks: number; lines: number; services: number };
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v < Number.MAX_SAFE_INTEGER;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function readPoint(v: unknown): RailPoint | null {
  return isRecord(v) && typeof v.x === "number" && typeof v.z === "number"
    ? { x: v.x, z: v.z }
    : null;
}
function readPoints(v: unknown): RailPoint[] | null {
  if (!Array.isArray(v)) return null;
  const points = v.map(readPoint).filter((p) => p !== null);
  return points.length === v.length ? points : null;
}

export function readRail(raw: unknown, map: readonly number[][]): RailLoad {
  const dropped = { tracks: 0, lines: 0, services: 0 };
  if (raw === undefined) return { rail: emptyRail(), foreign: undefined, dropped };
  if (!isRecord(raw))
    return { rail: emptyRail(), foreign: undefined, dropped: { ...dropped, lines: 1 } };
  if (raw.version !== 1 && raw.version !== RAIL_VERSION)
    return { rail: emptyRail(), foreign: raw, dropped };

  const sites = railSites(map);
  const rawTracks = list(raw.tracks).filter(isRecord);
  const rawLines = list(raw.lines);
  // 捨てたデータの番号も避け、次の番号が壊れていても再利用しない。
  const next = (value: unknown, ids: unknown[]) =>
    ids.filter(isId).reduce((max, id) => Math.max(max, id + 1), isId(value) ? value : 1);
  const nextTrack = next(raw.nextTrack, [
    ...rawTracks.map((t) => t.id),
    ...rawLines.flatMap((l) => (isRecord(l) ? list(l.tracks) : [])),
  ]);
  let nextLine = next(
    raw.nextLine,
    rawLines.map((l) => (isRecord(l) ? l.id : null)),
  );

  const byId = new Map<number, RailTrack>();
  for (const { id, from: a, to: b, via: v, path: p } of rawTracks) {
    const [from, to, via, path] = [readPoint(a), readPoint(b), readPoints(v), readPoints(p)];
    if (isId(id) && !byId.has(id) && from && to && via && path)
      byId.set(id, { id, from, to, via, path });
  }

  const tracks: RailTrack[] = [];
  const lines: RailLine[] = [];
  const used = new Set<number>();
  const taken = new Set<number>();
  const lineIds = new Set<number>();
  const names = new Set<string>();
  // 往復を重ねた線路の展開で止まらないよう、先に長さを調べる。同じ点を通らない線路は格子点の
  // 数より短く、線路どうしは重ならないため、正しいデータの合計は 2n² に届かない。
  // 合計には、壊れた線路が混じっても正しい線路を残せるだけの余裕を持たせる。
  let room = 8 * sites.n * sites.n;
  const fits = (track: RailTrack) => {
    const length = trackLength(track);
    if (!track.path.every((p) => onGrid(sites.n, p)) || length > room) return false;
    room -= length;
    return true;
  };
  for (const value of rawLines) {
    const stops = isRecord(value) ? readPoints(value.stops) : null;
    const ids = isRecord(value) ? list(value.tracks) : [];
    if (!isRecord(value) || !stops || stops.length < 2 || ids.length !== stops.length - 1) {
      dropped.lines++;
      continue;
    }
    const text = typeof value.name === "string" ? value.name.trim() : "";
    const name = [...text].slice(0, NAME_LIMIT).join("") || "名称未設定";
    const color =
      typeof value.color === "string" && /^#[0-9a-f]{6}$/i.test(value.color)
        ? value.color
        : RAIL_MODEL.colors[0];
    const known = RAIL_MODEL.services.findIndex((_, i) => i === value.service);
    const service = raw.version === 1 ? 0 : Math.max(0, known);
    let part: RailLine | null = null;
    let kept = 0;
    ids.forEach((trackId, i) => {
      const [a, b] = [stops[i], stops[i + 1]];
      const track = isId(trackId) && !used.has(trackId) ? byId.get(trackId) : undefined;
      const linked =
        track &&
        ((samePoint(track.from, a) && samePoint(track.to, b)) ||
          (samePoint(track.from, b) && samePoint(track.to, a)));
      if (
        !track ||
        !linked ||
        part?.stops.some((p) => samePoint(p, b)) ||
        !fits(track) ||
        trackFault(sites, track, taken)
      ) {
        dropped.tracks++;
        part = null;
        return;
      }
      used.add(track.id);
      const points = railPoints(track.path) ?? [];
      for (const p of points) taken.add(p.z * sites.n + p.x);
      tracks.push({ ...track, path: corners(points) });
      if (part) {
        part.stops.push(b);
        part.tracks.push(track.id);
        return;
      }
      // 先頭側だけが元の番号を使う。重複した番号には新しい番号を付ける。
      const id = !kept && isId(value.id) && !lineIds.has(value.id) ? value.id : nextLine++;
      const label = names.has(name) ? splitName(name, names) : name;
      lineIds.add(id);
      names.add(label);
      kept++;
      part = { id, name: label, color, stops: [a, b], tracks: [track.id], service };
      lines.push(part);
    });
    if (!kept) dropped.lines++;
    else if (raw.version !== 1 && known < 0) dropped.services++;
  }
  return { rail: { nextTrack, nextLine, tracks, lines }, foreign: undefined, dropped };
}

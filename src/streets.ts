import { isRoad, STREET_BALANCE, TileType } from "./constants";
import type { RNG } from "./rng";

export interface StreetSite {
  map: readonly (readonly number[])[];
  /** 川など、自動開発できない場所を除く。 */
  allowed?: (x: number, z: number) => boolean;
  /** 撤去済みで再生成しないマス（z * n + x）。 */
  blocked: ReadonlySet<number>;
}

const DIRECTIONS = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
] as const;

/** 幹線から上下左右の歩数。reach を超えるマスは -1 のまま残す。 */
function trunkDistance(map: StreetSite["map"], reach: number): Int16Array {
  const n = map.length;
  const distance = new Int16Array(n * n).fill(-1);
  const queue: number[] = [];
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++)
      if (map[z][x] === TileType.ROAD) {
        distance[z * n + x] = 0;
        queue.push(z * n + x);
      }
  for (const id of queue) {
    if (distance[id] === reach) continue;
    for (const [dx, dz] of DIRECTIONS) {
      const x = (id % n) + dx;
      const z = Math.floor(id / n) + dz;
      if (x < 0 || z < 0 || x >= n || z >= n || distance[z * n + x] >= 0) continue;
      distance[z * n + x] = distance[id] + 1;
      queue.push(z * n + x);
    }
  }
  return distance;
}

/**
 * 今月敷く細街路のマスを返す。地図は変更しない。
 * 起点は更新前の道路に限り、同じ月に新設した細街路からは枝を伸ばさない。
 */
export function planStreets({ map, allowed, blocked }: StreetSite, random: RNG): number[] {
  const n = map.length;
  const { monthlyLimit, spacing, reach, blockMargin, housingRange, minHousing } = STREET_BALANCE;
  const distance = trunkDistance(map, reach);
  const laid = new Set<number>();
  const inside = (x: number, z: number) => x >= 0 && z >= 0 && x < n && z < n;
  const road = (x: number, z: number) =>
    inside(x, z) && (isRoad(map[z][x]) || laid.has(z * n + x));

  const survey = (x: number, z: number, dx: number, dz: number): number[] | null => {
    const cells: number[] = [];
    for (let k = 1; k <= spacing; k++) {
      const cx = x + dx * k;
      const cz = z + dz * k;
      // 街区1つ分を挟んだ先の道路には接続する。それより近い道路には伸ばさない。
      if (k === spacing && road(cx, cz)) break;
      const id = cz * n + cx;
      if (
        !inside(cx, cz) ||
        map[cz][cx] !== TileType.EMPTY ||
        laid.has(id) ||
        blocked.has(id) ||
        distance[id] < 0 ||
        (allowed && !allowed(cx, cz))
      )
        return null;
      cells.push(id);
    }
    // 両脇に街区の幅を確保し、撤去した場所のすぐ隣も空ける。
    // 先端の4マス目は横の道路と接続できるため、道路との間隔は見ない。
    for (let k = 1; k <= cells.length; k++) {
      for (let side = 1 - spacing; side < spacing; side++) {
        const sx = x + dx * k + dz * side;
        const sz = z + dz * k + dx * side;
        if (!side || !inside(sx, sz)) continue;
        if (k < spacing && road(sx, sz)) return null;
        if (Math.abs(side) <= blockMargin && blocked.has(sz * n + sx)) return null;
      }
    }
    // 近くに並行する道路があれば、街区の幅をそろえる。
    const parallel = (gap: number) =>
      road(x + dx + dz * gap, z + dz + dx * gap) || road(x + dx - dz * gap, z + dz - dx * gap);
    if (!parallel(spacing)) {
      for (let gap = spacing + 1; gap < spacing * 2; gap++) if (parallel(gap)) return null;
    }
    return cells;
  };

  const settled = (x: number, z: number) => {
    let homes = 0;
    for (let j = z - housingRange; j <= z + housingRange; j++)
      for (let i = x - housingRange; i <= x + housingRange; i++) {
        if (!inside(i, j)) continue;
        const tile = map[j][i];
        if (tile >= TileType.RESIDENTIAL_L1 && tile <= TileType.RESIDENTIAL_L4) homes++;
      }
    return homes >= minHousing;
  };

  const trunk = (x: number, z: number) => inside(x, z) && map[z][x] === TileType.ROAD;
  const candidates: [number, number, number, number][] = [];
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const tile = map[z][x];
      if (!isRoad(tile) || (allowed && !allowed(x, z))) continue;
      for (const [dx, dz] of DIRECTIONS) {
        // 幹線の終端は伸ばさない。横の細街路は交差点とみなさず、幹線同士の並びだけで判断する。
        if (tile === TileType.ROAD && !trunk(x + dz, z + dx) && !trunk(x - dz, z - dx)) continue;
        if (survey(x, z, dx, dz) && settled(x, z)) candidates.push([x, z, dx, dz]);
      }
    }

  for (let built = 0; built < monthlyLimit && candidates.length; ) {
    const [candidate] = candidates.splice(Math.floor(random() * candidates.length), 1);
    // 先に選んだ細街路との重複や間隔をもう一度確かめる。
    const cells = survey(...candidate);
    if (!cells) continue;
    for (const id of cells) laid.add(id);
    built++;
  }
  return [...laid];
}

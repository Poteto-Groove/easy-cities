import { BUILDING_SIZES } from "./constants";
import { building, type Box } from "./models";

type Point = { x: number; z: number };
type Part = Parameters<Box>;

/** 視線をたどり始める高さ。どの建物よりも高くする。 */
export const PICK_HEIGHT = 6;

/**
 * 画面で指した場所に見えている建物のマス。複数マスの施設は左上のマス。建物がなければ地面のマス。
 * from は視線が高さ PICK_HEIGHT を通る位置、to は地面に届く位置。
 * 斜めから見ると、建物の上の方は奥のマスに重なる。地面の位置だけで選ぶと、奥の建物を選んでしまう。
 */
export function pickCell(map: readonly (readonly number[])[], from: Point, to: Point): Point {
  const n = map.length;
  // 隣のマスへはみ出す部品も拾えるよう、1マス広く調べる。
  const [left, right] = [Math.min(from.x, to.x) - 1, Math.max(from.x, to.x) + 1];
  const [near, far] = [Math.min(from.z, to.z) - 1, Math.max(from.z, to.z) + 1];
  const used = new Uint8Array(n * n);
  let first = Infinity;
  let picked = { x: Math.round(to.x), z: Math.round(to.z) };
  // 描画と同じ順にたどり、隣り合う同種の施設を1棟ずつに分ける。
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const tile = map[z][x];
      if (!tile || used[z * n + x]) continue;
      const { width, height } = BUILDING_SIZES[tile] ?? { width: 1, height: 1 };
      for (let j = z; j < Math.min(n, z + height); j++)
        used.fill(1, j * n + x, j * n + Math.min(n, x + width));
      if (x > right || x + width - 1 < left || z > far || z + height - 1 < near) continue;
      const check: Box = (...part) => {
        const at = hit(part, from, to);
        if (at >= first) return;
        first = at;
        picked = { x, z };
      };
      building(tile, x + (width - 1) / 2, z + (height - 1) / 2, check, () => {});
    }
  return picked;
}

/** 視線が箱に入る位置。from で0、to で1。当たらなければ Infinity。 */
function hit([x, y, z, w, h, d, , yaw = 0, roll = 0]: Part, from: Point, to: Point): number {
  // 描画では縦軸まわりの前に、部品の奥行きの軸まわりに回す。箱の向きに合わせて、逆の順に戻す。
  const turn = (u: number, v: number, t: number): [number, number, number] => {
    const across = u * Math.cos(yaw) - t * Math.sin(yaw);
    return [
      across * Math.cos(roll) + v * Math.sin(roll),
      v * Math.cos(roll) - across * Math.sin(roll),
      u * Math.sin(yaw) + t * Math.cos(yaw),
    ];
  };
  const start = turn(from.x - x, PICK_HEIGHT - y, from.z - z);
  const way = turn(to.x - from.x, -PICK_HEIGHT, to.z - from.z);
  let [enter, leave] = [0, 1];
  for (const [axis, size] of [w, h, d].entries()) {
    const [at, step] = [start[axis], way[axis]];
    if (!step) {
      if (Math.abs(at) > size / 2) return Infinity;
      continue;
    }
    const [a, b] = [(-size / 2 - at) / step, (size / 2 - at) / step];
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
  }
  return enter <= leave ? enter : Infinity;
}

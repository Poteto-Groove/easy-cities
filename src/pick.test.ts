import * as T from "three";
import { describe, expect, test } from "vite-plus/test";
import { BUILDING_SIZES, TileType as Tile } from "./constants";
import { buildingAt, type Box } from "./models";
import { PICK_HEIGHT, pickCell } from "./pick";

const N = 24;
const blank = () => Array.from({ length: N }, () => Array<number>(N).fill(Tile.EMPTY));
const TILES = Object.values(Tile).filter(
  (tile): tile is Tile => typeof tile === "number" && tile !== Tile.EMPTY,
);
/** 画面と同じ形と向きで置いた部品。 */
function partsOn(map: number[][], x: number, z: number) {
  const list: Parameters<Box>[] = [];
  const add: Box = (...part) => {
    list.push(part);
  };
  buildingAt(map, x, z, add, () => {});
  return list;
}
function parts(tile: number, x: number, z: number) {
  const map = blank();
  map[z][x] = tile;
  return partsOn(map, x, z);
}
/** 地面の点を、画面のカメラと同じ角度から指す。tilt は地面からの角度。 */
function look(x: number, z: number, angle = -0.53, tilt = 0.73) {
  const back = PICK_HEIGHT / Math.tan(tilt);
  return [
    { x: x + Math.sin(angle) * back, z: z + Math.cos(angle) * back },
    { x, z },
  ] as const;
}

describe("建物を指す", () => {
  test("どの建物も、視線をたどり始める高さより低い", () => {
    for (const tile of TILES)
      for (let x = 0; x < 8; x++)
        for (let z = 0; z < 8; z++)
          for (const [, y, , w, h] of parts(tile, x, z))
            // 傾けた屋根も収まるよう、幅の分も足す。
            expect(y + h / 2 + w / 2).toBeLessThan(PICK_HEIGHT);
  });

  test("足元でも屋上でも、見えている建物を選ぶ", () => {
    const map = blank();
    map[12][12] = Tile.COMMERCIAL_L4;
    const roof = Math.max(...parts(Tile.COMMERCIAL_L4, 12, 12).map(([, y, , , h]) => y + h / 2));
    for (const tilt of [0.28, 0.73, 1.53])
      for (const angle of [-0.53, 1, 2.6, 4.2])
        for (const height of [0, 0.5, 1]) {
          // 建物の軸の上の点を通る視線が、地面に届く位置。
          const reach = (height * (roof - 0.4)) / Math.tan(tilt);
          const [from, to] = look(
            12 - Math.sin(angle) * reach,
            12 - Math.cos(angle) * reach,
            angle,
            tilt,
          );
          expect(pickCell(map, from, to)).toEqual({ x: 12, z: 12 });
        }
  });

  test("道路に向けて回した建物も、描いた部品のどこからでも選べる", () => {
    const zoned = TILES.filter((tile) => tile > 0);
    for (const [dx, dz] of [
      [0, 1],
      [1, 0],
      [0, -1],
      [-1, 0],
    ])
      for (const tile of zoned) {
        const map = blank();
        map[12][12] = tile;
        map[12 + dz][12 + dx] = Tile.LOCAL_ROAD;
        for (const [x, y, z] of partsOn(map, 12, 12))
          for (const angle of [0, 1.6, 3.1, 4.7]) {
            // 部品の中心を通る視線が、地面に届く位置。
            const reach = y / Math.tan(0.73);
            const at = look(x - Math.sin(angle) * reach, z - Math.cos(angle) * reach, angle);
            expect(pickCell(map, ...at)).toEqual({ x: 12, z: 12 });
          }
      }
  });

  test("手前の高い建物に隠れた店を選ばない", () => {
    const map = blank();
    map[12][12] = Tile.COMMERCIAL_L1;
    const [from, to] = look(12, 12, 0);
    expect(pickCell(map, from, to)).toEqual({ x: 12, z: 12 });
    // 視線は z の大きい側から来る。
    map[13][12] = Tile.RESIDENTIAL_L4;
    expect(pickCell(map, from, to)).toEqual({ x: 12, z: 13 });
  });

  test("空き地、道路、地図の外は、地面のマスを返す", () => {
    const map = blank();
    map[5][6] = Tile.ROAD;
    for (const [x, z] of [
      [6.2, 4.8],
      [9, 9],
      [-3, 30],
    ])
      expect(pickCell(map, ...look(x, z))).toEqual({ x: Math.round(x), z: Math.round(z) });
  });

  test("隣り合う同じ施設は、描画と同じく1棟ずつに分ける", () => {
    const map = blank();
    for (const z of [8, 9]) map[z].fill(Tile.PARK, 8, 12);
    expect(pickCell(map, ...look(9.2, 8.6, 0, 1.53))).toEqual({ x: 8, z: 8 });
    expect(pickCell(map, ...look(10.8, 8.6, 0, 1.53))).toEqual({ x: 10, z: 8 });
  });

  test("回転と傾きのある部品も、Three.js の当たり判定と同じ建物になる", () => {
    const map = blank();
    const spots = TILES.filter((tile) => !BUILDING_SIZES[tile]).map((tile, i) => {
      const [x, z] = [8 + (i % 4), 8 + Math.floor(i / 4)];
      map[z][x] = tile;
      return { x, z };
    });
    // 隣の道路で向きが変わるため、全部並べてから部品を集める。
    const list = spots.flatMap(({ x, z }) => partsOn(map, x, z).map((part) => ({ x, z, part })));
    const cube = new T.BoxGeometry();
    const meshes = list.map(({ x, z, part: [u, y, v, w, h, d, , yaw = 0, roll = 0] }) => {
      const mesh = new T.Mesh(cube);
      mesh.position.set(u, y, v);
      mesh.scale.set(w, h, d);
      mesh.rotation.set(0, yaw, roll, "YXZ");
      mesh.updateMatrixWorld();
      mesh.userData = { x, z };
      return mesh;
    });
    const caster = new T.Raycaster();
    let hits = 0;
    for (let i = 0; i < 400; i++) {
      const spot = (k: number) => 7 + 7 * T.MathUtils.euclideanModulo(Math.sin(i + k) * 4375.85, 1);
      const [from, to] = look(spot(1), spot(2), i, 0.3 + (i % 12) / 10);
      const start = new T.Vector3(from.x, PICK_HEIGHT, from.z);
      const way = new T.Vector3(to.x, 0, to.z).sub(start);
      caster.set(start, way.clone().normalize());
      caster.far = way.length();
      const [first] = caster.intersectObjects(meshes, false);
      if (!first) continue;
      hits++;
      expect(pickCell(map, from, to)).toEqual(first.object.userData);
    }
    expect(hits).toBeGreaterThan(100);
  });
});

import { Box3, Object3D, Vector3 } from "three";
import { describe, expect, test } from "vite-plus/test";
import { TileType as T } from "./constants";
import { factory, factoryL2, grocer, grocerL2, house, houseL2, LOT_STYLES } from "./lots";
import { building, buildingAt, frontage, type Box } from "./models";

type Part = Parameters<Box>;
const WINDOWS = new Set(["#42798f", "#75b5c7", "#33627b", "#9dd7dc"]);

const object = new Object3D();
/** world.ts と同じ計算で置いた部品の、8つの角。 */
function cornersOf([x, y, z, w, h, d, , yaw = 0, roll = 0]: Part) {
  object.position.set(x, y, z);
  object.scale.set(w, h, d);
  object.rotation.set(0, yaw, roll, "YXZ");
  object.updateMatrix();
  return [0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
    new Vector3((i & 1) - 0.5, ((i >> 1) & 1) - 0.5, (i >> 2) - 0.5).applyMatrix4(object.matrix),
  );
}
const boundsOf = (part: Part) => new Box3().setFromPoints(cornersOf(part));
function partsOf(type: number, x: number, z: number, front: number | null = null) {
  const parts: Part[] = [];
  const trees: [number, number][] = [];
  building(
    type,
    x,
    z,
    (...part) => parts.push(part),
    (u, v) => trees.push([u, v]),
    front,
  );
  return { parts, trees };
}
const draw = (model: (b: Box, style: number) => void, style: number) => {
  const parts: Part[] = [];
  model((...part) => parts.push(part), style);
  return parts;
};
/** 5×5マスの中央に敷地を置き、指定した場所だけに道路を敷く。 */
function around(roads: [dx: number, dz: number, tile: number][]) {
  const map = Array.from({ length: 5 }, () => Array<number>(5).fill(T.EMPTY));
  map[2][2] = T.RESIDENTIAL_L1;
  for (const [dx, dz, tile] of roads) map[2 + dz][2 + dx] = tile;
  return frontage(map, 2, 2);
}

describe("建物の向き", () => {
  test.each([
    ["下", 0, 1, 0],
    ["右", 1, 0, 1],
    ["上", 0, -1, 2],
    ["左", -1, 0, 3],
  ])("%sの道路に正面を向ける", (_, dx, dz, turns) => {
    expect(around([[dx, dz, T.LOCAL_ROAD]])).toBe(turns);
    expect(around([[dx * 2, dz * 2, T.ROAD]])).toBe(turns);
    // 搬入口の庇は正面にだけある。向いた側へ寄っているかで確かめる。
    const awning = partsOf(T.INDUSTRIAL_L1, 40, 40, turns).parts.find(
      ([, y, , , h]) => y === 0.333 && h === 0.044,
    );
    if (!awning) throw new Error("庇がありません");
    const center = boundsOf(awning).getCenter(new Vector3());
    expect((center.x - 40) * dx + (center.z - 40) * dz).toBeCloseTo(0.242);
  });

  test("隣の道路、幹線の順に優先する", () => {
    const [right, up, down] = [1, 2, 0];
    expect(
      around([
        [1, 0, T.LOCAL_ROAD],
        [0, -2, T.ROAD],
      ]),
    ).toBe(right);
    expect(
      around([
        [1, 0, T.LOCAL_ROAD],
        [0, -1, T.ROAD],
      ]),
    ).toBe(up);
    expect(
      around([
        [2, 0, T.LOCAL_ROAD],
        [0, 2, T.ROAD],
      ]),
    ).toBe(down);
  });

  test("条件が同じ道路に挟まれた敷地は、どちらかを向き、毎回同じになる", () => {
    const seen = new Set<number | null>();
    const map = Array.from({ length: 40 }, (_, z) =>
      Array.from({ length: 40 }, () => (z % 2 ? T.RESIDENTIAL_L1 : T.LOCAL_ROAD)),
    );
    for (let x = 0; x < 40; x++) {
      const front = frontage(map, x, 5);
      expect(frontage(map, x, 5)).toBe(front);
      seen.add(front);
    }
    expect(seen).toEqual(new Set([0, 2]));
  });

  test("近くに道路がなければ決めず、地図の端でも失敗しない", () => {
    expect(around([])).toBeNull();
    expect(around([[1, 1, T.ROAD]])).toBeNull();
    expect(frontage([[T.RESIDENTIAL_L1]], 0, 0)).toBeNull();
  });

  test("向きを変えても、同じ建物をその場で回しただけになる", () => {
    const zoned = [1, 2, 3, 4, 11, 12, 13, 14, 21, 22, 23, 24, 31, 32, 33, 34];
    const [cx, cz] = [10, 12];
    for (const type of zoned) {
      const base = partsOf(type, cx, cz, 0);
      for (const turns of [1, 2, 3]) {
        const spin = (x: number, z: number): [number, number] => {
          let [u, v] = [x - cx, z - cz];
          for (let i = 0; i < turns; i++) [u, v] = [v, -u];
          return [cx + u, cz + v];
        };
        const placed = partsOf(type, cx, cz, turns);
        expect(placed.parts.map((part) => part[6])).toEqual(base.parts.map((part) => part[6]));
        placed.parts.forEach((part, i) => {
          // 外形の範囲だけでは、屋根の傾きが逆でも同じ値になる。8つの角で比べる。
          const got = cornersOf(part);
          for (const { x, y, z } of cornersOf(base.parts[i])) {
            const [wantX, wantZ] = spin(x, z);
            const want = new Vector3(wantX, y, wantZ);
            expect(Math.min(...got.map((corner) => corner.distanceTo(want)))).toBeLessThan(1e-6);
          }
        });
      }
    }
  });

  test("地図から作るときは、道路に向け、施設は敷地の中心に置く", () => {
    const map = Array.from({ length: 12 }, () => Array<number>(12).fill(T.EMPTY));
    map[5][5] = T.INDUSTRIAL_L1;
    map[5][4] = T.LOCAL_ROAD;
    for (const z of [8, 9]) map[z].fill(T.HOSPITAL, 8, 10);
    const from = (x: number, z: number) => {
      const parts: Part[] = [];
      buildingAt(
        map,
        x,
        z,
        (...part) => parts.push(part),
        () => {},
      );
      return parts;
    };
    expect(from(5, 5)).toEqual(partsOf(T.INDUSTRIAL_L1, 5, 5, 3).parts);
    expect(from(8, 8)).toEqual(partsOf(T.HOSPITAL, 8.5, 8.5).parts);
  });

  test("駅や公園などの施設は回さない", () => {
    for (const type of [T.STATION, T.PARK, T.HOSPITAL, T.POWER_PLANT])
      expect(partsOf(type, 8.5, 12.5, 1)).toEqual(partsOf(type, 8.5, 12.5));
  });
});

describe("Lv.1とLv.2の外観", () => {
  const models = [
    {
      name: "住宅Lv.1",
      type: T.RESIDENTIAL_L1,
      draw: house,
      count: LOT_STYLES.house,
      parts: 12,
      lit: [2],
    },
    {
      name: "住宅Lv.2",
      type: T.RESIDENTIAL_L2,
      draw: houseL2,
      count: LOT_STYLES.house,
      parts: 15,
      lit: [4, 5, 5],
    },
    {
      name: "商店Lv.1",
      type: T.COMMERCIAL_L1,
      draw: grocer,
      count: LOT_STYLES.grocer,
      parts: 14,
      lit: [3],
    },
    {
      name: "商店Lv.2",
      type: T.COMMERCIAL_L2,
      draw: grocerL2,
      count: LOT_STYLES.grocer,
      parts: 15,
      lit: [6],
    },
    {
      name: "工場Lv.1",
      type: T.INDUSTRIAL_L1,
      draw: factory,
      count: LOT_STYLES.factory,
      parts: 11,
      lit: [2],
    },
    {
      name: "工場Lv.2",
      type: T.INDUSTRIAL_L2,
      draw: factoryL2,
      count: LOT_STYLES.factory,
      parts: 15,
      lit: [2],
    },
  ];

  test("住宅36通り、商店3通り、工場2通り", () => {
    expect(LOT_STYLES).toEqual({ house: 36, grocer: 3, factory: 2 });
    for (const model of models) {
      const looks = Array.from({ length: model.count }, (_, i) =>
        JSON.stringify(draw(model.draw, i)),
      );
      expect(new Set(looks).size).toBe(model.count);
    }
  });

  test.each(models)("$nameは敷地に収まり、部品と光る窓が増えない", (model) => {
    for (let style = 0; style < model.count; style++) {
      const parts = draw(model.draw, style);
      expect(parts.length).toBeLessThanOrEqual(model.parts);
      expect(parts.filter((part) => WINDOWS.has(part[6]))).toHaveLength(
        model.lit[style % model.lit.length],
      );
      const all = new Box3();
      for (const part of parts) all.union(boundsOf(part));
      expect(all.min.y).toBeCloseTo(0);
      expect(Math.max(-all.min.x, -all.min.z, all.max.x, all.max.z)).toBeLessThanOrEqual(0.5);
    }
  });

  // 最後の値は、形ごとの玄関・店の扉・シャッターの幅。
  test.each([
    ["住宅", T.RESIDENTIAL_L1, house, houseL2, LOT_STYLES.house, [0.173, 0.153, 0.14]],
    ["商店", T.COMMERCIAL_L1, grocer, grocerL2, LOT_STYLES.grocer, [0.178]],
    ["工場", T.INDUSTRIAL_L1, factory, factoryL2, LOT_STYLES.factory, [0.357]],
  ] as const)("%sは育っても外観の番号と入口を引き継ぐ", (_, type, before, after, count, doors) => {
    // 座標の足し引きで生じる端数と、省略した傾きをそろえてから比べる。
    const key = (parts: Part[]) =>
      JSON.stringify(
        parts.map(([x, y, z, w, h, d, color, yaw = 0, roll = 0]) => [
          color,
          ...[x, y, z, w, h, d, yaw, roll].map((n) => Number(n.toFixed(5))),
        ]),
      );
    const numbers = (model: typeof before, level: number) => {
      const looks = Array.from({ length: count }, (_, i) => key(draw(model, i)));
      return Array.from({ length: 200 }, (_, i) => {
        const [x, z] = [i % 20, Math.floor(i / 20)];
        const { parts } = partsOf(type + level, x, z, 0);
        return looks.indexOf(key(parts.map(([u, y, v, ...rest]) => [u - x, y, v - z, ...rest])));
      });
    };
    const young = numbers(before, 0);
    expect(young).not.toContain(-1);
    expect(numbers(after, 1)).toEqual(young);
    for (let style = 0; style < count; style++) {
      const [small, tall] = [draw(before, style), draw(after, style)];
      const top = (parts: Part[]) => Math.max(...parts.map((part) => boundsOf(part).max.y));
      expect(top(tall)).toBeGreaterThan(top(small) + 0.15);
      const door = (parts: Part[]) =>
        parts.filter((part) => part[3] === doors[style % doors.length]);
      expect(door(small)).toHaveLength(1);
      expect(door(tall)).toEqual(door(small));
    }
  });

  test.each(models)("$nameの外観は場所で決まり、街にまんべんなく出る", (model) => {
    const seen = new Map<string, number>();
    for (let z = 0; z < 64; z++)
      for (let x = 0; x < 64; x++) {
        const { parts } = partsOf(model.type, x, z, 0);
        const look = JSON.stringify(
          parts.map(([u, y, v, w, h, d, ...rest]) => [
            (u - x).toFixed(5),
            y,
            (v - z).toFixed(5),
            w,
            h,
            d,
            ...rest,
          ]),
        );
        seen.set(look, (seen.get(look) ?? 0) + 1);
      }
    expect(partsOf(model.type, 7, 9)).toEqual(partsOf(model.type, 7, 9));
    expect(seen.size).toBe(model.count);
    const even = 4096 / model.count;
    for (const times of seen.values()) {
      expect(times).toBeGreaterThan(even * 0.6);
      expect(times).toBeLessThan(even * 1.4);
    }
  });
});

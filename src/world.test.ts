import * as T from "three";
import { describe, expect, test } from "vite-plus/test";
import type { Box } from "./models";
import { Batch } from "./world";

type Row = Parameters<Box>;

/** 高速化する前の書き方。Three.js の計算をそのまま使う。 */
function reference(rows: readonly Row[]) {
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), rows.length);
  const dummy = new T.Object3D();
  const tint = new T.Color();
  rows.forEach(([x, y, z, w, h, d, c, a = 0, b = 0], i) => {
    dummy.position.set(x, y, z);
    dummy.scale.set(w, h, d);
    dummy.rotation.set(0, a, b, "YXZ");
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    mesh.setColorAt(i, tint.set(c));
  });
  return mesh;
}
function bake(rows: readonly Row[], batch = new Batch(), material?: T.Material) {
  const group = new T.Group();
  for (const row of rows) batch.add(...row);
  batch.bake(group, material);
  const [mesh] = group.children;
  if (!(mesh instanceof T.InstancedMesh)) throw new Error("描画データがありません");
  expect(group.children).toHaveLength(1);
  return mesh;
}
function expectSame(mesh: T.InstancedMesh, rows: readonly Row[]) {
  const right = reference(rows);
  expect(mesh.count).toBe(rows.length);
  expect(mesh.instanceMatrix.array).toEqual(right.instanceMatrix.array);
  expect(mesh.instanceColor?.array).toEqual(right.instanceColor?.array);
  expect([mesh.instanceMatrix.itemSize, mesh.instanceMatrix.count]).toEqual([16, rows.length]);
  expect([mesh.instanceColor?.itemSize, mesh.instanceColor?.count]).toEqual([3, rows.length]);
}

const COLORS = ["#42798f", "#87c643", "#fff8e8", "#000000", "#1c2b36", "#f74639"];
/** 256マスの街と同じ範囲の、端数のある値。turned は回転を付ける割合。 */
const city = (count: number, turned: number): Row[] =>
  Array.from({ length: count }, (_, i) => {
    const at = (k: number) => T.MathUtils.euclideanModulo(Math.sin(i * 12.9898 + k) * 43758.5, 1);
    const box: Row = [
      at(1) * 256,
      at(2) * 9,
      at(3) * 256,
      at(4) * 2 + 0.01,
      at(5) * 6 + 0.01,
      at(6) * 2 + 0.01,
      COLORS[i % COLORS.length],
    ];
    if (at(7) < turned) box.push(at(8) * 10 - 5, at(9) < 0.5 ? 0 : at(9) - 0.5);
    return box;
  });

describe("描画データの作成", () => {
  test.each([0, 0.5, 1])("回転の割合が%dでも、位置・大きさ・色が前の計算と同じ", (turned) => {
    const rows = city(600, turned);
    expectSame(bake(rows), rows);
  });

  test("水平の回転と傾きは、片方だけでも効く", () => {
    const rows: Row[] = [
      [1.5, 0.4, 2.5, 0.4, 0.14, 0.3, "#5aae48", Math.PI / 4],
      [1.5, 0.4, 2.5, 0.4, 0.14, 0.3, "#5aae48", 0, 0.6],
      [1.5, 0.4, 2.5, 0.4, 0.14, 0.3, "#5aae48", 0, 0],
    ];
    const mesh = bake(rows);
    expectSame(mesh, rows);
    const matrix = (i: number) => mesh.instanceMatrix.array.slice(i * 16, i * 16 + 16);
    expect(matrix(0)).not.toEqual(matrix(2));
    expect(matrix(1)).not.toEqual(matrix(2));
  });

  test("回転が数値でないときも、前の計算と同じ値になる", () => {
    const turns = [
      [NaN, 0],
      [0, NaN],
      [NaN, NaN],
    ];
    const rows = turns.map(([a, b]): Row => [1.5, 0.4, 2.5, 0.4, 0.14, 0.3, "#5aae48", a, b]);
    expectSame(bake(rows), rows);
  });

  test("同じ入れ物で作り直しても、前の部品や色が残らない", () => {
    const batch = new Batch();
    const first = city(300, 0.3);
    const second = first.slice(0, 100).map((row): Row => {
      const next: Row = [...row];
      next[6] = "#a1b2c3";
      return next;
    });
    const before = bake(first, batch);
    expectSame(bake(second, batch), second);
    expectSame(before, first);
    expectSame(bake(first, batch), first);
  });

  test("部品がなければ何も加えない", () => {
    const group = new T.Group();
    new Batch().bake(group);
    expect(group.children).toEqual([]);
  });

  test("影と材質の指定を保つ", () => {
    const material = new T.MeshBasicMaterial();
    const batch = new Batch();
    const rows = city(3, 0);
    expect(bake(rows, batch, material).material).toBe(material);
    const mesh = bake(rows, batch);
    expect(mesh.material).toBe(batch.material);
    expect([mesh.castShadow, mesh.receiveShadow]).toEqual([true, true]);
  });
});

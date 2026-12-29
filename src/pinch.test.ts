import { expect, test } from "vite-plus/test";
import { trackFingers } from "./pinch";

const at = (x: number, y: number) => ({ x, y });

test("1本の指では、地図の操作にしない", () => {
  const fingers = trackFingers();
  fingers.down(1, at(0, 0), true);
  expect(fingers.move(1, at(50, 0))).toBeNull();
  expect(fingers.active).toBe(false);
});

test("2本の指の間隔と中点の動きを返す", () => {
  const fingers = trackFingers();
  fingers.down(1, at(0, 0), true);
  fingers.down(2, at(100, 0), false);
  expect(fingers.active).toBe(true);
  expect(fingers.move(2, at(200, 0))).toEqual({
    from: at(50, 0),
    to: at(100, 0),
    spread: 2,
    turn: 0,
  });
});

test("小さな傾きでは回さず、ひねり続けると時計回りの角度を返す", () => {
  const fingers = trackFingers();
  fingers.down(1, at(0, 0), true);
  fingers.down(2, at(100, 0), false);
  const spin = (angle: number) =>
    fingers.move(2, at(100 * Math.cos(angle), 100 * Math.sin(angle)))?.turn;
  expect(spin(0.1)).toBe(0);
  expect(spin(-0.1)).toBe(0);
  expect(spin(0.2)).toBe(0);
  expect(spin(0.3)).toBeCloseTo(0.1);
  expect(spin(0.2)).toBeCloseTo(-0.1);
});

test("1本離しても、全部の指が離れるまで、残った指で建設や移動を始めない", () => {
  const fingers = trackFingers();
  fingers.down(1, at(0, 0), true);
  fingers.down(2, at(100, 0), false);
  fingers.up(1);
  expect(fingers.active).toBe(true);
  expect(fingers.move(2, at(300, 0))).toBeNull();
  fingers.up(2);
  expect(fingers.active).toBe(false);
  fingers.down(3, at(0, 0), true);
  expect(fingers.active).toBe(false);
});

test("指が重なっても、3本目が触れても、拡大率が跳ばない", () => {
  const fingers = trackFingers();
  fingers.down(1, at(0, 0), true);
  fingers.down(2, at(100, 0), false);
  expect(fingers.move(2, at(0, 0))?.spread).toBeCloseTo(0.24);
  expect(fingers.move(2, at(1, 0))?.spread).toBe(1);
  fingers.down(3, at(500, 500), false);
  expect(fingers.move(3, at(0, 500))).toBeNull();
});

test("もう片方の指が地図の外にあっても、地図の指で建設や選択をしない", () => {
  const fingers = trackFingers();
  fingers.outside();
  expect(fingers.active).toBe(false);
  // 地図の指が先。
  fingers.down(1, at(0, 0), true);
  fingers.outside();
  expect(fingers.active).toBe(true);
  fingers.up(1);
  expect(fingers.active).toBe(false);
  // 地図の外の指が先。
  fingers.down(2, at(0, 0), false);
  expect(fingers.active).toBe(true);
});

test("離れた知らせが届かなくても、次に触れたときは1本目から数え直す", () => {
  const fingers = trackFingers();
  fingers.down(1, at(0, 0), true);
  fingers.down(2, at(100, 0), false);
  fingers.down(3, at(0, 0), true);
  expect(fingers.active).toBe(false);
  expect(fingers.move(3, at(50, 0))).toBeNull();
});

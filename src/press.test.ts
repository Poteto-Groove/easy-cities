import { expect, test } from "vite-plus/test";
import { nearPress } from "./press";

test("押した位置から5px以上離れたら、どの向きでもクリックにしない", () => {
  const press = { x: 100, y: 200 };
  const at = (dx: number, dy: number) => nearPress(press, { x: 100 + dx, y: 200 + dy });
  expect([at(0, 0), at(4.9, 0), at(0, -4.9), at(-3, 3)]).toEqual([true, true, true, true]);
  expect([at(5, 0), at(0, -5), at(-3, 4), at(4, 4), at(300, 0)]).toEqual(Array(5).fill(false));
});

import type { Box } from "./models";

// Lv.1 の住宅・食料品店・食品工場。正面は +Z。引数は外観の番号で、0 始まり。
// 夜に光らせる窓だけに glass と pane を使う（world.ts が色の一致で見分ける）。
const timber = "#75432e",
  stone = "#c6bfac",
  glass = "#33627b",
  pane = "#75b5c7";
const across = -Math.PI / 2;

const roofs = [
  { tile: "#364f68", edge: "#243d54", ridge: "#2a4158" },
  { tile: "#a4503c", edge: "#71382e", ridge: "#863d32" },
  { tile: "#477268", edge: "#294e49", ridge: "#325952" },
  { tile: "#605c60", edge: "#3a383f", ridge: "#49464c" },
];
type Roof = (typeof roofs)[number];
const walls = ["#ffedca", "#f1f0e7", "#dbb496"];
const shops = [
  { stripe: "#198567", sign: "#fff0c1", roof: "#d4764e", edge: "#8c4935" },
  { stripe: "#c54b39", sign: "#ffdb92", roof: "#4a627a", edge: "#344456" },
  { stripe: "#355c92", sign: "#c2e4df", roof: "#5f887d", edge: "#375e58" },
];
const plants = [
  { steel: "#35586a", zinc: "#54899c", safety: "#ffad32", wall: "#e7e6d9", gable: "#b5caca" },
  { steel: "#515662", zinc: "#8e695c", safety: "#ef743d", wall: "#d8dcd8", gable: "#c0bab0" },
];
const shapes = [longSide, gableEnd, splitRoof];
/** 選べる外観の数。住宅は形・屋根・壁の組み合わせ。 */
export const LOT_STYLES = {
  house: shapes.length * roofs.length * walls.length,
  grocer: shops.length,
  factory: plants.length,
};

export function house(b: Box, style: number) {
  const roof = roofs[Math.floor(style / shapes.length) % roofs.length];
  const wall = walls[Math.floor(style / (shapes.length * roofs.length)) % walls.length];
  shapes[style % shapes.length](b, roof, wall);
}

/** 平入り。棟が通りと平行で、庭に面した掃き出し窓がある。 */
function longSide(b: Box, roof: Roof, wall: string) {
  b(0, 0.018, 0, 0.982, 0.036, 0.982, "#a7be66");
  b(0.045, 0.196, -0.095, 0.69, 0.32, 0.53, wall);
  b(-0.091, 0.205, 0.172, 0.346, 0.191, 0.017, glass);
  b(0.249, 0.192, 0.173, 0.173, 0.221, 0.022, timber);
  b(0.045, 0.22, -0.117, 0.705, 0.127, 0.287, glass);
  b(0.045, 0.377, -0.095, 0.692, 0.102, 0.318, wall);
  for (const side of [-1, 1])
    b(0.045, 0.396, -0.095 + side * 0.174, 0.382, 0.077, 0.843, roof.tile, across, -side * 0.35);
  b(0.045, 0.485, -0.095, 0.868, 0.054, 0.061, roof.ridge);
  b(-0.153, 0.108, 0.412, 0.503, 0.144, 0.083, "#54853a");
  b(0.25, 0.046, 0.333, 0.176, 0.02, 0.303, stone);
  b(-0.327, 0.22, 0.291, 0.18, 0.368, 0.17, "#527e35", 0.24);
}

/** 妻入り。通りに妻壁を向け、横に細い植え込みを残す。 */
function gableEnd(b: Box, roof: Roof, wall: string) {
  const x = -0.052;
  b(0, 0.018, 0, 0.982, 0.036, 0.982, "#afc275");
  b(x, 0.198, -0.102, 0.584, 0.324, 0.61, wall);
  b(x, 0.38, -0.102, 0.31, 0.094, 0.606, wall);
  for (const side of [-1, 1])
    b(x + side * 0.156, 0.397, -0.102, 0.355, 0.083, 0.742, roof.tile, 0, -side * 0.4);
  b(x, 0.487, -0.102, 0.06, 0.057, 0.782, roof.ridge);
  b(x, 0.206, -0.137, 0.602, 0.116, 0.242, glass);
  b(-0.211, 0.167, 0.214, 0.153, 0.253, 0.026, timber);
  // 正面と背面の窓を1つの部品で兼ねる。
  b(0.054, 0.188, -0.09625, 0.238, 0.164, 0.6275, pane);
  b(x, 0.312, 0.26, 0.604, 0.034, 0.158, roof.edge);
  b(-0.211, 0.046, 0.352, 0.191, 0.02, 0.275, stone);
  b(0.36, 0.125, 0.025, 0.123, 0.178, 0.813, "#659445");
}

/** 段違いの片流れ。居間と、手前に出た玄関で軒の高さを変える。 */
function splitRoof(b: Box, roof: Roof, wall: string) {
  b(0, 0.018, 0, 0.982, 0.036, 0.982, "#aac271");
  b(-0.156, 0.216, -0.119, 0.452, 0.36, 0.58, wall);
  b(0.219, 0.173, -0.013, 0.325, 0.274, 0.548, wall);
  b(-0.045, 0.405, -0.119, 0.224, 0.094, 0.576, wall);
  b(0.141, 0.312, -0.013, 0.166, 0.062, 0.544, wall);
  b(-0.156, 0.439, -0.119, 0.56, 0.083, 0.704, roof.tile, 0, 0.225);
  b(0.227, 0.35, 0.012, 0.424, 0.083, 0.686, roof.tile, 0, -0.193);
  b(-0.159, 0.199, -0.1165, 0.328, 0.177, 0.596, glass);
  b(0.235, 0.168, 0.265, 0.14, 0.242, 0.022, timber);
  b(0, 0.21, -0.09, 0.775, 0.102, 0.165, pane);
  b(0.235, 0.048, 0.375, 0.187, 0.024, 0.222, stone);
  b(-0.202, 0.112, 0.382, 0.41, 0.152, 0.107, "#62893e");
}

export function grocer(b: Box, style: number) {
  const { stripe, sign, roof, edge } = shops[style % shops.length];
  b(0, 0.018, 0, 0.982, 0.036, 0.982, "#dad1b9");
  b(0, 0.205, -0.106, 0.774, 0.338, 0.632, "#ffe2aa");
  b(0, 0.227, -0.113, 0.789, 0.136, 0.351, glass);
  b(0, 0.152, 0.217, 0.705, 0.232, 0.026, timber);
  b(-0.124, 0.181, 0.235, 0.417, 0.147, 0.013, pane);
  b(0.232, 0.153, 0.235, 0.178, 0.216, 0.013, glass);
  b(0, 0.376, -0.1, 0.856, 0.051, 0.708, edge);
  b(0, 0.403, -0.119, 0.803, 0.031, 0.613, roof);
  b(0, 0.426, 0.225, 0.806, 0.149, 0.063, sign);
  // ひさしの縞。
  const width = 0.837 / 5;
  for (let i = 0; i < 5; i++)
    b(
      (i - 2) * width,
      0.325,
      0.317,
      0.189,
      0.048,
      width,
      i % 2 ? "#ffefc4" : stripe,
      across,
      -0.31,
    );
}

/** 正面の前庭は、荷さばきのために空ける。 */
export function factory(b: Box, style: number) {
  const { steel, zinc, safety, wall, gable } = plants[style % plants.length];
  b(0, 0.018, 0, 0.982, 0.036, 0.982, "#bebeb5");
  b(0, 0.204, -0.128, 0.836, 0.336, 0.596, wall);
  b(0, 0.274, -0.151, 0.85, 0.079, 0.406, glass);
  // 二連ののこぎり屋根。
  for (const x of [-0.21, 0.21]) {
    b(x, 0.414, -0.128, 0.444, 0.083, 0.662, zinc, 0, 0.31);
    b(x + 0.09, 0.391, -0.128, 0.216, 0.096, 0.593, gable);
  }
  // 搬入口の枠、扉、庇。
  b(0.143, 0.18, 0.182, 0.423, 0.286, 0.04, steel);
  b(0.143, 0.164, 0.206, 0.357, 0.239, 0.017, "#a1b3b8");
  b(0.143, 0.333, 0.242, 0.486, 0.044, 0.174, safety);
  b(-0.259, 0.244, 0.175, 0.222, 0.102, 0.019, glass);
}

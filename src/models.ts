import { BUILDING_SIZES, isRoad, TileType as T } from "./constants";
import { factory, grocer, house, LOT_STYLES } from "./lots";

/** Box dimensions are local. Rotate around local Z first, then world Y. */
export type Box = (
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  color: string,
  rotationY?: number,
  rotationZ?: number,
) => void;

const white = "#fff8e8";
const concrete = "#dfdaca";
const slate = "#4c6376";
const glass = "#42798f";
const aqua = "#75b5c7";
const dark = "#33627b";
const red = "#ef5444";
const yellow = "#ffbf45";
const roofs = ["#ce6240", "#356c84", "#519484", "#ed8554", "#426587", "#b64c42"];
const walls = ["#fff2d9", "#ffe2a5", "#faf6eb", "#f7cead"];
const sign = [red, "#21ae96", yellow, "#5585c5"];

/** 敷地の座標だけで決まる番号。都市の乱数を進めず、開き直しても同じ外観と向きになる。 */
function lotSeed(x: number, z: number): number {
  const seed = Math.imul(x * 2, 73856093) ^ Math.imul(z * 2, 19349663);
  return (seed ^ (seed >>> 13)) >>> 0;
}

/** 正面が +Z、+X、-Z、-X を向く順。番号は、上から見て反時計回りに90度ずつ回した回数。 */
const SIDES = [
  [0, 1],
  [1, 0],
  [0, -1],
  [-1, 0],
] as const;

/**
 * 1マスの敷地の正面を、近い道路に向ける。隣、次に2マス先を見て、同じ近さなら幹線を選ぶ。
 * それも同じなら座標で決める。道路がなければ null。
 */
export function frontage(map: readonly (readonly number[])[], x: number, z: number): number | null {
  // 大きな街では月ごとに数万回呼ぶ。配列を作らず、道路のある向きをビットで持つ。
  for (let reach = 1; reach <= 2; reach++) {
    let roads = 0,
      trunks = 0;
    for (let turns = 0; turns < 4; turns++) {
      const [dx, dz] = SIDES[turns];
      const tile = map[z + dz * reach]?.[x + dx * reach];
      if (tile === undefined || !isRoad(tile)) continue;
      roads |= 1 << turns;
      if (tile === T.ROAD) trunks |= 1 << turns;
    }
    const sides = trunks || roads;
    if (!sides) continue;
    // 座標で決めた向きから順に見て、道路のある最初の向きを選ぶ。
    let turns = lotSeed(x, z) & 3;
    while (!(sides & (1 << turns))) turns = (turns + 1) & 3;
    return turns;
  }
  return null;
}

/**
 * 地図のマスを左上とする建物を、道路に合わせた向きで出力する。
 * 描画とクリックの判定で形がずれないよう、地図の建物は必ずここから作る。
 */
export function buildingAt(
  map: readonly (readonly number[])[],
  x: number,
  z: number,
  box: Box,
  tree: (x: number, z: number, scale: number) => void,
): void {
  const type = map[z][x];
  const { width, height } = BUILDING_SIZES[type] ?? { width: 1, height: 1 };
  const front = type > 0 ? frontage(map, x, z) : null;
  building(type, x + (width - 1) / 2, z + (height - 1) / 2, box, tree, front);
}

/**
 * Emit one lot into the renderer's shared instance batches. x/z denote its center.
 * front は frontage の結果。null なら、用途地区の建物の向きを座標で決める。
 */
export function building(
  type: number,
  x: number,
  z: number,
  box: Box,
  tree: (x: number, z: number, scale: number) => void,
  front: number | null = null,
): void {
  if (isRoad(type) || type === T.EMPTY) return;
  const { width, height } = BUILDING_SIZES[type] ?? { width: 1, height: 1 };
  // Stable architectural variants, independent of the simulation RNG.
  const seed = lotSeed(x, z);
  const variant = seed % 4;
  const accent = sign[variant];
  const wall = walls[(seed >>> 4) % walls.length];
  const turns = type > 0 ? (front ?? (seed >>> 3) & 1) : 0;
  const [sin, cos] = SIDES[turns];
  const b: Box = (u, y, v, w, h, d, color, yaw = 0, roll = 0) => {
    const [cx, cz] = [x + u * cos + v * sin, z - u * sin + v * cos];
    // 傾きのない箱は、回す代わりに幅と奥行きを入れ替える。描画データを速く作れる。
    if (yaw || roll) box(cx, y, cz, w, h, d, color, yaw + (turns * Math.PI) / 2, roll);
    else if (sin) box(cx, y, cz, d, h, w, color);
    else box(cx, y, cz, w, h, d, color);
  };
  // 隣り合う敷地が同じ外観に偏らないよう、番号を混ぜ直す。
  const style = (count: number) => (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) >>> 8) % count;
  if (type === T.RESIDENTIAL_L1) return house(b, style(LOT_STYLES.house));
  if (type === T.COMMERCIAL_L1) return grocer(b, style(LOT_STYLES.grocer));
  if (type === T.INDUSTRIAL_L1) return factory(b, style(LOT_STYLES.factory));
  const grass = type === T.PARK || type === T.RESIDENTIAL_L2;
  b(0, 0.018, 0, width - 0.018, 0.036, height - 0.018, grass ? "#97cb72" : concrete);

  if (type === T.RESIDENTIAL_L2) {
    const roof = roofs[(seed >>> 2) % roofs.length];
    const floors = 2;
    const h = 0.235 * floors + 0.055;
    const w = 0.54 + variant * 0.035;
    b(0, h / 2, -0.04, w, h, 0.64, wall);
    // Each pane passes through the house, covering opposite facades in one instance.
    for (let i = 0; i < floors; ++i) {
      const y = i * 0.235 + 0.17;
      b(-0.14, y, -0.04, 0.16, 0.105, 0.647, glass);
      b(0.14, y, -0.04, 0.11, 0.105, 0.647, glass);
      b(0, y + 0.01, -0.08, w + 0.008, 0.09, 0.26, dark);
    }
    b(0.14, 0.13, 0.289, 0.105, 0.19, 0.03, "#935e42");
    b(0.14, 0.234, 0.322, 0.18, 0.025, 0.11, roof);
    b(0, h + 0.017, -0.04, w + 0.065, 0.044, 0.74, white);
    for (const side of [-1, 1]) {
      b(side * w * 0.28, h + 0.104, -0.04, w * 0.66, 0.061, 0.77, roof, 0, -side * 0.43);
    }
    b(0, h + 0.175, -0.04, 0.058, 0.069, 0.79, roof);
    b(0, h + 0.073, -0.04, w * 0.35, 0.13, 0.635, wall);
    if (variant === 0) tree(x - 0.34 * cos + 0.36 * sin, z + 0.34 * sin + 0.36 * cos, 0.58);
    return;
  }

  if (type >= T.OFFICE_L1 && type <= T.OFFICE_L4) {
    const level = type - T.OFFICE_L1;
    const floors = [2, 4, 7, 11][level];
    const h = floors * 0.215 + variant * 0.025;
    const blue = ["#357bb9", "#437fc0", "#286fa8", "#268dc0"][variant];
    // 段差のあるガラス棟。窓の帯だけを夜間に点灯する。
    const wing = (u: number, w: number, top: number, color: string) => {
      b(u, top / 2, -0.04, w, top, 0.58, color);
      b(u, top, -0.04, w + 0.01, 0.038, 0.6, white);
      b(u, top / 2, -0.04, 0.035, top, 0.604, "#cce6ed");
    };
    wing(-0.14, 0.4, h, blue);
    wing(0.21, 0.3, h * 0.71, "#54b1d9");
    b(0, 0.125, -0.04, 0.77, 0.18, 0.67, dark);
    b(0, 0.217, -0.01, 0.81, 0.033, 0.77, white);
    for (let i = 1; i < floors; i += 2) {
      const y = i * 0.215 + 0.1;
      const wide = y + 0.04 < h * 0.71;
      b(wide ? 0.01 : -0.14, y, -0.04, wide ? 0.708 : 0.408, 0.065, 0.592, aqua);
    }
    b(-0.15, h + 0.064, -0.1, 0.23, 0.09, 0.25, slate);
    if (level === 3) b(-0.15, h + 0.256, -0.1, 0.024, 0.3, 0.024, white);
    return;
  }

  if (type === T.COMMERCIAL_L2) {
    const h = 0.63;
    b(0, h / 2, -0.07, 0.77, h, 0.63, white);
    b(0, 0.17, -0.07, 0.781, 0.19, 0.642, dark);
    b(0, 0.48, -0.07, 0.782, 0.14, 0.643, aqua);
    b(0, h + 0.02, -0.07, 0.812, 0.074, 0.695, accent);
    b(0, h + 0.06, -0.07, 0.72, 0.022, 0.605, concrete);
    b(-0.19, h + 0.105, -0.19, 0.18, 0.09, 0.21, slate);
    for (let i = -3; i <= 3; ++i) {
      b(i * 0.11, 0.277, 0.314, 0.11, 0.05, 0.17, i % 2 ? white : accent);
    }
    b(0.25, 0.143, 0.255, 0.12, 0.21, 0.032, aqua);
    return;
  }

  if (
    type === T.RESIDENTIAL_L3 ||
    type === T.RESIDENTIAL_L4 ||
    type === T.COMMERCIAL_L3 ||
    type === T.COMMERCIAL_L4
  ) {
    const office = type >= T.COMMERCIAL_L3;
    const floors = (type % 10 === 3 ? 4 : 8) + variant;
    const h = floors * 0.213;
    const w = 0.58 + 0.045 * variant;
    const skin = office ? [aqua, glass, "#9dd7dc", dark][variant] : wall;
    b(0, h / 2, 0, w, h, 0.62, skin);
    b(0, 0.115, 0, 0.82, 0.19, 0.77, dark);
    b(0, 0.214, 0, 0.85, 0.04, 0.8, office ? accent : white);
    for (let i = 1; i < floors; ++i) {
      if (office) b(0, i * 0.213, 0, w + 0.013, 0.027, 0.64, white);
      else b(0, i * 0.213 + 0.108, 0, w - 0.082, 0.11, 0.637, glass);
    }
    if (office) {
      for (const side of [-1, 1]) b(side * w * 0.49, h / 2, 0, 0.034, h, 0.647, white);
    } else {
      b(0, h / 2, 0, 0.07, h, 0.65, white);
      b(0, h / 2, -0.09, w + 0.012, h, 0.108, dark);
    }
    b(0, h, 0, w + 0.055, 0.063, 0.692, white);
    b(0, h + 0.035, 0, w - 0.021, 0.016, 0.596, slate);
    b(-0.086, h + 0.091, -0.07, 0.28, 0.113, 0.29, concrete);
    if (office && variant === 3) b(-0.124, h + 0.286, -0.1, 0.024, 0.32, 0.024, red);
    return;
  }

  const stack = (u: number, v: number, h: number) => {
    b(u, h / 2, v, 0.132, h, 0.132, white);
    b(u, h - 0.062, v, 0.138, 0.128, 0.138, red);
    b(u, h - 0.297, v, 0.139, 0.108, 0.139, red);
    b(u, h + 0.004, v, 0.082, 0.014, 0.082, slate);
  };
  if ((type >= T.INDUSTRIAL_L2 && type <= T.INDUSTRIAL_L4) || type === T.POWER_PLANT) {
    const power = type === T.POWER_PLANT;
    const level = power ? 3 : type - T.INDUSTRIAL_L1 + 1;
    const h = 0.21 + 0.077 * level;
    b(0, h / 2, 0.088, 0.8, h, 0.58, power ? slate : "#e5ab6b");
    b(0, h - 0.074, 0.088, 0.806, 0.072, 0.591, dark);
    b(0.174, 0.137, 0.392, 0.245, 0.203, 0.032, concrete);
    for (let i = -1; i <= 1; ++i) {
      b(i * 0.27, h + 0.054, 0.088, 0.276, 0.04, 0.62, power ? yellow : slate, 0, 0.32);
      b(i * 0.27, h + 0.017, 0.088, 0.223, 0.075, 0.56, aqua);
    }
    stack(-0.26, -0.292, 0.52 + level * 0.143);
    if (level >= 3) stack(-0.025, -0.292, 0.43 + level * 0.143);
    b(0.245, h * 0.405, -0.29, 0.232, h * 0.81, 0.203, power ? yellow : "#9eacaf");
    return;
  }

  switch (type) {
    case T.WATER_TREATMENT:
      for (const u of [-0.205, 0.205]) {
        b(u, 0.105, 0.134, 0.367, 0.166, 0.545, white);
        b(u, 0.19, 0.134, 0.309, 0.016, 0.491, "#36bdd6");
        b(u, 0.213, 0.134, 0.38, 0.033, 0.048, slate);
      }
      b(0, 0.202, -0.273, 0.772, 0.378, 0.259, white);
      b(0, 0.395, -0.273, 0.823, 0.057, 0.297, "#3796d0");
      b(0, 0.273, -0.273, 0.785, 0.079, 0.275, glass);
      break;
    case T.PARK:
      b(0, 0.042, 0, 0.32, 0.016, 1.976, "#f6dba9");
      b(0, 0.041, 0, 1.976, 0.014, 0.32, "#f6dba9");
      b(0, 0.089, 0, 0.7, 0.096, 0.7, white, Math.PI / 4);
      b(0, 0.14, 0, 0.597, 0.017, 0.597, "#58d6ed", Math.PI / 4);
      b(0, 0.226, 0, 0.105, 0.183, 0.105, white);
      b(0, 0.32, 0, 0.292, 0.045, 0.292, "#a6eeff", Math.PI / 4);
      for (const side of [-1, 1]) {
        tree(x + 0.66 * side, z + 0.62, 0.92);
        tree(x + 0.51 * side, z - 0.5, 1.26);
        tree(x + 0.81 * side, z - 0.796, 0.65);
        b(0.32 * side, 0.105, 0.67, 0.138, 0.112, 0.36, "#bc794d");
      }
      break;
    case T.STATION:
      for (const v of [-0.64, -0.16]) {
        b(0, 0.052, v, 1.98, 0.038, 0.34, slate);
        for (const side of [-1, 1]) b(0, 0.08, v + side * 0.102, 1.98, 0.026, 0.027, concrete);
      }
      b(0, 0.227, -0.64, 1.77, 0.262, 0.284, white);
      b(0, 0.268, -0.64, 1.78, 0.088, 0.296, dark);
      b(0, 0.182, -0.64, 1.784, 0.046, 0.299, "#2aba89");
      b(0, 0.266, 0.381, 1.55, 0.488, 0.562, aqua);
      b(0, 0.526, 0.381, 1.771, 0.086, 0.71, slate);
      b(0, 0.413, 0.716, 1.63, 0.073, 0.162, "#2aba89");
      b(0, 0.598, 0.419, 0.409, 0.134, 0.17, white);
      break;
    case T.SCHOOL:
    case T.HOSPITAL:
    case T.FIRE_STATION:
    case T.POLICE: {
      const hospital = type === T.HOSPITAL;
      const fire = type === T.FIRE_STATION;
      const school = type === T.SCHOOL;
      const trim = hospital || fire ? red : school ? yellow : "#326ec2";
      const floors = hospital ? 4 : school ? 3 : 2;
      const h = floors * 0.27;
      b(0, h / 2, -0.264, 1.56, h, 0.855, school ? "#f6d99e" : white);
      for (let i = 0; i < floors; i++) {
        b(0, 0.164 + i * 0.27, -0.264, 1.58, 0.107, 0.864, glass);
      }
      b(0, h, -0.264, 1.63, 0.083, 0.916, trim);
      b(0, h + 0.05, -0.264, 1.51, 0.044, 0.798, concrete);
      b(0, 0.172, 0.274, 0.448, 0.326, 0.26, dark);
      b(0, 0.34, 0.31, 0.632, 0.073, 0.381, trim);
      if (hospital) {
        b(0, h + 0.078, -0.264, 0.457, 0.023, 0.143, red);
        b(0, h + 0.079, -0.264, 0.143, 0.026, 0.457, red);
        b(0, 0.76, 0.193, 0.392, 0.481, 0.08, white);
        b(0, 0.76, 0.238, 0.304, 0.099, 0.021, red);
        b(0, 0.76, 0.24, 0.099, 0.304, 0.022, red);
      } else if (school) {
        b(0, 0.795, 0.182, 0.383, 0.426, 0.22, "#d58756");
        b(0, 0.837, 0.302, 0.256, 0.256, 0.035, white);
        b(0, 0.878, 0.323, 0.023, 0.104, 0.014, dark);
        b(0.036, 0.839, 0.324, 0.084, 0.023, 0.016, dark);
        b(0, 0.049, 0.678, 1.152, 0.022, 0.474, "#d4a572");
      } else {
        b(-0.58, 0.436, -0.232, 0.352, 0.86, 0.56, trim);
        b(-0.58, 0.807, -0.232, 0.36, 0.099, 0.569, dark);
        b(-0.58, 0.876, -0.232, 0.392, 0.058, 0.596, white);
        for (const u of [-0.39, 0.39]) {
          b(u, 0.129, 0.626, 0.256, 0.186, 0.479, fire ? red : dark);
          b(u, 0.232, 0.61, 0.246, 0.11, 0.292, glass);
          b(u, 0.296, 0.61, 0.236, 0.037, 0.221, white);
          b(u, 0.33, 0.635, 0.175, 0.036, 0.064, red);
        }
      }
      tree(x + 0.784, z + 0.62, 0.834);
      tree(x - 0.784, z + 0.62, 0.789);
      break;
    }
    case T.LANDMARK_STADIUM:
      b(0, 0.085, 0, 3.53, 0.129, 3.037, "#54bb70");
      b(0, 0.152, 0, 0.037, 0.014, 1.677, white);
      for (const side of [-1, 1]) {
        b(side * 1.13, 0.153, 0, 0.041, 0.017, 1.689, white);
        b(0, 0.153, side * 0.825, 2.302, 0.017, 0.04, white);
        b(side * 1.21, 0.244, 0, 0.145, 0.203, 0.434, white);
        for (let step = 0; step < 4; ++step) {
          const h = 0.25 + 0.14 * step;
          b(
            0,
            h / 2,
            side * (1 + 0.19 * step),
            2.72 + 0.24 * step,
            h,
            0.193,
            step % 2 ? glass : aqua,
          );
          b(
            side * (1.404 + 0.13 * step),
            h / 2,
            0,
            0.134,
            h,
            1.847 + 0.333 * step,
            step % 2 ? glass : aqua,
          );
        }
        b(0, 0.757, side * 1.53, 3.64, 0.145, 0.592, white);
        for (const end of [-1, 1]) {
          b(end * 1.616, 0.602, side * 1.4, 0.061, 1.2, 0.061, slate);
          b(end * 1.616, 1.247, side * 1.4, 0.3, 0.162, 0.126, white);
        }
      }
      break;
    case T.LANDMARK_AIRPORT:
      b(0, 0.046, -1.6, 5.88, 0.03, 1.176, slate);
      for (let i = -6; i <= 6; i++) b(i * 0.384, 0.064, -1.6, 0.229, 0.012, 0.05, white);
      for (const side of [-1, 1]) {
        for (let i = -2; i <= 2; i++)
          b(side * 2.72, 0.065, -1.6 + i * 0.17, 0.215, 0.011, 0.089, white);
        const u = side * 1.124;
        b(u, 0.236, 0.262, 0.242, 0.218, 1.68, white);
        b(u, 0.232, 0.118, 1.597, 0.083, 0.276, white);
        b(u, 0.279, 0.902, 0.655, 0.082, 0.162, white);
        b(u, 0.415, 0.929, 0.073, 0.345, 0.221, red);
        b(u, 0.287, -0.379, 0.25, 0.079, 0.136, dark);
      }
      b(0, 0.413, 1.917, 4.14, 0.788, 1.172, aqua);
      b(0, 0.828, 1.917, 4.394, 0.15, 1.453, white);
      b(0, 0.927, 1.917, 3.079, 0.113, 0.738, slate);
      b(2.394, 0.666, 0.71, 0.339, 1.329, 0.339, white);
      b(2.394, 1.413, 0.71, 0.559, 0.329, 0.559, dark);
      b(2.394, 1.608, 0.71, 0.651, 0.086, 0.651, white);
      b(2.394, 1.794, 0.71, 0.043, 0.334, 0.043, red);
      break;
  }
}

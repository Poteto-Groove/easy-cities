// 火災の回帰テスト。病気が起きない発電所と公園を、燃える建物として使う。
import { expect, test } from "vite-plus/test";
import { DISASTER_BALANCE, TileType as T } from "./constants";
import { GameEngine } from "./engine";
import { mulberry32, type RNG } from "./rng";

const { disasterDamageCost, fire } = DISASTER_BALANCE;
// 乱数を固定し、起きることを選ぶ。
const NOTHING = () => 0.99;
const EXTINGUISH = () => 0.5;
const SPREAD = () => 0.005;
const EVERYTHING = () => 0;

/** 何もない街。安全度は、足りないときの補正がかからない値にする。 */
function field(rng: RNG): GameEngine {
  const engine = new GameEngine(
    {
      difficulty: "normal",
      mapSize: "small",
      disastersEnabled: true,
      pollutionEnabled: false,
      slumEnabled: false,
      sandbox: true,
    },
    rng,
  );
  for (const row of engine.state.map) row.fill(T.EMPTY);
  engine.state.safetyLevel = 100;
  return engine;
}

const count = (grid: number[][], test: (value: number) => boolean) =>
  grid.flat().filter(test).length;
const burning = ({ state }: GameEngine) => count(state.fireMap, (level) => level > 0);

test("消火できない火は強まり、建物が焼失して被害費がかかる", () => {
  const engine = field(NOTHING);
  const { state } = engine;
  state.map[5][5] = T.POWER_PLANT;
  state.fireMap[5][5] = fire.igniteAmount;
  const levels: number[] = [];
  while (state.map[5][5] !== T.EMPTY && levels.length < 12) {
    engine.monthlyUpdate();
    levels.push(state.fireMap[5][5]);
  }
  expect(levels).toEqual([4, 6, 8, 0]);
  expect(state.lastReport.disaster).toBe(disasterDamageCost);
});

test("焼けた跡地に火と被害費が残らず、隣の火も移らない", () => {
  let rng = NOTHING;
  const engine = field(() => rng());
  const { state } = engine;
  state.map[5].fill(T.POWER_PLANT, 5, 7);
  state.fireMap[5][5] = 9;
  engine.monthlyUpdate();
  expect(state.map[5][5]).toBe(T.EMPTY);
  // 隣が燃えていて、必ず燃え移る月でも、空き地には火がつかない。
  rng = SPREAD;
  state.fireMap[5][6] = 1;
  engine.monthlyUpdate();
  expect(state.fireMap[5][6]).toBeGreaterThan(0);
  expect(state.fireMap[5][5]).toBe(0);
  expect(state.lastReport.disaster).toBe(0);
});

test("消防署がなく安全度が低い街では、3か月目に焼失する", () => {
  const engine = field(NOTHING);
  const { state } = engine;
  state.safetyLevel = 20;
  state.map[5][5] = T.POWER_PLANT;
  state.fireMap[5][5] = fire.igniteAmount;
  engine.monthlyUpdate();
  engine.monthlyUpdate();
  expect(state.map[5][5]).toBe(T.POWER_PLANT);
  engine.monthlyUpdate();
  expect(state.map[5][5]).toBe(T.EMPTY);
});

test.each([
  ["届く", 15, 0],
  ["届かない", 16, 7],
])("消防署が%s建物の火", (_, distance, level) => {
  const engine = field(EXTINGUISH);
  const { state } = engine;
  state.map[5][5] = T.POWER_PLANT;
  state.fireMap[5][5] = 5;
  for (const [i, j] of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ])
    state.map[5 + j][5 + distance + i] = T.FIRE_STATION;
  engine.monthlyUpdate();
  expect(state.fireMap[5][5]).toBe(level);
  expect(state.map[5][5]).toBe(T.POWER_PLANT);
});

test("消防署は毎月9割の火を消す", () => {
  const engine = field(mulberry32(1));
  const { state } = engine;
  state.map[5][5] = T.POWER_PLANT;
  for (const [x, y] of [
    [8, 5],
    [9, 5],
    [8, 6],
    [9, 6],
  ])
    state.map[y][x] = T.FIRE_STATION;
  let out = 0;
  for (let i = 0; i < 1000; i++) {
    state.fireMap[5][5] = 1;
    engine.monthlyUpdate();
    if (!state.fireMap[5][5]) out++;
  }
  expect(out).toBeGreaterThan(870);
  expect(out).toBeLessThan(930);
});

test("道路には火がつかず、燃え広がらない", () => {
  const engine = field(EVERYTHING);
  const { state } = engine;
  for (const row of state.map) row.fill(T.ROAD);
  state.map[5].fill(T.LOCAL_ROAD);
  state.map[5][5] = T.POWER_PLANT;
  state.fireMap[5][5] = 5;
  engine.monthlyUpdate();
  expect(burning(engine)).toBe(1);
  expect(state.fireMap[5][5]).toBeGreaterThan(0);
});

test("前から道路に残る火は、道路を焼かずに消える", () => {
  const engine = field(NOTHING);
  const { state } = engine;
  state.map[5][5] = T.ROAD;
  state.fireMap[5][5] = 9;
  engine.monthlyUpdate();
  expect([state.map[5][5], state.fireMap[5][5]]).toEqual([T.ROAD, 0]);
});

test("隣の建物に燃え移る", () => {
  const engine = field(SPREAD);
  const { state } = engine;
  state.map[5].fill(T.POWER_PLANT, 5, 7);
  state.fireMap[5][5] = fire.igniteAmount;
  engine.monthlyUpdate();
  expect(state.fireMap[5][6]).toBe(fire.spreadAmount);
});

test("着火と延焼が続いても、同時に燃える数は上限まで", () => {
  const engine = field(EVERYTHING);
  const { state } = engine;
  for (const row of state.map) row.fill(T.POWER_PLANT);
  let standing = count(state.map, (type) => type !== T.EMPTY);
  let lost = 0;
  for (let month = 0; month < 24; month++) {
    engine.monthlyUpdate();
    expect(burning(engine)).toBeLessThanOrEqual(fire.maxBurning);
    const left = count(state.map, (type) => type !== T.EMPTY);
    expect(standing - left).toBeLessThanOrEqual(fire.maxBurning);
    lost += standing - left;
    standing = left;
  }
  expect(lost).toBeGreaterThan(0);
});

test("上限を超える火が残るセーブでも、焼失は上限まで", () => {
  const engine = field(NOTHING);
  const { state } = engine;
  for (let y = 0; y < 10; y++) {
    state.map[y].fill(T.POWER_PLANT, 0, 10);
    state.fireMap[y].fill(9, 0, 10);
  }
  engine.monthlyUpdate();
  expect(count(state.map, (type) => type === T.POWER_PLANT)).toBe(100 - fire.maxBurning);
  expect(burning(engine)).toBe(0);
});

test("複数マスの施設は、何マス燃えても1棟分の被害費で焼失し、全マスの火が消える", () => {
  const engine = field(NOTHING);
  const { state } = engine;
  for (const y of [5, 6]) state.map[y].fill(T.PARK, 5, 7);
  state.fireMap[5].fill(9, 5, 7);
  state.fireMap[6][6] = 4;
  engine.monthlyUpdate();
  expect(count(state.map, (type) => type !== T.EMPTY)).toBe(0);
  expect(burning(engine)).toBe(0);
  expect(state.lastReport.disaster).toBe(disasterDamageCost);
});

test("燃えている施設を撤去して建て直すと、前の火では焼けない", () => {
  const engine = field(NOTHING);
  const { state } = engine;
  for (const y of [5, 6]) state.map[y].fill(T.PARK, 5, 7);
  state.fireMap[6].fill(9, 5, 7);
  state.buildMode = "demolish";
  engine.build(5, 5);
  expect(burning(engine)).toBe(0);
  state.buildMode = "infrastructure";
  state.selectedInfrastructure = "park";
  expect(engine.build(5, 5)).toBe(true);
  for (let month = 0; month < 6; month++) engine.monthlyUpdate();
  expect(count(state.map, (type) => type === T.PARK)).toBe(4);
});

import { describe, expect, test } from "vite-plus/test";
import { City } from "./city";
import { Traffic } from "./traffic";
import { river } from "./world";
import { TileType as T } from "./constants";

describe("Easy Cities 3D", () => {
  test("標準政策は減点なし、増税と予算削減の減点は月ごとに再計算する", () => {
    const city = new City(true, "small");
    expect(city.comfortPenalty).toBe(0);
    city.tax = 15;
    city.budget = 75;
    expect(city.comfortPenalty).toBe(10);
    city.tax = 20;
    city.budget = 50;
    expect(city.comfortPenalty).toBe(20);
    const s = city.engine.state;
    s.settings.disastersEnabled = false;
    for (let i = 0; i < 2; i++) {
      const opening = s.money;
      city.tick();
      const adjusted = s.comfort;
      s.money = opening;
      const base = city.engine.calculateComfort();
      expect(adjusted).toBe(Math.max(0, base - 20));
      s.money += s.lastReport.net;
      s.comfort = adjusted;
    }
  });
  test("安定財政は人口と直近6決算を判定し、収支ゼロで連続記録が切れる", () => {
    const city = new City(false, "small");
    city.history = Array.from({ length: 6 }, () => ({ money: 1, population: 3000, net: 1 }));
    city.engine.state.population = 2999;
    expect(city.goals[0].met).toBe(false);
    city.engine.state.population++;
    expect(city.goals[0].met).toBe(true);
    city.history[0].net = 0;
    expect(city.goals[0].met).toBe(false);
  });
  test("暮らしの基盤は両方の供給率が95%以上必要", () => {
    const city = new City(false, "small");
    const s = city.engine.state;
    s.population = 4000;
    s.powerSupplyRate = 95;
    s.waterSupplyRate = 94.99;
    expect(city.goals[1].met).toBe(false);
    s.waterSupplyRate = 95;
    expect(city.goals[1].met).toBe(true);
    s.powerSupplyRate = 94;
    expect(city.goals[1].met).toBe(false);
  });
  test("初期都市には河川上の敷地がなく駅間バスが運行する", () => {
    const { engine } = new City(true, "small");
    const { map, gridSize } = engine.state;
    expect(map.every((row, z) => row.every((t, x) => !t || !river(x, z, gridSize)))).toBe(true);
    const traffic = new Traffic();
    traffic.rebuild(engine);
    expect(traffic.busLines).toBeGreaterThan(0);
    traffic.update(0.2);
    expect(traffic.agents.some((a) => a.kind === "bus")).toBe(true);
    for (const row of map)
      for (let i = 0; i < row.length; i++) if (row[i] === T.ROAD) row[i] = T.EMPTY;
    traffic.rebuild(engine);
    expect(traffic.busLines).toBe(0);
    expect(traffic.agents).toHaveLength(0);
  });
  test("隣り合う公園の右下を指定してもその敷地だけ撤去する", () => {
    const { engine } = new City(false, "small");
    const s = engine.state;
    s.buildMode = "infrastructure";
    s.selectedInfrastructure = "park";
    expect(engine.build(2, 2)).toBe(true);
    expect(engine.build(4, 2)).toBe(true);
    s.buildMode = "demolish";
    engine.build(5, 3);
    for (const y of [2, 3]) expect(s.map[y].slice(2, 6)).toEqual([T.PARK, T.PARK, 0, 0]);
  });
  test("開発禁止区域には道路から自動開発が波及しない", () => {
    const { engine } = new City(false, "small");
    engine.state.map[10][10] = T.ROAD;
    engine.canDevelop = () => false;
    engine.setGrowthRate(1000);
    engine.grow();
    expect(engine.state.map.flat().filter(Boolean)).toEqual([T.ROAD]);
  });
  test("税率・予算変更後の決算と残高、時間停止が一致する", () => {
    const city = new City(true, "small");
    const s = city.engine.state;
    city.tax = 16;
    city.budget = 120;
    const before = s.money;
    city.tick();
    const r = s.lastReport;
    expect(s.money).toBe(before + r.revenue - r.maintenance - r.disaster);
    expect(city.history[1]?.money).toBe(s.money);
    s.paused = true;
    city.tick();
    expect(city.history).toHaveLength(2);
  });
});

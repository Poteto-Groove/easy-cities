import { describe, expect, test } from "vite-plus/test";
import { City } from "./city";
import { Traffic } from "./traffic";
import { river } from "./world";
import { TileType as T } from "./constants";

describe("Easy Cities 3D", () => {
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

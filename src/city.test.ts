import { describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { Traffic } from "./traffic";
import { river } from "./world";
import { TAX_REVENUE, TileType as T } from "./constants";

describe("Easy Cities 3D", () => {
  test("業務区は無料で指定でき、4段階で求人と税収が増える", () => {
    const { engine } = new City(false, "small");
    const s = engine.state;
    const opening = s.money;
    s.buildMode = "office";
    expect(engine.build(3, 3)).toBe(true);
    expect(s.money).toBe(opening);
    engine.canDevelop = () => false;
    engine.setGrowthRate(10000);
    for (const [i, jobs] of [20, 80, 250, 600].entries()) {
      engine.calculatePopulation();
      expect(s.map[3][3]).toBe(T.OFFICE_L1 + i);
      expect(engine.employment.office).toBe(jobs);
      expect(engine.employment.jobs).toBe(jobs);
      expect(s.population).toBe(0);
      expect(TAX_REVENUE[T.OFFICE_L1 + i]).toBe(TAX_REVENUE[T.COMMERCIAL_L1 + i]);
      engine.grow();
    }
    expect(s.map[3][3]).toBe(T.OFFICE_L4);
    s.buildMode = "demolish";
    expect(engine.build(3, 3)).toBe(true);
    engine.calculatePopulation();
    expect(engine.employment.jobs).toBe(0);
  });

  test("旧都市を読まずに開始し、新版の業務区だけを別枠で保存・復元する", () => {
    const slots = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => slots.get(key) ?? null,
      setItem: (key: string, data: string) => slots.set(key, data),
    });
    try {
      const old = new City(true, "small");
      expect(old.save()).toBe(true);
      const saved = slots.get("easy-cities-3d-v2");
      if (!saved) throw new Error("保存データがありません");
      slots.clear();
      slots.set("easy-cities-3d-v1", saved);
      expect(City.load()).toBeNull();
      const city = new City(false, "small");
      city.engine.state.buildMode = "office";
      city.engine.build(2, 2);
      expect(city.save()).toBe(true);
      const loaded = City.load();
      expect(loaded?.engine.state.buildMode).toBe("office");
      expect(loaded?.engine.state.map[2][2]).toBe(T.OFFICE_L1);
      expect(loaded?.engine.employment.jobs).toBe(20);
      expect(loaded?.engine.state.population).toBe(0);
      expect(slots.get("easy-cities-3d-v1")).toBe(saved);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("求人不足の間は住宅の新築と高層化が止まり、求人を足すと再開する", () => {
    const { engine } = new City(false, "small");
    const s = engine.state;
    // 住民100人＝働き手50人。周囲の空き地は、判定が通れば必ず新築される成長率にする。
    s.map[10].fill(T.RESIDENTIAL_L2, 10, 12);
    engine.setGrowthRate(10000);
    const houses = () => s.map.flat().filter((t) => t === T.RESIDENTIAL_L1).length;

    // 求人35（需要35）: 新築も高層化も止まる。
    s.map[40].fill(T.COMMERCIAL_L1, 40, 47);
    engine.calculatePopulation();
    expect(engine.employment).toMatchObject({ workers: 50, jobs: 35 });
    expect(s.residentialDemand).toBe(35);
    s.map[40].fill(T.EMPTY, 40, 47);
    engine.grow();
    expect(houses()).toBe(0);
    expect(s.map[10][10]).toBe(T.RESIDENTIAL_L2);

    // 手動の住宅指定は止めない。
    s.buildMode = "residential";
    expect(engine.build(30, 30)).toBe(true);
    s.map[30][30] = T.EMPTY;

    // 求人40（需要40＝境目）: 新築も高層化も再開する。
    s.map[40].fill(T.COMMERCIAL_L1, 40, 48);
    engine.calculatePopulation();
    expect(s.residentialDemand).toBe(40);
    engine.grow();
    expect(s.map[9][10]).toBeGreaterThanOrEqual(T.RESIDENTIAL_L1);
    expect(s.map[10][10]).toBe(T.RESIDENTIAL_L3);
  });

  test("初期都市の住民・働き手・求人を区別し、駅と病院は利用可能", () => {
    const city = new City();
    expect(city.engine.state.population).toBe(1500);
    expect(city.engine.employment).toMatchObject({
      workers: 750, jobs: 610, commercial: 460, industrial: 150,
    });
    expect(city.unlocked(T.STATION)).toBe(true);
    expect(city.unlocked(T.HOSPITAL)).toBe(true);
  });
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

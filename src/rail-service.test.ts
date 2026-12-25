import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { planCommute } from "./commute";
import { RAIL_MODEL, TileType as T } from "./constants";
import {
  applyDraft,
  cutStation,
  cutTrack,
  draftOf,
  emptyRail,
  extendDraft,
  lineUpkeep,
  quoteDraft,
  railSites,
  railUpkeep,
  readRail,
  removeLine,
  setService,
  writeRail,
  type Rail,
  type RailPoint,
} from "./rail";
import { lineAdvice, lineDenied, trialText, worsened } from "./rail-usage";
import { mulberry32 } from "./rng";

const { RESIDENTIAL_L4: home, OFFICE_L4: office } = T;
const p = (x: number, z: number): RailPoint => ({ x, z });
const [A, B, C] = [p(10, 5), p(10, 25), p(10, 45)];

/** 駅の西に住宅、東に職場を置く。道路は駅ごとに分かれ、つながらない。 */
function put(map: number[][], at: RailPoint, homes: number, offices: number) {
  for (const row of [at.z, at.z + 1]) map[row].fill(T.STATION, at.x, at.x + 2);
  for (let i = 0; i < homes; i++) map[at.z + i].splice(at.x - 2, 2, home, T.ROAD);
  for (let i = 0; i < offices; i++) map[at.z + i].splice(at.x + 2, 2, T.ROAD, office);
}
const blank = () => Array.from({ length: 64 }, () => Array<number>(64).fill(T.EMPTY));
function lay(map: number[][], rail: Rail, stops: RailPoint[]): Rail {
  let draft = {
    id: null as number | null,
    name: `${rail.nextLine}号線`,
    color: RAIL_MODEL.colors[0],
    stops: [] as RailPoint[],
    tracks: [] as ReturnType<typeof draftOf>["tracks"],
  };
  for (const stop of stops) {
    const next = extendDraft(rail, railSites(map), draft, stop);
    if ("fault" in next) throw new Error(next.fault);
    draft = next.draft;
  }
  return applyDraft(rail, draft);
}
/** 作業票の比較都市。40マスの直結。 */
function pair(homes: number, offices: number) {
  const map = blank();
  put(map, A, homes, 0);
  put(map, C, 0, offices);
  return { map, rail: lay(map, emptyRail(), [A, C]) };
}
/** B で乗り換える2路線。 */
function transfer(homes = 4) {
  const map = blank();
  put(map, A, homes, 0);
  put(map, B, 0, 0);
  put(map, C, 0, 2);
  return { map, rail: lay(map, lay(map, emptyRail(), [A, B]), [B, C]) };
}
function cityOf({ map, rail }: { map: number[][]; rail: Rail }) {
  const city = new City(false, "small");
  city.engine.state.settings.disastersEnabled = false;
  city.engine.state.map = map;
  city.engine.rail = rail;
  city.autoStreets = false;
  return city;
}
function stubStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
  });
  return data;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("定員", () => {
  test.each([
    [3, 2, [750, 0], [750, 0], [750, 0]],
    [4, 2, [800, 200], [1000, 0], [1000, 0]],
    [6, 3, [800, 700], [1200, 300], [1500, 0]],
    [7, 3, [800, 950], [1200, 550], [1600, 150]],
    [4, 1, [750, 0], [750, 0], [750, 0]],
  ])("住宅%i棟・業務%i棟の通勤者と乗り残し", (homes, offices, ...expected) => {
    const { map, rail } = pair(homes, offices);
    const results = RAIL_MODEL.services.map(({ seats }, service) => {
      const result = planCommute({ map, rail: setService(rail, 1, service) });
      const ways = result.railSections.get(1);
      expect(ways?.map((way) => way.seats)).toEqual([seats, seats]);
      // 逆方向の席は使わない。
      expect(ways?.[1].riders).toBe(0);
      return [result.commuters, lineDenied(rail.lines[0], result)];
    });
    expect(results).toEqual(expected);
  });

  test("往復の需要は、増発しても向きごとの枠で運ぶ", () => {
    const map = blank();
    put(map, A, 7, 4);
    put(map, C, 7, 4);
    // 住宅と職場の道路は離れているので、どちらの街も反対側へ通う。
    const rail = setService(lay(map, emptyRail(), [A, C]), 1, 1);
    const ways = planCommute({ map, rail }).railSections.get(1);
    expect(ways?.map(({ seats, riders }) => [seats, riders])).toEqual([
      [1200, 1200],
      [1200, 1200],
    ]);
  });

  test("乗換が必要なら、片方だけの増発では通勤者が増えず、次の線の乗り残しになる", () => {
    const { map, rail } = transfer();
    const one = setService(rail, 1, 1);
    const [before, half, both] = [rail, one, setService(one, 2, 1)].map((r) =>
      planCommute({ map, rail: r }),
    );
    expect([before, half, both].map((r) => r.commuters)).toEqual([800, 800, 1000]);
    const denied = [before, half, both].map((r) => rail.lines.map((line) => lineDenied(line, r)));
    expect(denied).toEqual([
      [200, 0],
      [0, 200],
      [0, 0],
    ]);
    // B線は増発前から満員なので、乗り残しの増加で見つける。
    expect(worsened(rail, before, half)).toMatchObject([
      { line: { id: 2 }, from: 1, to: 2, more: 200, section: { riders: 800, denied: 200 } },
    ]);
    expect(worsened(rail, before, before)).toEqual([]);
    expect(trialText(rail.lines[0], rail, before, half, 100)).toBe(
      "月¥100の追加で、通勤できる人数は変わりません。この路線の乗り残しは解消します。",
    );
  });
});

describe("案内", () => {
  const show = (homes: number, offices: number, from: number, to: number) => {
    const { map, rail } = pair(homes, offices);
    const [a, b] = [from, to].map((s) => planCommute({ map, rail: setService(rail, 1, s) }));
    const [line] = setService(rail, 1, from).lines;
    const cost = lineUpkeep(rail, line, to) - lineUpkeep(rail, line, from);
    return { text: trialText(line, rail, a, b, cost), advice: lineAdvice(line, rail, a) };
  };

  test("効果と費用を、増発・減便・効果なしで書き分ける", () => {
    expect(show(4, 2, 0, 1)).toEqual({
      text: "月¥200の追加で、今の街ならあと200人が通勤できます。この路線の乗り残しは解消します。混雑は続きます。",
      advice: "乗れない人 200人・増発を検討",
    });
    expect(show(4, 1, 0, 1)).toEqual({
      text: "月¥200の追加で、通勤できる人数は変わりません。余裕を増やす効果のみです。",
      advice: "混雑（乗り残しなし）",
    });
    expect(show(4, 2, 1, 0).text).toBe(
      "月¥200の節約で、今の街なら通勤できる人が200人減ります。この路線では200人が乗れません。",
    );
  });

  test("減便で初めて混むときは、混雑が続くとは書かない", () => {
    expect(show(3, 2, 1, 0).text).toBe(
      "月¥200の節約で、通勤できる人数は変わりません。混雑が発生します。",
    );
    // 1,000人は、最大なら62%で余裕、増発なら83%で混雑。
    expect(show(4, 2, 2, 1).text).toBe(
      "月¥200の節約で、通勤できる人数は変わりません。混雑が発生します。",
    );
    // 750人は、標準なら93%で混雑、増発なら62%で余裕。混まなくなれば何も添えない。
    expect(show(3, 2, 0, 1).text).toBe(
      "月¥200の追加で、通勤できる人数は変わりません。余裕を増やす効果のみです。",
    );
  });

  test("乗り残しがなければ増発を勧めず、最大運行では別の対策を示す", () => {
    expect(show(3, 2, 0, 1).advice).toBe("混雑（乗り残しなし）");
    expect(show(3, 2, 1, 0).advice).toBe("");
    expect(show(7, 3, 2, 1).advice).toBe("乗れない人 150人・最大運行中。別の路線や道路を検討");
  });
});

describe("試算と確定", () => {
  test("試算は都市を変えず、確定は資金を動かさずに対象の路線だけを変える", () => {
    const city = cityOf(transfer());
    const { engine } = city;
    const snapshot = () =>
      structuredClone([engine.state, engine.rail, city.history, city.achievements]);
    const before = snapshot();
    const random = vi.spyOn(Math, "random");
    const trial = city.tryService(engine.rail.lines[0], 1);
    expect(snapshot()).toEqual(before);
    expect(random).not.toHaveBeenCalled();
    const { money } = engine.state;
    expect(city.setService(trial)).toBeNull();
    expect(engine.state.money).toBe(money);
    expect(engine.rail.lines.map((l) => l.service)).toEqual([1, 0]);
    expect(city.commute()).toEqual(trial.commute);
  });

  test("試算のあとに前提が変われば、確定しない", () => {
    const changes: ((city: City) => void)[] = [
      (city) => (city.budget = 120),
      (city) => city.engine.state.month++,
      (city) => (city.engine.state.map[60][60] = T.ROAD),
      (city) => (city.engine.rail = setService(city.engine.rail, 1, 2)),
      (city) => (city.engine.rail = cutTrack(city.engine.rail, 1, 0)),
    ];
    for (const change of changes) {
      const city = cityOf(transfer());
      const trial = city.tryService(city.engine.rail.lines[0], 1);
      change(city);
      const { rail } = city.engine;
      expect(city.setService(trial)).toBe("changed");
      expect(city.engine.rail).toBe(rail);
    }
    const city = cityOf(transfer());
    const trial = city.tryService(city.engine.rail.lines[0], 1);
    expect(cityOf(transfer()).setService(trial)).toBe("changed");
    city.engine.state.gameOver = true;
    expect(city.setService(trial)).toBe("locked");
  });

  test.each([
    [50, 400],
    [100, 800],
    [150, 1200],
  ])("予算%i%%の増発は月%i円で、同じ月に変え直しても最後の設定だけを払う", (budget, cost) => {
    const run = (levels: number[] | null) => {
      vi.spyOn(Math, "random").mockImplementation(mulberry32(5));
      const { map, rail } = pair(4, 2);
      const city = cityOf({ map, rail: levels ? rail : emptyRail() });
      city.budget = budget;
      for (const level of levels ?? [])
        expect(city.setService(city.tryService(city.engine.rail.lines[0], level))).toBeNull();
      city.tick();
      return city.engine.state.lastReport.maintenance;
    };
    // 鉄道の有無で変わる道路や成長の分を除くため、標準との差で確かめる。
    const { rail } = pair(4, 2);
    const paid = (level: number) => (railUpkeep(setService(rail, 1, level)) * budget) / 100;
    expect(paid(1)).toBe(cost);
    expect(run([2, 0, 1]) - run([])).toBe(paid(1) - paid(0));
    expect(run([1])).toBe(run([2, 0, 1]));
  });
});

describe("編集と保存", () => {
  const three = () => {
    const { map } = transfer();
    return { map, rail: setService(lay(map, emptyRail(), [A, B, C]), 1, 1) };
  };

  test("改名と延伸で設定を保ち、見積もりに追加費を含める", () => {
    const { map } = transfer();
    const rail = setService(lay(map, emptyRail(), [A, B]), 1, 1);
    const next = extendDraft(rail, railSites(map), draftOf(rail, rail.lines[0]), C);
    if ("fault" in next) throw new Error(next.fault);
    expect(quoteDraft(rail, next.draft)).toMatchObject({ cost: 12000, upkeepChange: 400 });
    const longer = applyDraft(rail, { ...next.draft, name: "本線" });
    expect(longer.lines).toMatchObject([{ name: "本線", service: 1 }]);
    expect(railUpkeep(longer) - railUpkeep(rail)).toBe(400);
  });

  test("分割は設定を継ぎ、消えた区間の費用を残さず、引き直した路線は標準になる", () => {
    const { map, rail } = three();
    expect(railUpkeep(rail)).toBe(800);
    const cut = cutTrack(rail, 1, 0);
    expect(cut.lines.map((l) => l.service)).toEqual([1]);
    expect(railUpkeep(cut)).toBe(400);
    expect(railUpkeep(cutStation(rail, B))).toBe(0);
    const gone = removeLine(rail, 1);
    expect(railUpkeep(gone)).toBe(0);
    expect(lay(map, gone, [A, B, C]).lines.map((l) => l.service)).toEqual([0]);

    const four = blank();
    const stops = [p(10, 5), p(10, 15), p(10, 25), p(10, 35)];
    stops.forEach((at) => put(four, at, 0, 0));
    const long = setService(lay(four, emptyRail(), stops), 1, 2);
    const split = cutTrack(long, 1, 1);
    expect(split.lines.map((l) => l.service)).toEqual([2, 2]);
    expect(railUpkeep(split)).toBe(20 * 25);
  });

  test("保存して開き直しても、設定と人数が変わらない", () => {
    const data = stubStorage();
    const city = cityOf(three());
    expect(city.save()).toBe(true);
    const loaded = City.load();
    expect(loaded?.engine.rail).toEqual(city.engine.rail);
    expect(loaded?.commute()).toEqual(city.commute());
    const saved = JSON.parse(data.get("easy-cities-3d-v2") ?? "null").rail;
    expect(Object.keys(saved.lines[0]).sort()).toEqual(
      ["color", "id", "name", "service", "stops", "tracks"].sort(),
    );
  });

  test("版1は標準で開き、版2の読めない設定だけを標準に戻す", () => {
    const { map, rail } = three();
    const raw = JSON.parse(JSON.stringify(writeRail(rail)));
    const { service: _, ...plain } = raw.lines[0];
    const old = readRail({ ...raw, version: 1, lines: [plain] }, map);
    expect(old.rail).toEqual(setService(rail, 1, 0));
    expect(old.dropped).toEqual({ tracks: 0, lines: 0, services: 0 });
    for (const service of [undefined, null, "1", -1, 3, 0.5, 1e9]) {
      const { rail: fixed, dropped } = readRail({ ...raw, lines: [{ ...plain, service }] }, map);
      expect(fixed).toEqual(setService(rail, 1, 0));
      expect(dropped).toEqual({ tracks: 0, lines: 0, services: 1 });
    }
  });
});

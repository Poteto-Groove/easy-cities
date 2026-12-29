import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { RAIL_MODEL, TileType as T } from "./constants";
import {
  applyDraft,
  cutStation,
  cutTrack,
  draftFaults,
  draftOf,
  emptyRail,
  extendDraft,
  planTrack,
  quoteDraft,
  railPoints,
  railSites,
  railUpkeep,
  readRail,
  removeLine,
  rerouteDraft,
  stationAt,
  trackFault,
  trackLength,
  underRail,
  viaIndex,
  writeRail,
  type Rail,
  type RailDraft,
  type RailFault,
  type RailPoint,
} from "./rail";
import { mulberry32 } from "./rng";

const p = (x: number, z: number): RailPoint => ({ x, z });
const blank = (n = 64) => Array.from({ length: n }, () => Array<number>(n).fill(T.EMPTY));
function put(map: number[][], type: number, size: number, ...at: RailPoint[]) {
  for (const { x, z } of at) for (let j = z; j < z + size; j++) map[j].fill(type, x, x + size);
  return map;
}
const newDraft = (name = "1号線"): RailDraft => ({
  id: null,
  name,
  color: RAIL_MODEL.colors[0],
  stops: [],
  tracks: [],
});
type Failed = { fault: RailFault };
function done<R extends object>(result: R): Exclude<R, Failed> {
  const succeeded = (r: R): r is Exclude<R, Failed> => !("fault" in r);
  if (!succeeded(result)) throw new Error(JSON.stringify(result));
  return result;
}
/** 駅を順に結んだ下書き。 */
function through(map: number[][], stops: RailPoint[], rail = emptyRail(), name?: string) {
  return stops.reduce(
    (draft, s) => done(extendDraft(rail, railSites(map), draft, s)).draft,
    newDraft(name),
  );
}
const five = [p(2, 2), p(10, 2), p(18, 2), p(26, 2), p(34, 2)];
const fiveMap = () => put(blank(), T.STATION, 2, ...five);
const fiveRail = () => applyDraft(emptyRail(), through(fiveMap(), five));

function stubStorage(initial?: unknown) {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set("easy-cities-3d-v2", JSON.stringify(initial));
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
  });
  return () => JSON.parse(data.get("easy-cities-3d-v2") ?? "null");
}
function cityWith(map: number[][], size: "small" | "medium" | "large" = "small") {
  const city = new City(false, size);
  city.engine.state.map = map;
  city.engine.state.settings.disastersEnabled = false;
  return city;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("線形", () => {
  test("駅内の4マスは同じ駅を指し、隣り合う駅は区別する", () => {
    const sites = railSites(put(blank(), T.STATION, 2, p(4, 4), p(6, 4), p(4, 6)));
    expect(sites.stations).toEqual([p(4, 4), p(6, 4), p(4, 6)]);
    for (const [x, z] of [
      [4, 4],
      [5, 4],
      [4, 5],
      [5, 5],
    ])
      expect(stationAt(sites, x, z)).toEqual(p(4, 4));
    expect(stationAt(sites, 6, 5)).toEqual(p(6, 4));
    expect(stationAt(sites, 8, 4)).toBeNull();
    expect(stationAt(sites, -1, 4)).toBeNull();
    expect(done(planTrack(sites, [p(4, 4), p(6, 4)], new Set())).path).toEqual([p(4, 4), p(6, 4)]);
  });

  test("初期都市の2駅は最短8マスで、建設4,800円・月120円", () => {
    const city = new City(true, "medium");
    const { map } = city.engine.state;
    const draft = through(map, railSites(map).stations);
    expect(draft.tracks).toHaveLength(1);
    expect(quoteDraft(emptyRail(), draft)).toMatchObject({
      length: 8,
      cost: 4800,
      upkeepChange: 120,
    });
  });

  test("経由点を指定順に通り、同じ条件なら同じ線形になる", () => {
    const [a, b, c] = [p(2, 2), p(30, 2), p(30, 20)];
    const [P, Q] = [p(8, 12), p(20, 9)];
    const map = put(blank(), T.STATION, 2, a, b, c);
    const sites = railSites(map);
    const build = () => {
      const first = done(extendDraft(emptyRail(), sites, newDraft(), a)).draft;
      const ab = done(extendDraft(emptyRail(), sites, first, b, [P, Q])).draft;
      return done(extendDraft(emptyRail(), sites, ab, c)).draft;
    };
    const draft = build();
    expect(draft.stops).toEqual([a, b, c]);
    expect(draft.tracks).toHaveLength(2);
    const points = railPoints(draft.tracks[0].path) ?? [];
    const at = (q: RailPoint) => points.findIndex((v) => v.x === q.x && v.z === q.z);
    expect(at(P)).toBeGreaterThan(0);
    expect(at(Q)).toBeGreaterThan(at(P));
    expect(build()).toEqual(draft);

    const moved = done(rerouteDraft(emptyRail(), sites, draft, 0, [p(8, 14), Q])).draft;
    expect(moved.tracks[0].path).not.toEqual(draft.tracks[0].path);
    expect(moved.tracks[1]).toBe(draft.tracks[1]);
    expect(viaIndex(draft.tracks[0], p(14, 11))).toBe(1);
  });

  test("始点側へ延ばしても、線路は停車順の向きになる", () => {
    const sites = railSites(fiveMap());
    const draft = through(fiveMap(), [five[1], five[2]]);
    const via = [p(9, 8), p(4, 8)]; // 始点から離れる順に置いた経由点
    const next = done(extendDraft(emptyRail(), sites, draft, five[0], via, true)).draft;
    expect(next.stops).toEqual(five.slice(0, 3));
    expect(next.tracks[0]).toMatchObject({ from: five[0], to: five[1], via: [p(4, 8), p(9, 8)] });
    expect(draftFaults(emptyRail(), sites, next)).toEqual([]);
  });

  test("未指定の駅と空港の敷地を避け、境目は通れる", () => {
    const map = put(blank(), T.STATION, 2, p(2, 10), p(12, 10), p(40, 10));
    put(map, T.LANDMARK_AIRPORT, 6, p(20, 8));
    const sites = railSites(map);
    const { path } = done(planTrack(sites, [p(2, 10), p(40, 10)], new Set()));
    const points = railPoints(path) ?? [];
    expect(points).not.toContainEqual(p(12, 10));
    // 空港の内側の格子点は x=20..24, z=8..12。
    expect(points.some(({ x, z }) => x >= 20 && x <= 24 && z >= 8 && z <= 12)).toBe(false);
    expect(trackLength({ path })).toBeLessThanOrEqual(38 + 8);
    // 敷地の境目（z=7）は通れる。
    expect(planTrack(sites, [p(2, 10), p(22, 7), p(40, 10)], new Set())).toHaveProperty("path");
    expect(planTrack(sites, [p(2, 10), p(22, 10), p(40, 10)], new Set())).toEqual({
      fault: "route",
    });
  });

  test("空港の縁に置いた経由点からも、敷地の内側へは入らない", () => {
    const map = put(blank(), T.STATION, 2, p(2, 2), p(40, 10));
    const sites = railSites(put(map, T.LANDMARK_AIRPORT, 6, p(20, 8)));
    const track = { from: p(2, 2), to: p(40, 10), via: [p(19, 10)] };
    const plan = done(planTrack(sites, [track.from, ...track.via, track.to], new Set()));
    expect(trackFault(sites, { ...track, path: plan.path }, new Set())).toBeNull();
    expect(trackLength(plan)).toBe(17 + 8 + 21 + 6);
  });

  test("迂回路は最短で、曲がりが最も少ない（全探索と一致）", () => {
    const rng = mulberry32(7);
    const steps = [p(1, 0), p(0, 1), p(-1, 0), p(0, -1)];
    for (let round = 0; round < 60; round++) {
      const n = 10;
      const map = put(blank(n), T.STATION, 2, p(0, 4), p(7, 4));
      const taken = new Set<number>();
      for (let i = 0; i < 26; i++) taken.add(Math.floor(rng() * n * n));
      const plan = planTrack(railSites(map), [p(0, 4), p(7, 4)], taken);
      // 距離と曲がりの組を、値が変わらなくなるまで緩和する。
      const best = new Map<string, number>([["0,4,4", 0]]);
      for (let changed = true; changed; ) {
        changed = false;
        for (const [key, cost] of best) {
          const [x, z, h] = key.split(",").map(Number);
          if (x === 7 && z === 4) continue;
          steps.forEach((s, d) => {
            const [u, v] = [x + s.x, z + s.z];
            if (u < 0 || v < 0 || u > n - 2 || v > n - 2 || (u === 0 && v === 4)) return;
            if (taken.has(v * n + u) && !(u === 7 && v === 4)) return;
            const total = cost + 1000 + (h !== 4 && h !== d ? 1 : 0);
            const to = `${u},${v},${d}`;
            if (total < (best.get(to) ?? Infinity)) {
              best.set(to, total);
              changed = true;
            }
          });
        }
      }
      const answer = Math.min(...[0, 1, 2, 3].map((d) => best.get(`7,4,${d}`) ?? Infinity));
      if ("fault" in plan) expect(answer).toBe(Infinity);
      else expect(trackLength(plan) * 1000 + plan.path.length - 2).toBe(answer);
    }
  });

  test("交差、線路の共有、環状、置けない経由点を拒否し、共通駅の接続は許す", () => {
    const [w, e, top, low] = [p(2, 20), p(40, 20), p(20, 2), p(20, 40)];
    const map = put(blank(), T.STATION, 2, w, e, top, low);
    const sites = railSites(map);
    const rail = applyDraft(emptyRail(), through(map, [w, e]));
    // 盤面を横切る既設線がなければ直進できる。ある場合は端を回り込む。
    const around = through(map, [top, low], rail, "2号線");
    expect(trackLength(around.tracks[0])).toBeGreaterThan(38);
    const used = new Set((railPoints(rail.tracks[0].path) ?? []).map((q) => `${q.x},${q.z}`));
    expect((railPoints(around.tracks[0].path) ?? []).some((q) => used.has(`${q.x},${q.z}`))).toBe(
      false,
    );
    const start = done(extendDraft(rail, sites, newDraft("3号線"), top)).draft;
    expect(extendDraft(rail, sites, start, low, [p(20, 20)])).toEqual({ fault: "point" });
    expect(extendDraft(rail, sites, start, low, [p(63, 20)])).toEqual({ fault: "point" });
    const joined = through(map, [top, e], rail, "4号線");
    expect(applyDraft(rail, joined).lines).toHaveLength(2);
    const closed = through(map, [w, top, e]);
    expect(extendDraft(emptyRail(), sites, closed, w)).toEqual({ fault: "stop" });
    // 盤の端から端までふさがれると、建設できない。
    const wall = new Set(Array.from({ length: 63 }, (_, x) => 30 * 64 + x));
    expect(planTrack(sites, [top, low], wall)).toEqual({ fault: "route" });
  });

  test("高架下の駅と空港だけを拒否し、接するだけの隣地は許す", () => {
    const rail = applyDraft(emptyRail(), through(fiveMap(), five.slice(0, 2)));
    // 線路は z=2 の格子線（マス z=2 と 3 の境目）を x=2..10 で通る。
    expect(underRail(rail, T.STATION, 5, 2)).toBe(true);
    expect(underRail(rail, T.STATION, 5, 3)).toBe(false);
    expect(underRail(rail, T.STATION, 5, 1)).toBe(false);
    expect(underRail(rail, T.LANDMARK_AIRPORT, 4, 0)).toBe(true);
    expect(underRail(rail, T.LANDMARK_AIRPORT, 4, 3)).toBe(false);
    expect(underRail(rail, T.SCHOOL, 5, 2)).toBe(false);
  });
});

describe("撤去と分割", () => {
  test("中間駅を失うと2路線に分かれ、線路の番号と線形を保つ", () => {
    const rail = fiveRail();
    const cut = cutStation(rail, five[2]);
    expect(cut.lines.map((l) => [l.id, l.name, l.stops])).toEqual([
      [1, "1号線", five.slice(0, 2)],
      [2, "1号線（2）", five.slice(3)],
    ]);
    expect(cut.lines[1].color).toBe(rail.lines[0].color);
    expect(cut.tracks).toEqual([rail.tracks[0], rail.tracks[3]]);
    expect(cut.nextLine).toBe(3);
    expect(cut.nextTrack).toBe(rail.nextTrack);
  });

  test("端の駅、先頭区間、唯一の区間を失った場合", () => {
    const rail = fiveRail();
    expect(cutStation(rail, five[0]).lines).toMatchObject([{ id: 1, stops: five.slice(1) }]);
    expect(cutTrack(rail, 1, 0).lines).toMatchObject([{ id: 1, stops: five.slice(1) }]);
    const middle = cutTrack(rail, 1, 1).lines;
    expect(middle.map((l) => l.stops)).toEqual([five.slice(0, 2), five.slice(2)]);
    const three = applyDraft(emptyRail(), through(fiveMap(), five.slice(0, 3)));
    expect(cutStation(three, five[1])).toMatchObject({ lines: [], tracks: [] });
    expect(cutStation(rail, p(50, 50))).toBe(rail);
  });

  test("共通駅を失うと、使っている全路線を切る", () => {
    const map = put(fiveMap(), T.STATION, 2, p(18, 20));
    const rail = applyDraft(fiveRail(), through(map, [five[2], p(18, 20)], fiveRail(), "支線"));
    const cut = cutStation(rail, five[2]);
    expect(cut.lines.map((l) => l.name)).toEqual(["1号線", "1号線（2）"]);
    expect(railUpkeep(cut)).toBe(16 * RAIL_MODEL.upkeep);
  });

  test("全撤去しても、路線と線路の番号を再利用しない", () => {
    const removed = removeLine(fiveRail(), 1);
    expect(removed).toEqual({ nextTrack: 5, nextLine: 2, tracks: [], lines: [] });
    const loaded = readRail(JSON.parse(JSON.stringify(writeRail(removed))), fiveMap()).rail;
    const again = applyDraft(loaded, through(fiveMap(), five.slice(0, 2), loaded));
    expect(again.lines[0].id).toBe(2);
    expect(again.tracks[0].id).toBe(5);
  });

  test.each(["撤去", "焼失"])("駅の%sで線路も失い、建て直しても戻らない", (how) => {
    const city = cityWith(fiveMap());
    const { engine } = city;
    engine.rail = fiveRail();
    if (how === "撤去") {
      engine.state.buildMode = "demolish";
      engine.build(five[2].x + 1, five[2].z + 1);
    } else {
      engine.state.settings.disastersEnabled = true;
      vi.spyOn(Math, "random").mockReturnValue(0.99);
      // 今月中に破壊の閾値へ届く値。
      engine.state.fireMap[five[2].z + 1][five[2].x + 1] = 11;
      city.tick();
    }
    expect(engine.state.map[five[2].z][five[2].x]).toBe(T.EMPTY);
    expect(engine.rail.lines).toHaveLength(2);
    const cut = engine.rail;
    engine.state.buildMode = "infrastructure";
    engine.state.selectedInfrastructure = "station";
    expect(engine.build(five[2].x, five[2].z)).toBe(true);
    expect(engine.rail).toBe(cut);
  });
});

describe("建設と会計", () => {
  test("2駅あれば人口1,200人未満でも建設でき、一度だけ払う", () => {
    const city = cityWith(fiveMap());
    const { state } = city.engine;
    expect(city.unlocked(T.STATION)).toBe(false);
    const money = state.money;
    expect(city.buildRail(through(state.map, [five[0]]), 0)).toEqual({ reason: "incomplete" });
    expect(city.buildRail(through(state.map, five.slice(0, 2)), 4800)).toBeNull();
    expect(state.money).toBe(money - 4800);
    expect(city.engine.rail.lines).toHaveLength(1);
  });

  test("失敗した確定は、路線も資金も変えない", () => {
    const city = cityWith(fiveMap());
    const { engine } = city;
    const draft = through(engine.state.map, five.slice(0, 3));
    const before = engine.rail;
    const refuse = (reason: object, d = draft, quoted = 9600) => {
      const { money } = engine.state;
      expect(city.buildRail(d, quoted)).toMatchObject(reason);
      expect(engine.rail).toBe(before);
      expect(engine.state.money).toBe(money);
    };
    refuse({ reason: "cost" }, draft, 100);
    refuse({ reason: "name" }, { ...draft, name: "  " });
    refuse({ reason: "gone" }, { ...draft, id: 9 });
    engine.state.money = 9599;
    refuse({ reason: "money" });
    engine.state.money = 1e6;
    engine.state.buildMode = "demolish";
    engine.build(five[1].x, five[1].z);
    refuse({ reason: "fault", index: 0, fault: "station" });
  });

  test("編集は新しい辺だけに課金し、使わなくなった線路を残さない", () => {
    const city = cityWith(fiveMap());
    const { engine } = city;
    const sites = railSites(engine.state.map);
    expect(city.buildRail(through(engine.state.map, five.slice(0, 3)), 9600)).toBeNull();
    const line = engine.rail.lines[0];
    const draft = draftOf(engine.rail, line);
    expect(quoteDraft(engine.rail, { ...draft, color: "#000000" }).cost).toBe(0);
    // 向きが逆でも、同じ辺は新設に数えない。
    const reversed = {
      ...draft,
      tracks: draft.tracks.map((t) => ({ ...t, path: [...t.path].reverse() })),
    };
    expect(quoteDraft(engine.rail, reversed).cost).toBe(0);
    // 中央の4マスを3マスずらすと、新設は 3 + 4 + 3。
    const via = [p(4, 2), p(4, 5), p(8, 5), p(8, 2)];
    const moved = done(rerouteDraft(engine.rail, sites, draft, 0, via)).draft;
    const quote = quoteDraft(engine.rail, moved);
    expect(quote).toMatchObject({ added: 10, cost: 6000, upkeepChange: 90 });
    expect(city.buildRail(moved, 6000)).toBeNull();
    expect(engine.rail.tracks.map((t) => t.id).sort((a, b) => a - b)).toEqual([1, 2]);
    // 戻すと、撤去済みの4マスを払い直す。返金はない。
    const back = done(
      rerouteDraft(engine.rail, sites, draftOf(engine.rail, engine.rail.lines[0]), 0, []),
    );
    expect(quoteDraft(engine.rail, back.draft)).toMatchObject({ cost: 2400, upkeepChange: -90 });
    expect(railUpkeep(engine.rail)).toBe(22 * 15);
  });

  test("維持費は予算補正の前に一度だけ加える", () => {
    const run = (rail: Rail) => {
      vi.spyOn(Math, "random").mockImplementation(mulberry32(3));
      const city = new City(true, "medium");
      city.engine.state.settings.disastersEnabled = false;
      city.budget = 120;
      city.engine.rail = rail;
      city.tick();
      return city;
    };
    const { map } = new City(true, "medium").engine.state;
    const without = run(emptyRail());
    const withLine = run(applyDraft(emptyRail(), through(map, railSites(map).stations)));
    expect(withLine.engine.state.lastReport.maintenance).toBe(
      without.engine.state.lastReport.maintenance + 120 * 1.2,
    );
  });

  test("駅を焼失した月は、失った線路の維持費を払わない", () => {
    const run = (rail: Rail) => {
      vi.spyOn(Math, "random").mockReturnValue(0.99);
      const city = cityWith(fiveMap());
      city.engine.state.settings.disastersEnabled = true;
      city.engine.state.fireMap[2][2] = 11;
      city.engine.rail = rail;
      city.tick();
      expect(city.engine.state.map[2][2]).toBe(T.EMPTY);
      return city.engine.state.lastReport.maintenance;
    };
    const rail = applyDraft(emptyRail(), through(fiveMap(), five.slice(0, 2)));
    expect(run(rail)).toBe(run(emptyRail()));
  });

  test("高架下への駅と空港の建設を拒否する", () => {
    const city = cityWith(fiveMap());
    const { engine } = city;
    engine.rail = fiveRail();
    const { money } = engine.state;
    engine.state.buildMode = "infrastructure";
    engine.state.selectedInfrastructure = "station";
    expect(engine.build(6, 2)).toBe(false);
    expect(engine.state.money).toBe(money);
    expect(engine.build(6, 3)).toBe(true);
    engine.state.buildMode = "landmark";
    engine.state.selectedLandmark = "airport";
    engine.state.money = 1e9;
    expect(engine.build(12, 0)).toBe(false);
    engine.state.buildMode = "road";
    expect(engine.build(6, 2)).toBe(true);
  });
});

describe("保存と復元", () => {
  test("駅順・色・経由点・線形・資金が変わらない", () => {
    const saved = stubStorage();
    const city = cityWith(fiveMap());
    const { engine } = city;
    const sites = railSites(engine.state.map);
    const draft = { ...through(engine.state.map, five.slice(0, 3)), color: "#123abc" };
    const bent = done(rerouteDraft(engine.rail, sites, draft, 0, [p(6, 9)])).draft;
    expect(city.buildRail(bent, quoteDraft(engine.rail, bent).cost)).toBeNull();
    expect(city.save()).toBe(true);
    expect(saved().rail.version).toBe(2);
    const loaded = City.load();
    expect(loaded?.engine.rail).toEqual(engine.rail);
    expect(loaded?.engine.state.money).toBe(engine.state.money);
    expect(loaded?.railIssues).toEqual({ tracks: 0, lines: 0, services: 0 });
  });

  test("鉄道の項目がない v2 は、路線なしで開く", () => {
    const saved = stubStorage();
    cityWith(fiveMap()).save();
    const { rail: _, ...old } = saved();
    const read = stubStorage(old);
    expect(City.load()?.engine.rail).toEqual(emptyRail());
    expect(read()).toEqual(old);
  });

  test("壊れた1区間だけを切り、残りを路線として残す", () => {
    const raw = JSON.parse(JSON.stringify(writeRail(fiveRail())));
    raw.tracks[1].path = [p(10, 2), p(14, 5), p(18, 2)];
    const { rail, dropped } = readRail(raw, fiveMap());
    expect(rail.lines.map((l) => l.stops)).toEqual([five.slice(0, 2), five.slice(2)]);
    expect(rail.lines.map((l) => l.id)).toEqual([1, 2]);
    expect(rail.tracks.map((t) => t.id)).toEqual([1, 3, 4]);
    expect(dropped).toEqual({ tracks: 1, lines: 0, services: 0 });
  });

  test("番号の重複、参照切れ、共有、範囲外、駅の不在を区間ごとに外す", () => {
    const load = (edit: (raw: ReturnType<typeof writeRail>) => void, map = fiveMap()) => {
      const raw: ReturnType<typeof writeRail> = JSON.parse(JSON.stringify(writeRail(fiveRail())));
      edit(raw);
      return readRail(raw, map);
    };
    expect(load((r) => (r.lines[0].tracks[3] = 99)).rail.nextTrack).toBe(100);
    expect(load((r) => (r.lines[0].tracks[1] = 1)).dropped.tracks).toBe(1);
    expect(load((r) => (r.tracks[1].id = 1)).dropped.tracks).toBe(1);
    expect(load((r) => (r.tracks[0].path[0] = p(-1, 2))).dropped.tracks).toBe(1);
    expect(load((r) => (r.tracks[0].path[1] = p(1e9, 2))).dropped.tracks).toBe(1);
    const gone = put(fiveMap(), T.EMPTY, 2, five[1]);
    expect(load(() => {}, gone).rail.lines.map((l) => l.stops)).toEqual([five.slice(2)]);
    expect(load((r) => (r.lines[0].color = "red;x")).rail.lines[0].color).toBe(
      RAIL_MODEL.colors[0],
    );
    expect(load((r) => (r.lines[0].stops = [])).dropped).toEqual({
      tracks: 0,
      lines: 1,
      services: 0,
    });
    // 同じ番号の路線と、同じ線路を使う路線。
    const twin = load((r) => r.lines.push({ ...r.lines[0] }));
    expect(twin.rail.lines).toHaveLength(1);
    expect(twin.dropped).toEqual({ tracks: 4, lines: 1, services: 0 });
    // 次の番号が壊れていても、使用済みの番号は避ける。
    const reset = load((r) => Object.assign(r, { nextTrack: 0, nextLine: "x" })).rail;
    expect([reset.nextTrack, reset.nextLine]).toEqual([5, 2]);
    // どの路線も使わない線路には、維持費をかけない。
    expect(load((r) => (r.lines = [])).rail.tracks).toEqual([]);
  });

  test("未知の版は編集を止め、元のまま保存し直す", () => {
    const saved = stubStorage();
    cityWith(fiveMap()).save();
    const future = { version: 3, network: { nodes: [1, 2, 3] } };
    const read = stubStorage({ ...saved(), rail: future });
    const city = City.load();
    expect(city?.railLocked).toBe(true);
    expect(city?.engine.rail).toEqual(emptyRail());
    expect(city?.buildRail(through(fiveMap(), five.slice(0, 2)), 4800)).toEqual({
      reason: "locked",
    });
    expect(city?.save()).toBe(true);
    expect(read().rail).toEqual(future);
  });
});

test.each([
  ["1本が長すぎる", 5, 2000],
  ["1本は短くても、数が多すぎる", 200, 58],
])("往復を重ねた線路は、%sときも途中で打ち切り、後にある正しい線路を残す", (_, count, turns) => {
  const good = JSON.parse(JSON.stringify(writeRail(fiveRail())));
  const plain = readRail(good, fiveMap());
  const [from, to] = [p(2, 2), p(10, 2)];
  const path = [from, ...Array.from({ length: turns }, (_, i) => p(i % 2 ? 2 : 62, 2)), to];
  const ids = Array.from({ length: count }, (_, i) => 1000 + i);
  const raw = {
    ...good,
    tracks: [...ids.map((id) => ({ id, from, to, via: [], path })), ...good.tracks],
    lines: [
      ...ids.map((id) => ({ id, name: `${id}`, stops: [from, to], tracks: [id], service: 0 })),
      ...good.lines,
    ],
  };
  // 折れ線をたどるとき、線分ごとに向きを2回求める。すべてたどると2万回を超える。
  const sign = vi.spyOn(Math, "sign");
  const { rail, dropped } = readRail(raw, fiveMap());
  expect(sign.mock.calls.length).toBeLessThan(4000);
  expect([rail.tracks, rail.lines]).toEqual([plain.rail.tracks, plain.rail.lines]);
  expect(dropped).toMatchObject({ tracks: count, lines: count });
});

test("壊れた線路は、何度参照されても1回しか調べない", () => {
  // 盤面を折り返して進む長い線路。最後まで進まないと、経由点が線路の上にないことが分からない。
  const path = [p(2, 2)];
  for (let z = 6; z < 60; z += 2) path.push(p(z % 4 ? 2 : 60, z - 2), p(z % 4 ? 2 : 60, z));
  const to = path[path.length - 1];
  const map = put(blank(), T.STATION, 2, p(2, 2), to);
  const line = { name: "線", stops: [p(2, 2), to], tracks: [1], service: 0 };
  const read = (via: RailPoint[], count: number) => {
    const sign = vi.spyOn(Math, "sign").mockClear();
    const tracks = [{ id: 1, from: p(2, 2), to, via, path }];
    const lines = Array.from({ length: count }, (_, i) => ({ ...line, id: i + 1 }));
    const { rail, dropped } = readRail(
      { version: 2, nextTrack: 2, nextLine: 999, tracks, lines },
      map,
    );
    return { kept: rail.tracks.length, dropped: dropped.tracks, steps: sign.mock.calls.length };
  };
  expect(read([], 1)).toMatchObject({ kept: 1, dropped: 0 });
  const once = read([p(61, 61)], 1);
  expect(once).toMatchObject({ kept: 0, dropped: 1 });
  expect(once.steps).toBeGreaterThan(100);
  expect(read([p(61, 61)], 200)).toEqual({ kept: 0, dropped: 200, steps: once.steps });
});

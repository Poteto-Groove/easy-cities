import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { CommuteState as S, planCommute, type Commute } from "./commute";
import { JOB_CAPACITY, RAIL_MODEL, TileType as T } from "./constants";
import { cutTrack, emptyRail, removeLine, trackLength, type Rail, type RailPoint } from "./rail";
import { railCommute, type Walk } from "./rail-commute";
import { mulberry32 } from "./rng";

const N = 64;
const id = (x: number, z: number) => z * N + x;
const p = (x: number, z: number): RailPoint => ({ x, z });
const blank = () => Array.from({ length: N }, () => Array<number>(N).fill(T.EMPTY));
const station = (map: number[][], ...at: RailPoint[]) => {
  for (const { x, z } of at) for (const row of [z, z + 1]) map[row].fill(T.STATION, x, x + 2);
};
/** 区間ごとの折れ線から1路線を足す。線形は検証せず、長さだけを使う。 */
function connect(rail: Rail, ...paths: RailPoint[][]): Rail {
  const tracks = paths.map((path, i) => ({
    id: rail.nextTrack + i,
    from: path[0],
    to: path[path.length - 1],
    via: [],
    path,
  }));
  const line = {
    id: rail.nextLine,
    name: `${rail.nextLine}号線`,
    color: RAIL_MODEL.colors[0],
    stops: [paths[0][0], ...tracks.map(({ to }) => to)],
    tracks: tracks.map((track) => track.id),
  };
  return {
    nextTrack: rail.nextTrack + tracks.length,
    nextLine: rail.nextLine + 1,
    tracks: [...rail.tracks, ...tracks],
    lines: [...rail.lines, line],
  };
}
const sum = (values: Iterable<number>) => [...values].reduce((a, b) => a + b, 0);

function checkTotals(result: Commute) {
  const byLine = new Map<number, number>();
  let cars = 0;
  for (const { workers, riders, rail, time } of result.flows) {
    expect(Number.isInteger(workers) && workers > 0).toBe(true);
    expect(time).toBeLessThanOrEqual(40);
    if (rail) {
      expect(riders).toBe(0);
      byLine.set(rail.line, (byLine.get(rail.line) ?? 0) + workers);
    } else cars += workers - riders;
  }
  expect(cars + result.riders + result.railRiders).toBe(result.commuters);
  expect(sum(result.lineRiders.values())).toBe(result.railRiders);
  for (const [line, people] of result.lineRiders) expect(byLine.get(line) ?? 0).toBe(people);
  expect(result.commuters).toBeLessThanOrEqual(result.workers);
}

/** 作業票の比較都市。住宅Lv.2と業務Lv.2を、駅間50マスの線路で結ぶ。 */
function twoTowns(office: number = T.OFFICE_L2) {
  const map = blank();
  map[5][8] = T.RESIDENTIAL_L2;
  map[55][8] = office;
  map[5][9] = map[55][9] = T.ROAD;
  station(map, p(10, 5), p(10, 55));
  return { map, rail: connect(emptyRail(), [p(10, 5), p(10, 55)]) };
}
const home = id(8, 5);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("比較都市", () => {
  test("道路が切れた街を鉄道で結ぶと通え、線路か職場側の道路をなくすと戻る", () => {
    const { map, rail } = twoTowns();
    const outcome = (site: Parameters<typeof planCommute>[0]) => {
      const result = planCommute(site);
      checkTotals(result);
      const { commuters, railRiders, states, factors } = result;
      return [commuters, railRiders, states[home], Number(factors[home].toFixed(1))];
    };
    expect(outcome({ map })).toEqual([0, 0, S.NO_JOBS, 0.2]);
    expect(outcome({ map, rail })).toEqual([25, 25, S.FAR, 0.6]);
    expect(planCommute({ map, rail }).flows).toEqual([
      {
        home: id(9, 5),
        job: id(9, 55),
        workers: 25,
        riders: 0,
        time: 27,
        rail: { line: 1, from: id(10, 5), to: id(10, 55) },
      },
    ]);
    expect(outcome({ map, rail: cutTrack(rail, 1, 0) })).toEqual([0, 0, S.NO_JOBS, 0.2]);
    expect(outcome({ map, rail: removeLine(rail, 1) })).toEqual([0, 0, S.NO_JOBS, 0.2]);
    map[55][9] = T.EMPTY;
    expect(outcome({ map, rail })).toEqual([0, 0, S.NO_JOBS, 0.2]);
    map[55][9] = T.ROAD;
    expect(outcome({ map, rail })).toEqual([25, 25, S.FAR, 0.6]);
    for (let z = 5; z <= 55; z++) map[z][9] = T.ROAD;
    expect(outcome({ map })).toEqual([0, 0, S.NO_JOBS, 0.2]);
  });

  test("求人の枠は鉄道で増えず、埋まると満員になる", () => {
    const { map, rail } = twoTowns(T.OFFICE_L1);
    const result = planCommute({ map, rail });
    expect([result.commuters, result.railRiders]).toEqual([25, 25]);
    expect(result.states[home]).toBe(S.FULL);
    map[4][9] = T.RESIDENTIAL_L2;
    expect(planCommute({ map, rail }).commuters).toBe(25);
  });
});

describe("所要時間", () => {
  /** 住宅側で a マス、職場側で b マス歩く。駅間は区間ごとの長さ。 */
  function trip(a: number, b: number, spans: number[], reverse = false) {
    const map = blank();
    const zs = spans.reduce((all, span) => [...all, all[all.length - 1] + span], [5]);
    const end = zs[zs.length - 1];
    const [top, bottom] = reverse ? [b, a] : [a, b];
    map[5].fill(T.ROAD, 9 - top, 10);
    map[end].fill(T.ROAD, 9 - bottom, 10);
    map[4][9 - top] = reverse ? T.OFFICE_L4 : T.RESIDENTIAL_L2;
    map[end + 1][9 - bottom] = reverse ? T.RESIDENTIAL_L2 : T.OFFICE_L4;
    station(map, ...zs.map((z) => p(10, z)));
    const rail = connect(emptyRail(), ...spans.map((_, i) => [p(10, zs[i]), p(10, zs[i + 1])]));
    const { flows, states } = planCommute({ map, rail });
    return [flows[0]?.time ?? null, states[reverse ? id(9 - a, end + 1) : id(9 - a, 4)]];
  }

  test.each([
    { a: 0, b: 0, spans: [17, 19], time: 20, state: S.NEAR },
    { a: 0, b: 0, spans: [37], time: 21, state: S.FAR },
    { a: 4, b: 4, spans: [50], time: 35, state: S.FAR },
    { a: 8, b: 8, spans: [44], time: 40, state: S.FAR },
    { a: 8, b: 8, spans: [45], time: null, state: S.NO_JOBS },
    { a: 9, b: 0, spans: [8], time: null, state: S.NO_JOBS },
    { a: 0, b: 9, spans: [8], time: null, state: S.NO_JOBS },
  ])("徒歩 $a・$b、線路 $spans は $time で、逆方向も同じ", ({ a, b, spans, time, state }) => {
    expect(trip(a, b, spans)).toEqual([time, state]);
    expect(trip(a, b, spans, true)).toEqual([time, state]);
  });

  test("細街路も徒歩は1マス1で、線路は迂回を含む長さで測る", () => {
    const map = blank();
    map[5].fill(T.LOCAL_ROAD, 1, 10);
    map[4][1] = T.RESIDENTIAL_L2;
    map[20][9] = T.ROAD;
    map[21][9] = T.OFFICE_L4;
    station(map, p(10, 5), p(10, 20));
    const time = (...path: RailPoint[]) =>
      planCommute({ map, rail: connect(emptyRail(), path) }).flows[0].time;
    expect(time(p(10, 5), p(10, 20))).toBe(8 + 2 + 8);
    expect(time(p(10, 5), p(20, 5), p(20, 20), p(10, 20))).toBe(8 + 2 + 18);
  });

  test("道路に接しない途中駅は通過でき、そこでは降りられない", () => {
    const { map } = twoTowns();
    station(map, p(10, 30));
    map[30][13] = T.ROAD; // 駅に接しない道路
    map[30][14] = T.OFFICE_L4;
    const rail = connect(emptyRail(), [p(10, 5), p(10, 30)], [p(10, 30), p(10, 55)]);
    const { flows } = planCommute({ map, rail });
    expect(flows.map(({ job, time }) => [job, time])).toEqual([[id(9, 55), 27]]);
  });
});

describe("経路の選択", () => {
  test("最寄りでない駅から直通で通え、乗換が必要な職場には通えない", () => {
    const map = blank();
    map[5].fill(T.ROAD, 2, 11);
    map[4][3] = T.RESIDENTIAL_L2;
    station(map, p(2, 6), p(8, 6), p(8, 30), p(30, 30));
    map[30][32] = T.ROAD;
    map[30][33] = T.OFFICE_L4;
    // 住宅の最寄りは (2, 6)。職場へは (8, 6) からの路線だけが通じる。
    const direct = connect(emptyRail(), [p(8, 6), p(30, 6), p(30, 30)]);
    expect(planCommute({ map, rail: direct }).flows[0].rail?.from).toBe(id(8, 6));
    const first = connect(emptyRail(), [p(8, 6), p(8, 30)]);
    const transfer = connect(first, [p(8, 30), p(30, 30)]);
    expect(planCommute({ map, rail: transfer }).commuters).toBe(0);
  });

  test("道路と同じ時間なら鉄道、道路が1短ければ道路を使う", () => {
    const map = blank();
    map[10].fill(T.ROAD, 2, 12);
    map[9][3] = T.RESIDENTIAL_L2;
    map[9][10] = T.OFFICE_L4; // 道路で7
    station(map, p(2, 11), p(10, 11));
    const by = (dz: number) => {
      const path = [p(2, 11), p(2, 11 + dz), p(10, 11 + dz), p(10, 11)];
      const result = planCommute({ map, rail: connect(emptyRail(), path) });
      checkTotals(result);
      return [result.flows[0].time, result.railRiders, result.lineRiders.get(1)];
    };
    expect(by(1)).toEqual([7, 25, 25]);
    expect(by(2)).toEqual([7, 0, 0]); // 鉄道なら8
  });

  test("鉄道と道路で同じ求人を人数の比で分け、残りは次の職場へ回る", () => {
    const map = blank();
    map[5][9] = T.ROAD;
    map[5][8] = T.RESIDENTIAL_L3; // 100人。鉄道だけで通える
    station(map, p(10, 5), p(10, 21));
    map[21].fill(T.ROAD, 2, 10);
    map[20][2] = T.RESIDENTIAL_L3; // 100人。道路で通う
    map[22][9] = T.OFFICE_L2; // 余裕込み100人
    const rail = connect(emptyRail(), [p(10, 5), p(10, 21)]);
    const full = planCommute({ map, rail });
    checkTotals(full);
    expect(full.flows.map(({ workers, rail }) => [workers, !!rail]).sort()).toEqual([
      [50, false],
      [50, true],
    ]);
    expect(full.states[id(8, 5)]).toBe(S.FULL);
    map[22][5] = T.OFFICE_L2; // 駅から4マス先
    const spread = planCommute({ map, rail });
    checkTotals(spread);
    expect([spread.commuters, spread.railRiders]).toEqual([200, 100]);
    const taken = new Map<number, number>();
    for (const { job, workers } of spread.flows) taken.set(job, (taken.get(job) ?? 0) + workers);
    expect([...taken.values()]).toEqual([100, 100]);
  });

  test("候補の選び方が総当たりと一致し、満員の職場を除いても同じになる", () => {
    let found = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const random = mulberry32(seed);
      const int = (n: number) => Math.floor(random() * n);
      const stations = Array.from({ length: 7 }, (_, i) => i * 90 + int(60));
      const at = (stop: number) => p(stations[stop] % N, Math.floor(stations[stop] / N));
      const walks: Walk[][] = Array.from({ length: 30 }, () =>
        stations.map((_, stop) => ({ stop, distance: int(10) })).filter(() => random() < 0.3),
      );
      const jobs = walks.map((_, road) => road).filter(() => random() < 0.5);
      let rail = emptyRail();
      for (let i = 0; i < 4; i++) {
        const order = stations.map((_, stop) => stop).sort(() => random() - 0.5);
        const stops = order.slice(0, 2 + int(4));
        // 線路の長さだけを使うため、上に寄り道して長さを変える。
        const paths = stops.slice(1).map((to, k) => {
          const [a, b] = [at(stops[k]), at(to)];
          const top = -int(12);
          return [a, p(a.x, top), p(b.x, top), b];
        });
        rail = connect(rail, ...paths);
      }
      const search = railCommute(rail, stations, N, walks, jobs)?.();
      if (!search) throw new Error("路線がない");
      const open = new Set(jobs);
      while (open.size) {
        for (let road = 0; road < walks.length; road++) {
          const all: number[][] = [];
          for (const line of rail.lines)
            for (let i = 0; i < line.stops.length; i++)
              for (let j = 0; j < line.stops.length; j++) {
                if (i === j) continue;
                const [from, to] = [i, j].map((k) =>
                  stations.indexOf(id(line.stops[k].x, line.stops[k].z)),
                );
                const ids = line.tracks.slice(Math.min(i, j), Math.max(i, j));
                const length = sum(
                  rail.tracks.filter((t) => ids.includes(t.id)).map((t) => trackLength(t)),
                );
                const on = walks[road].find((w) => w.stop === from);
                if (!on || on.distance > 8) continue;
                for (const job of open) {
                  const off = walks[job].find((w) => w.stop === to);
                  if (!off || off.distance > 8) continue;
                  const time = on.distance + 2 + Math.ceil(length / 2) + off.distance;
                  if (time <= 40) all.push([time, job, line.id, stations[from], stations[to]]);
                }
              }
          all.sort((a, b) => a.map((v, k) => v - b[k]).find((d) => d) ?? 0);
          const best = search.find(road);
          expect(best && [best.time, best.job, best.line, best.from, best.to]).toEqual(
            all[0] ?? null,
          );
          if (best) found++;
        }
        const closing = [...open].filter(() => random() < 0.3);
        for (const job of closing) open.delete(job);
        search.close(closing);
      }
    }
    expect(found).toBeGreaterThan(1000);
  });
});

describe("渋滞とバス", () => {
  /** 幹線の西端の道路1マスに住宅を集め、東の職場と、鉄道だけで通える離れた職場を置く。 */
  function mixed(homes: number[], offices: number[], length: number) {
    const map = blank();
    map[10].fill(T.ROAD, 2, 31);
    const lots = [p(2, 9), p(2, 8), p(1, 10), p(0, 10), p(2, 11), p(2, 12)];
    homes.forEach((type, i) => (map[lots[i].z][lots[i].x] = type));
    offices.forEach((type, i) => (map[i ? 11 : 9][26] = type));
    station(map, p(4, 11), p(4, 40));
    map[40][3] = T.ROAD;
    map[40][2] = T.OFFICE_L2; // 余裕込み100人
    const spare = (length - 29) / 2;
    const path = [p(4, 11), p(4 + spare, 11), p(4 + spare, 40), p(4, 40)];
    const rail = connect(emptyRail(), spare ? path : [p(4, 11), p(4, 40)]);
    return { map, rail };
  }
  const { RESIDENTIAL_L4: big, RESIDENTIAL_L3: mid } = T;

  test("鉄道で通う人は、道路の混雑とバスの定員に数えない", () => {
    const works = [T.OFFICE_L4, T.OFFICE_L4];
    const { map, rail } = mixed([big, big, big, big, mid], works, 29);
    station(map, p(27, 11));
    const result = planCommute({ map, rail });
    checkTotals(result);
    expect(result.railRiders).toBe(100);
    // 鉄道の100人がはじめから住んでいない街と同じ混み方になる。
    const plain = mixed([big, big, big, big], works, 29).map;
    station(plain, p(27, 11));
    const other = planCommute({ map: plain });
    expect(result.levels).toEqual(other.levels);
    expect(result.jams).toEqual(other.jams);
    expect(result.riders).toBe(other.riders);
    expect(other.jams.trunk).toBeGreaterThan(0);
  });

  test("同じ道路の住民が鉄道と渋滞に分かれても、鉄道の人を車に数えない", () => {
    // 空いた道路では850人が車で24、あふれた100人が鉄道で31。渋滞すると車では通えない。
    const { map, rail } = mixed([big, big, big, mid, mid], [T.OFFICE_L4, T.OFFICE_L2], 53);
    const result = planCommute({ map, rail });
    checkTotals(result);
    expect([result.commuters, result.railRiders]).toEqual([100, 100]);
    // 通うはずだった車は850人のまま。鉄道の100人と取り違えると平均800人で1段低くなる。
    expect(result.levels[id(15, 10)]).toBe(3);
    expect(result.levels[id(3, 40)]).toBe(1);
    // 空いた道路でも950人分の求人がちょうど埋まるため、渋滞ではなく満員とする。
    expect(result.states[id(2, 9)]).toBe(S.FULL);
  });

  test.each([
    ["鉄道に移って", true],
    ["道路のまま", false],
  ])("片方の職場へ%s通い続けても、混む職場への車を減らさない", (_, line) => {
    const map = blank();
    map[30].fill(T.ROAD, 9, 56);
    for (const z of [28, 29, 31, 32]) map[z][30] = big; // 同じ道路に1,000人
    map[29][9] = map[31][9] = T.INDUSTRIAL_L3; // 西に550人。道路で21、混むと通えない
    map[31][55] = T.OFFICE_L3; // 東に312人。道路で25
    station(map, p(31, 28), p(54, 28));
    const rail = connect(emptyRail(), [p(31, 28), p(31, 17), p(54, 17), p(54, 28)]);
    const result = planCommute({ map, rail: line ? rail : emptyRail() });
    checkTotals(result);
    // 西をあきらめた550人は、混雑の計算では車のまま。東の312人を差し引くと空いて見える。
    expect(result.levels[id(20, 30)]).toBe(2);
    expect(result.levels[id(45, 30)]).toBe(1);
    expect(result.flows.map(({ job, workers }) => [job, workers])).toEqual([[id(55, 30), 312]]);
    expect(result.railRiders).toBe(line ? 312 : 0);
  });

  test("鉄道で行ける職場に空きがあれば、渋滞しても通える", () => {
    const { map, rail } = mixed([big, big, big, big], [T.OFFICE_L4, T.OFFICE_L4], 53);
    expect(planCommute({ map }).commuters).toBe(0);
    map[40][2] = map[39][3] = map[41][3] = T.OFFICE_L4;
    const result = planCommute({ map, rail });
    checkTotals(result);
    expect([result.commuters, result.railRiders]).toEqual([1000, 1000]);
    expect(result.states[id(2, 9)]).toBe(S.FAR);
  });
});

describe("都市への反映", () => {
  /** 道路と駅と路線を、乱数で敷いた街。 */
  function scattered(seed: number) {
    const random = mulberry32(seed);
    const pick = [T.EMPTY, T.ROAD, T.ROAD, T.ROAD, T.LOCAL_ROAD, 1, 2, 3, 4, 11, 21, 31, 32, 33];
    const map = blank().map((row) => row.map(() => pick[Math.floor(random() * pick.length)]));
    const at = Array.from({ length: 16 }, (_, i) =>
      p(
        (i % 4) * 16 + Math.floor(random() * 12),
        Math.floor(i / 4) * 16 + Math.floor(random() * 12),
      ),
    );
    station(map, ...at);
    let rail = emptyRail();
    for (let i = 0; i < 6; i++) {
      const stops = at.filter(() => random() < 0.3);
      if (stops.length > 1)
        rail = connect(rail, ...stops.slice(1).map((b, k) => [stops[k], p(b.x, stops[k].z), b]));
    }
    return { map, rail };
  }

  test("人数を二重に数えず、路線の保存順や名前で結果が変わらない", () => {
    let trains = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const { map, rail } = scattered(seed);
      const before = structuredClone({ map, rail });
      const result = planCommute({ map, rail });
      checkTotals(result);
      trains += result.railRiders;
      expect(result.commuters).toBeLessThanOrEqual(
        sum(map.flat().map((tile) => JOB_CAPACITY[tile] ?? 0)) * 1.25,
      );
      const shuffled = {
        ...rail,
        tracks: [...rail.tracks].reverse(),
        lines: [...rail.lines].reverse().map((l) => ({ ...l, name: "別名", color: "#000000" })),
      };
      const again = planCommute({ map, rail: shuffled });
      expect(again.flows).toEqual(result.flows);
      expect(again.lineRiders).toEqual(result.lineRiders);
      expect({ map, rail }).toEqual(before);
      // 路線がなければ、駅があっても鉄道なしと同じ。
      const none = planCommute({ map, rail: emptyRail() });
      expect(none).toEqual(planCommute({ map }));
    }
    expect(trains).toBeGreaterThan(0);
  });

  function town() {
    const { map, rail } = twoTowns();
    const city = new City(false, "small");
    city.engine.state.settings.disastersEnabled = false;
    // 川の位置は地図の大きさで決まるため、比較都市の座標は川に重ならない。
    city.engine.state.map = map;
    city.engine.rail = rail;
    city.autoStreets = false;
    return city;
  }

  test("月次の成長判定にも同じ結果を使い、確認だけでは都市が変わらない", () => {
    const city = town();
    const before = structuredClone(city.engine.state);
    const shown = city.commute();
    expect(city.engine.state).toEqual(before);
    expect(shown.railRiders).toBe(25);
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    city.tick();
    expect(city.engine.housingFactors).toEqual(shown.factors);
    expect(shown.factors[home]).toBeCloseTo(0.6);
  });

  test("保存した線路から人数を求め直し、人数は保存しない", () => {
    let saved = "";
    vi.stubGlobal("localStorage", {
      getItem: () => saved || null,
      setItem: (_: string, value: string) => (saved = value),
    });
    const city = town();
    expect(city.save()).toBe(true);
    expect(saved).not.toMatch(/railRiders|lineRiders/);
    expect(City.load()?.commute()).toEqual(city.commute());
  });

  test("駅を焼失すると、その月のうちに通えなくなる", () => {
    const city = town();
    city.engine.state.settings.disastersEnabled = true;
    city.engine.state.fireMap[55][10] = 11;
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    city.tick();
    expect(city.engine.state.map[55][10]).toBe(T.EMPTY);
    const { railRiders, lineRiders, states } = city.commute();
    expect([railRiders, lineRiders.size, states[home]]).toEqual([0, 0, S.NO_JOBS]);
  });
});

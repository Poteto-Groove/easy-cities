import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { CommuteState as S, allot, planCommute, type Choice, type Commute } from "./commute";
import { JOB_CAPACITY, RAIL_MODEL, TileType as T } from "./constants";
import { cutTrack, emptyRail, removeLine, trackLength, type Rail, type RailPoint } from "./rail";
import { railCommute, type Walk } from "./rail-commute";
import { sectionUsage } from "./rail-usage";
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
    service: 0,
  };
  return {
    nextTrack: rail.nextTrack + tracks.length,
    nextLine: rail.nextLine + 1,
    tracks: [...rail.tracks, ...tracks],
    lines: [...rail.lines, line],
  };
}
const sum = (values: Iterable<number>) => [...values].reduce((a, b) => a + b, 0);

function checkTotals(result: Commute, network?: Rail) {
  // 乗降駅から、通った区間と向きを数え直す。
  const passed = new Map<string, number>();
  let transfers = 0;
  const byLine = new Map<number, number>();
  let cars = 0;
  for (const { workers, riders, rail, time } of result.flows) {
    expect(Number.isInteger(workers) && workers > 0).toBe(true);
    expect(time).toBeLessThanOrEqual(40);
    if (rail) {
      expect(riders).toBe(0);
      if (rail.length > 1) transfers += workers;
      for (const line of new Set(rail.map((ride) => ride.line)))
        byLine.set(line, (byLine.get(line) ?? 0) + workers);
      for (const ride of rail) {
        const line = network?.lines.find((l) => l.id === ride.line);
        if (!line) continue;
        const [i, j] = [ride.from, ride.to].map((at) =>
          line.stops.findIndex(({ x, z }) => id(x, z) === at),
        );
        for (let k = Math.min(i, j); k < Math.max(i, j); k++) {
          const from = line.stops[i < j ? k : k + 1];
          const key = `${line.tracks[k]}:${id(from.x, from.z)}`;
          passed.set(key, (passed.get(key) ?? 0) + workers);
        }
      }
    } else cars += workers - riders;
  }
  expect(cars + result.riders + result.railRiders).toBe(result.commuters);
  expect(result.transferRiders).toBe(transfers);
  for (const [track, ways] of result.railSections)
    ways.forEach(({ seats, riders, denied, rerouted }, way) => {
      const at = network?.tracks.find((t) => t.id === track)?.[way ? "to" : "from"];
      if (at) expect(riders).toBe(passed.get(`${track}:${id(at.x, at.z)}`) ?? 0);
      expect(riders).toBeLessThanOrEqual(seats);
      expect(rerouted).toBeLessThanOrEqual(denied);
      if (denied) expect(riders).toBe(seats);
    });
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
        rail: [{ line: 1, from: id(10, 5), to: id(10, 55) }],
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
  function trip(a: number, b: number, spans: number[], reverse = false, change = false) {
    const map = blank();
    const zs = spans.reduce((all, span) => [...all, all[all.length - 1] + span], [5]);
    const end = zs[zs.length - 1];
    const [top, bottom] = reverse ? [b, a] : [a, b];
    map[5].fill(T.ROAD, 9 - top, 10);
    map[end].fill(T.ROAD, 9 - bottom, 10);
    map[4][9 - top] = reverse ? T.OFFICE_L4 : T.RESIDENTIAL_L2;
    map[end + 1][9 - bottom] = reverse ? T.RESIDENTIAL_L2 : T.OFFICE_L4;
    station(map, ...zs.map((z) => p(10, z)));
    const paths = spans.map((_, i) => [p(10, zs[i]), p(10, zs[i + 1])]);
    const rail = change
      ? paths.reduce((all, path) => connect(all, path), emptyRail())
      : connect(emptyRail(), ...paths);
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

  test.each([
    { a: 0, b: 0, spans: [13, 15], time: 20, state: S.NEAR },
    { a: 0, b: 0, spans: [13, 16], time: 21, state: S.FAR },
    { a: 1, b: 3, spans: [16, 20, 16], time: 40, state: S.FAR },
    { a: 1, b: 3, spans: [16, 20, 17], time: null, state: S.NO_JOBS },
    { a: 0, b: 0, spans: [4, 4, 4, 4], time: null, state: S.NO_JOBS },
  ])("徒歩 $a・$b、路線ごとに $spans を乗り継ぐと $time", ({ a, b, spans, time, state }) => {
    expect(trip(a, b, spans, false, true)).toEqual([time, state]);
    expect(trip(a, b, spans, true, true)).toEqual([time, state]);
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
  test("最寄りでない駅からも乗れ、道路に接しない共通駅で乗り換えられる", () => {
    const map = blank();
    map[5].fill(T.ROAD, 2, 11);
    map[4][3] = T.RESIDENTIAL_L2;
    station(map, p(2, 6), p(8, 6), p(8, 30), p(30, 30));
    map[30][32] = T.ROAD;
    map[30][33] = T.OFFICE_L4;
    // 住宅の最寄りは (2, 6)。職場へは (8, 6) からの路線だけが通じる。
    const direct = connect(emptyRail(), [p(8, 6), p(30, 6), p(30, 30)]);
    expect(planCommute({ map, rail: direct }).flows[0].rail?.[0].from).toBe(id(8, 6));
    const first = connect(emptyRail(), [p(8, 6), p(8, 30)]);
    const transfer = connect(first, [p(8, 30), p(30, 30)]);
    const { flows } = planCommute({ map, rail: transfer });
    expect(flows.map(({ time, rail }) => [time, rail])).toEqual([
      [
        5 + 2 + 4 + 23,
        [
          { line: 1, from: id(8, 6), to: id(8, 30) },
          { line: 2, from: id(8, 30), to: id(30, 30) },
        ],
      ],
    ]);
    // 隣り合うだけの別の駅では乗り換えられない。
    station(map, p(10, 30));
    const apart = connect(first, [p(10, 30), p(30, 30)]);
    expect(planCommute({ map, rail: apart }).commuters).toBe(0);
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

  // 総当たりは重く、ほかのテストと並ぶと標準の5秒を超える。
  test("候補の選び方が総当たりと一致し、満員の職場と区間を除いても同じになる", () => {
    let found = 0;
    let transfers = 0;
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
      const network = railCommute(rail, stations, N, walks, jobs);
      const search = network?.search();
      if (!network || !search) throw new Error("路線がない");
      const full = new Set<number>();
      /** 空いている区間だけを通り、同じ駅を二度通らない1〜3回の乗車。 */
      const journeys = () => {
        type Journey = { rides: number[][]; length: number; seen: number[] };
        const rides = rail.lines.flatMap((line) =>
          line.stops.flatMap((_, i) =>
            line.stops.flatMap((_, j) => {
              if (i === j) return [];
              const ids = line.tracks.slice(Math.min(i, j), Math.max(i, j));
              const blocked = ids.some((track) => {
                const at = network.sections.findIndex((s) => s.track === track);
                return full.has(at * 2 + (i < j ? 0 : 1));
              });
              if (blocked) return [];
              const nodes = line.stops.slice(Math.min(i, j), Math.max(i, j) + 1);
              const seen = nodes.map(({ x, z }) => id(x, z));
              if (i > j) seen.reverse();
              const tracks = rail.tracks.filter((t) => ids.includes(t.id));
              return [{ line: line.id, seen, length: sum(tracks.map((t) => trackLength(t))) }];
            }),
          ),
        );
        let last: Journey[] = [{ rides: [], length: 0, seen: [] }];
        const all: Journey[] = [];
        for (let count = 1; count <= 3; count++) {
          last = last.flatMap((before) =>
            rides.flatMap(({ line, seen, length }) => {
              const previous = before.rides[before.rides.length - 1];
              if (previous && (previous[2] !== seen[0] || previous[0] === line)) return [];
              if (seen.slice(1).some((at) => before.seen.includes(at))) return [];
              return [
                {
                  rides: [...before.rides, [line, seen[0], seen[seen.length - 1]]],
                  length: before.length + length,
                  seen: [...before.seen, ...seen],
                },
              ];
            }),
          );
          all.push(...last);
        }
        return all;
      };
      const open = new Set(jobs);
      while (open.size) {
        const options = journeys();
        for (let road = 0; road < walks.length; road++) {
          const all: number[][] = [];
          for (const { rides, length } of options) {
            const from = stations.indexOf(rides[0][1]);
            const to = stations.indexOf(rides[rides.length - 1][2]);
            const on = walks[road].find((w) => w.stop === from);
            if (!on || on.distance > 8) continue;
            for (const job of open) {
              const off = walks[job].find((w) => w.stop === to);
              if (!off || off.distance > 8) continue;
              const changes = rides.length - 1;
              const time = on.distance + 2 + changes * 4 + Math.ceil(length / 2) + off.distance;
              // 路線、乗車駅、降車駅、次の路線、次の降車駅の順に比べる。
              const order = rides.flatMap(([line, a, b], k) => (k ? [line, b] : [line, a, b]));
              if (time <= 40) all.push([time, changes, job, ...order]);
            }
          }
          all.sort((a, b) => a.map((v, k) => v - b[k]).find((d) => d) ?? 0);
          const best = search.find(road);
          const route = best && search.expand(best);
          expect(
            route && [
              route.time,
              route.rides.length - 1,
              route.job,
              ...route.rides.flatMap(({ line, from, to }, k) =>
                k ? [line, to] : [line, from, to],
              ),
            ],
          ).toEqual(all[0] ?? null);
          if (route && route.rides.length > 1) transfers++;
          if (best) found++;
        }
        const closing = [...open].filter(() => random() < 0.3);
        for (const job of closing) open.delete(job);
        const crowded = network.sections
          .flatMap((_, i) => [i * 2, i * 2 + 1])
          .filter((at) => !full.has(at) && random() < 0.15);
        for (const at of crowded) full.add(at);
        search.close(closing, crowded);
      }
    }
    expect(found).toBeGreaterThan(1000);
    expect(transfers).toBeGreaterThan(300);
  }, 30_000);
});

describe("定員", () => {
  const { RESIDENTIAL_L4: big, RESIDENTIAL_L3: mid, RESIDENTIAL_L2: small } = T;
  const { OFFICE_L4: tower, OFFICE_L2: office } = T;
  /** 駅の西の道路に住宅、東の道路に職場を並べる。西と東の道路はつながらない。 */
  function town(map: number[][], at: RailPoint, homes: number[], works: number[] = []) {
    station(map, at);
    homes.forEach((type, i) => map[at.z + i].splice(at.x - 2, 2, type, T.ROAD));
    works.forEach((type, i) => map[at.z + i].splice(at.x + 2, 2, T.ROAD, type));
  }
  const plan = (map: number[][], rail: Rail) => {
    const result = planCommute({ map, rail });
    checkTotals(result, rail);
    return result;
  };
  const four = [big, big, big, big];
  const [A, B, C, D] = [p(10, 5), p(10, 20), p(10, 35), p(10, 50)];

  test("片方向800人まで乗れ、逆方向は別枠になる", () => {
    const map = blank();
    town(map, A, four);
    town(map, B, [], [tower, tower]);
    const rail = connect(emptyRail(), [A, B]);
    const one = plan(map, rail);
    expect([one.commuters, one.railRiders]).toEqual([800, 800]);
    expect(one.railSections.get(1)).toEqual([
      { seats: 800, riders: 800, denied: 200, rerouted: 0 },
      { seats: 800, riders: 0, denied: 0, rerouted: 0 },
    ]);
    expect(one.states[id(8, 5)]).toBe(S.CROWDED);
    town(map, A, four, [tower, tower]);
    town(map, B, four, [tower, tower]);
    const both = plan(map, rail);
    expect(both.railRiders).toBe(1600);
    // 線路の向きを逆に敷いても、向きを取り違えない。
    const back = plan(map, connect(emptyRail(), [B, A]));
    expect(back.railSections.get(1)).toEqual(both.railSections.get(1));
  });

  test.each([
    ["住民も求人もない", [], []],
    ["住民だけの", [mid], []],
    ["求人だけの", [], [office]],
  ])("%s街でも、確定済みの線路は両方向0人とし、新しい区間と区別する", (_, homes, works) => {
    const map = blank();
    town(map, A, homes);
    town(map, B, [], works);
    station(map, C);
    const rail = connect(emptyRail(), [A, B], [B, C]);
    const result = plan(map, rail);
    const none = { seats: 800, riders: 0, denied: 0, rerouted: 0 };
    expect([...result.railSections]).toEqual([
      [1, [none, none]],
      [2, [none, none]],
    ]);
    expect(sectionUsage({ from: A, id: 1 }, A, result)).toEqual([none, none]);
    expect(sectionUsage({ from: C, id: null }, C, result)).toBeNull();
  });

  test("途中の駅で空いた席に乗れる", () => {
    const map = blank();
    town(map, A, [big, big, big, small, small]);
    town(map, B, [mid, mid, mid], [office, office, office]); // 余裕込み300人
    town(map, C, [], [tower, tower]);
    const result = plan(map, connect(emptyRail(), [A, B], [B, C]));
    expect(result.lineRiders.get(1)).toBe(1100);
    expect([1, 2].map((track) => result.railSections.get(track)?.[0])).toEqual([
      { seats: 800, riders: 800, denied: 0, rerouted: 0 },
      { seats: 800, riders: 800, denied: 0, rerouted: 0 },
    ]);
  });

  test("求人だけが足りない場合や、定員とちょうど同じ場合は乗り残しにしない", () => {
    const map = blank();
    town(map, A, four);
    const rail = connect(emptyRail(), [A, B]);
    for (const [works, riders] of [
      [[tower], 750],
      [[tower, T.OFFICE_L1, T.OFFICE_L1], 800],
    ] as const) {
      town(map, B, [], [...works]);
      const result = plan(map, rail);
      expect(result.railSections.get(1)?.[0]).toEqual({
        seats: 800,
        riders,
        denied: 0,
        rerouted: 0,
      });
      // 席を増やしても通える求人がないので、鉄道の満員とはしない。
      expect(result.states[id(8, 5)]).toBe(S.FULL);
    }
  });

  test("2回乗り換えても1人と数え、同じ時間なら直通を選ぶ", () => {
    const map = blank();
    town(map, A, [mid]);
    station(map, B, C);
    town(map, D, [], [tower, tower]);
    const chain = [
      [A, B],
      [B, C],
      [C, D],
    ].reduce((rail, path) => connect(rail, path), emptyRail());
    const result = plan(map, chain);
    // 2 + 乗換8 + 45マスの半分23
    expect(result.flows[0].time).toBe(33);
    expect([result.railRiders, result.transferRiders]).toEqual([100, 100]);
    expect([...result.lineRiders.values()]).toEqual([100, 100, 100]);

    const direct = (half: number) => connect(chain, [A, p(10 + half, 5), p(10 + half, 50), D]);
    expect(plan(map, direct(8)).transferRiders).toBe(0); // 61マスで33
    expect(plan(map, direct(9)).transferRiders).toBe(100); // 63マスで34
    town(map, A, four);
    const full = plan(map, direct(8));
    expect([full.railRiders, full.transferRiders]).toEqual([1000, 200]);
    expect(full.railSections.get(4)?.[0]).toEqual({
      seats: 800,
      riders: 800,
      denied: 200,
      rerouted: 200,
    });
    expect(full.states[id(8, 5)]).toBe(S.FAR);
  });

  test("駅の反対側へ行くために、隣の駅まで往復しない", () => {
    const map = blank();
    town(map, A, [mid], [tower]);
    station(map, B);
    const rail = connect(connect(emptyRail(), [A, B]), [A, p(16, 5), p(16, 20), B]);
    expect(plan(map, rail).commuters).toBe(0);
    town(map, B, [], [tower]); // 往復より遠くても、先の駅の職場へは通う
    expect(plan(map, rail).flows.map(({ job }) => job)).toEqual([id(12, 20)]);
  });

  test("乗れなかった人は別の線の職場へ移れる", () => {
    const map = blank();
    town(map, p(10, 25), four);
    town(map, p(10, 10), [], [tower, tower]);
    town(map, p(10, 45), [], [tower]);
    const near = connect(emptyRail(), [p(10, 25), p(10, 10)]);
    const result = plan(map, connect(near, [p(10, 25), p(10, 45)]));
    expect([...result.lineRiders.values()]).toEqual([800, 200]);
    expect(result.railSections.get(1)?.[0]).toEqual({
      seats: 800,
      riders: 800,
      denied: 200,
      rerouted: 200,
    });
  });

  test("乗れなかった人は道路でバスと車に分かれ、渋滞にも入る", () => {
    const street = (homes: number) => {
      const map = blank();
      station(map, p(10, 10), p(10, 30));
      for (let z = 2; z <= 36; z++) map[z][9] = T.ROAD;
      for (let i = 0; i < homes; i++) map[4 + i][8] = big;
      for (let z = 30; z < 34; z++) map[z][8] = tower;
      return plan(map, connect(emptyRail(), [p(10, 10), p(10, 30)]));
    };
    const some = street(5);
    expect([some.railRiders, some.riders, some.commuters]).toEqual([800, 200, 1250]);
    expect(some.railSections.get(1)?.[0]).toEqual({
      seats: 800,
      riders: 800,
      denied: 450,
      rerouted: 450,
    });
    expect(some.levels[id(9, 20)]).toBe(1);
    expect(street(8).levels[id(9, 20)]).toBeGreaterThan(1);
  });

  /** [人数, 職場, 区間] の組で応募したときに決まる人数。 */
  function share(groups: [number, number, number[]][], jobs: number[], places: number[]) {
    const choices = groups.map(([people, job, sections], home): Choice => {
      return { home, people, job, refused: -1, train: { job, time: 0, rides: [], sections } };
    });
    return allot(choices, (job) => jobs[job], places).taken;
  }

  test("区間の席は人数の比で、いちばん厳しい枠に合わせて分ける", () => {
    expect(
      share(
        [
          [600, 0, [0]],
          [400, 0, [0]],
        ],
        [9999],
        [800],
      ),
    ).toEqual([480, 320]);
    const three = (a: number, b: number, c: number): [number, number, number[]][] => [
      [a, 0, [0, 1]],
      [b, 1, [0]],
      [c, 0, [1]],
    ];
    expect(share(three(600, 600, 1000), [9999, 9999], [800, 800])).toEqual([300, 400, 500]);
    // 次の回で、余った100席を A–B だけの人が使う。
    expect(share([[200, 1, [0]]], [9999, 9999], [100, 0])).toEqual([100]);
    // 求人の方が厳しければ、そちらに合わせる。
    expect(
      share(
        [
          [500, 0, [0]],
          [500, 0, [0]],
        ],
        [100],
        [800],
      ),
    ).toEqual([50, 50]);
    // 席の足りる区間だけを使い、求人も余る人は対象にしない。
    expect(
      share(
        [
          [900, 0, [0]],
          [10, 1, [1]],
        ],
        [9999, 9999],
        [800, 800],
      ),
    ).toEqual([800, 10]);
  });

  test("求人で分けたあとに席が足りるなら、端数も求人だけの分け方と同じにする", () => {
    const groups = [1, 1, 1].map((n): [number, number, number[]] => [n, 0, [0]]);
    expect(share(groups, [2], [2])).toEqual(share(groups, [2], [9999]));
    expect(share(groups, [2], [1])).toEqual([1, 0, 0]);
  });

  test("端数は小数の大きい順、同じなら道路の番号順に渡し、枠を超えない", () => {
    const ones = (...people: number[]) =>
      people.map((n): [number, number, number[]] => [n, 0, [0]]);
    expect(share(ones(1, 1, 1), [9], [2])).toEqual([1, 1, 0]);
    expect(share(ones(1, 5, 4), [99], [8])).toEqual([1, 4, 3]);
    const random = mulberry32(7);
    const int = (n: number) => Math.floor(random() * n);
    for (let i = 0; i < 300; i++) {
      const groups = Array.from({ length: 1 + int(8) }, (): [number, number, number[]] => {
        const from = int(4);
        const to = from + 1 + int(4 - from);
        return [1 + int(300), int(3), [0, 1, 2, 3].slice(from, to)];
      });
      const jobs = [int(600) + 1, int(600) + 1, int(600) + 1];
      const places = Array.from({ length: 4 }, () => 1 + int(500));
      const taken = share(groups, jobs, places);
      const load = (hit: (g: (typeof groups)[number]) => boolean, all = false) =>
        sum(groups.map((g, k) => (hit(g) ? (all ? g[0] : taken[k]) : 0)));
      const tight = places.map((seats, at) => {
        const uses = (g: (typeof groups)[number]) => g[2].includes(at);
        expect(load(uses)).toBeLessThanOrEqual(Math.max(seats, 0));
        return load(uses, true) > seats && load(uses) === seats;
      });
      const filled = jobs.map((open, at) => {
        const uses = (g: (typeof groups)[number]) => g[1] === at;
        expect(load(uses)).toBeLessThanOrEqual(open);
        return load(uses, true) > open && load(uses) === open;
      });
      // 全員が決まらない回には、必ずどこかの枠が埋まる。繰り返しが止まらなくなるのを防ぐ。
      if (sum(taken) < sum(groups.map(([people]) => people)))
        expect([...tight, ...filled]).toContain(true);
    }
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
    // 残りの200人は、道路が空いていれば車で通えた。
    expect([result.commuters, result.railRiders]).toEqual([800, 800]);
    expect(result.states[id(2, 9)]).toBe(S.JAMMED);
  });
});

describe("都市への反映", () => {
  /** 道路と駅と路線を、乱数で敷いた街。 */
  function scattered(seed: number, dense = false) {
    const random = mulberry32(seed);
    const pick = [T.EMPTY, T.ROAD, T.ROAD, T.ROAD, T.LOCAL_ROAD, 1, 2, 3, 4, 11, 21, 31, 32, 33];
    if (dense) pick.push(T.RESIDENTIAL_L4, T.RESIDENTIAL_L4, T.OFFICE_L4);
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
    let transfers = 0;
    let denied = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const { map, rail } = scattered(seed, seed > 20);
      const before = structuredClone({ map, rail });
      const result = planCommute({ map, rail });
      checkTotals(result, rail);
      trains += result.railRiders;
      transfers += result.transferRiders;
      denied += sum([...result.railSections.values()].flat().map((way) => way.denied));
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
      expect(again.railSections).toEqual(result.railSections);
      expect(again.states).toEqual(result.states);
      expect({ map, rail }).toEqual(before);
      // 路線がなければ、駅があっても鉄道なしと同じ。
      const none = planCommute({ map, rail: emptyRail() });
      expect(none).toEqual(planCommute({ map }));
    }
    expect(trains).toBeGreaterThan(0);
    expect(transfers).toBeGreaterThan(0);
    expect(denied).toBeGreaterThan(0);
  }, 30_000);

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
    expect(saved).not.toMatch(/railRiders|lineRiders|railSections|transferRiders/);
    expect(City.load()?.commute()).toEqual(city.commute());
  });

  test("乗換駅を焼失すると通えず、駅を建て直しても線路は戻らない", () => {
    const { map } = twoTowns();
    station(map, p(10, 30));
    const first = connect(emptyRail(), [p(10, 5), p(10, 30)]);
    const city = town();
    city.engine.state.map = map;
    city.engine.rail = connect(first, [p(10, 30), p(10, 55)]);
    expect(city.commute().transferRiders).toBe(25);
    city.engine.state.settings.disastersEnabled = true;
    city.engine.state.fireMap[30][10] = 11;
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    city.tick();
    expect(city.engine.state.map[30][10]).toBe(T.EMPTY);
    station(city.engine.state.map, p(10, 30));
    const { railRiders, railSections } = city.commute();
    expect([railRiders, railSections.size]).toEqual([0, 0]);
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

import { describe, expect, test } from "vite-plus/test";
import type { Commute } from "./commute";
import { RAIL_MODEL } from "./constants";
import type { RailLine, RailTrack } from "./rail";
import {
  busiest,
  CROWDING,
  crowding,
  crowdRate,
  deniedRiders,
  deniedText,
  sectionUsage,
  usageText,
} from "./rail-usage";

const use = (riders: number, denied = 0, rerouted = 0, seats = 800) => ({
  seats,
  riders,
  denied,
  rerouted,
});

describe("混み具合", () => {
  test.each([
    [0, 0, 0],
    [639, 79, 0],
    [640, 80, 1],
    [799, 99, 1],
    [800, 100, 2],
  ])("%i人は %i%% で、段階は %i", (riders, rate, level) => {
    expect([crowdRate(use(riders)), crowding(use(riders))]).toEqual([rate, level]);
  });

  test.each([
    [1200, 959, 79, 0],
    [1200, 960, 80, 1],
    [1200, 1199, 99, 1],
    [1200, 1200, 100, 2],
    [1600, 1279, 79, 0],
    [1600, 1280, 80, 1],
    [1600, 1599, 99, 1],
    [1600, 1600, 100, 2],
  ])("定員%iでは、%i人が %i%% で段階 %i", (seats, riders, rate, level) => {
    const section = use(riders, 0, 0, seats);
    expect([crowdRate(section), crowding(section)]).toEqual([rate, level]);
  });

  test("満員の手前は、100%とも満員とも書かない", () => {
    expect(usageText(use(799))).toBe("799 / 800人（99%）混雑");
    expect(usageText(use(800))).toBe("800 / 800人（100%）満員");
  });

  test("混雑の色は、路線の色と重ならない", () => {
    const lines = new Set(RAIL_MODEL.colors);
    for (const { color } of CROWDING) expect(lines.has(color)).toBe(false);
  });

  test("乗れなかった人の行き先を、0人の分を省いて書く", () => {
    expect(deniedText(use(800))).toBe("乗れなかった人はいません");
    expect(deniedText(use(800, 200, 150))).toBe(
      "希望した200人が乗れず、150人は別の経路か職場で通勤、50人は通勤できませんでした",
    );
    expect(deniedText(use(800, 200, 200))).toBe(
      "希望した200人が乗れず、200人は別の経路か職場で通勤",
    );
    expect(deniedText(use(800, 200))).toBe("希望した200人が乗れず、200人は通勤できませんでした");
  });
});

test("線路の敷かれた向きによらず、停車順の向きで示す", () => {
  const [a, b, c] = [5, 20, 35].map((z) => ({ x: 10, z }));
  const tracks: RailTrack[] = [
    { id: 1, from: a, to: b, via: [], path: [a, b] },
    { id: 2, from: c, to: b, via: [], path: [c, b] },
  ];
  const line: RailLine = {
    id: 1,
    name: "",
    color: "",
    stops: [a, b, c],
    tracks: [1, 2],
    service: 0,
  };
  const railSections: Commute["railSections"] = new Map([
    [1, [use(300), use(10)]],
    [2, [use(20), use(800, 40, 5)]],
  ]);
  const commute = { railSections } as Commute;
  expect(sectionUsage(tracks[0], a, commute)?.map(({ riders }) => riders)).toEqual([300, 10]);
  expect(sectionUsage(tracks[1], b, commute)?.map(({ riders }) => riders)).toEqual([800, 20]);
  expect(sectionUsage({ from: a, id: null }, a, commute)).toBeNull();
  expect(busiest(line, { tracks }, commute)).toMatchObject({ from: 2, to: 3 });
  expect(deniedRiders(commute)).toBe(40);
  railSections.set(2, [use(800), use(0)]);
  expect(busiest(line, { tracks }, commute)).toMatchObject({ from: 3, to: 2 });
  railSections.clear();
  expect(busiest(line, { tracks }, commute)).toBeNull();
});

import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import { City } from "../../../src/city";
import { createFixture, crowdedLine, openCity } from "../cities";
import { record } from "./log";

let full = false;
class FakeStorage {
  kept = new Map<string, string>();
  getItem(key: string) {
    return this.kept.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (full) throw new Error("容量不足");
    this.kept.set(key, value);
  }
}
let probe: (typeof import("./probe"))["probe"];

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubGlobal("Storage", FakeStorage);
  vi.stubGlobal("localStorage", new FakeStorage());
  vi.stubGlobal("window", { requestAnimationFrame: () => 0 });
  const module = await import("./probe");
  module.install();
  probe = module.probe;
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("保存に失敗した回数だけを数え、ゲームには失敗をそのまま返す", async () => {
  const city = new City(true, "small");
  const entries = await record(async () => {
    expect(city.save()).toBe(true);
    expect(probe.unsaved).toBe(0);
    full = true;
    expect(city.save()).toBe(false);
    full = false;
  });
  expect(probe.unsaved).toBe(1);
  expect(entries.filter(({ name }) => name === "save")).toHaveLength(2);
});

test("試算の通勤者を、運行規模ごとに控える", () => {
  const city = openCity(createFixture({ id: "dense-64", kind: "dense", size: "small" }).saved);
  const { rail } = city.engine;
  const crowded = crowdedLine(rail, (changed) => city.commute(changed));
  const line = rail.lines.find(({ id }) => id === crowded?.line);
  if (!crowded || !line) throw new Error("乗り残しの出る路線がありません");
  const counts = [1, 2].map((service) => {
    const { commute } = city.tryService(line, service);
    expect(probe.tried).toBe(commute.commuters);
    return probe.tried;
  });
  expect(counts[0]).toBe(crowded.commuters[1]);
  expect(counts[0]).not.toBe(crowded.commuters[0]);
});

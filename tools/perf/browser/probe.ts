// ゲームの処理を外側から包み、名前と時間を残す。src/ は変えない。
import { City } from "../../../src/city";
import { mulberry32, type RNG } from "../../../src/rng";
import { Traffic } from "../../../src/traffic";
import { World } from "../../../src/world";
import { MONTH_SEED, withRandom } from "../cities";
import { log, timed, type Entry } from "./log";

export const probe: {
  city: City | null;
  world: World | null;
  /** 月次処理の間だけ使う乱数列。Three.js も Math.random を使うため、描画中は替えない。 */
  random: RNG | null;
  /** 画面の時計を進める速さ（ms／コマ）。月替わりを待つ時間を短くする。 */
  skip: number;
} = { city: null, world: null, random: null, skip: 0 };

/** 元の処理を run として渡し、その前後に手を加える。 */
function around(
  target: object,
  key: string,
  change: (run: () => unknown, self: unknown) => unknown,
): void {
  const plain: unknown = Reflect.get(target, key);
  if (typeof plain !== "function") throw new Error(`${key}がありません`);
  Reflect.set(target, key, function (this: unknown, ...args: unknown[]): unknown {
    return change(() => Reflect.apply(plain, this, args), this);
  });
}
const wrap = (target: object, key: string, name: string) =>
  around(target, key, (run) => timed(name, run));

export const monthStream = () => mulberry32(MONTH_SEED);

/** ゲーム本体（play.ts）を読み込む前に一度だけ呼ぶ。 */
export function install(): void {
  wrap(World.prototype, "rebuild", "rebuild");
  wrap(World.prototype, "rails", "rails");
  wrap(World.prototype, "draw", "draw");
  wrap(Traffic.prototype, "rebuild", "traffic");
  wrap(City.prototype, "save", "save");
  wrap(City.prototype, "tryService", "tryService");
  wrap(City.prototype, "setService", "setService");
  wrap(Storage.prototype, "setItem", "setItem");
  wrap(Storage.prototype, "getItem", "getItem");

  const load = City.load.bind(City);
  City.load = () => (probe.city = timed("load", load));

  wrap(City.prototype, "tick", "tick");
  around(City.prototype, "tick", (run) => (probe.random ? withRandom(probe.random, run) : run()));

  wrap(World.prototype, "reset", "reset");
  let baked = false;
  around(World.prototype, "reset", (run, self) => {
    if (!(self instanceof World)) throw new Error("World がありません");
    probe.world = self;
    if (!baked) {
      // 描画データを作る Batch は公開されていないため、実物から型をたどる。
      const batch: unknown = Reflect.get(self, "blocks");
      const prototype =
        typeof batch === "object" && batch !== null ? Reflect.getPrototypeOf(batch) : null;
      if (!prototype) throw new Error("Batch がありません");
      wrap(prototype, "bake", "bake");
      baked = true;
    }
    return run();
  });

  // ゲームが予約したコマだけを測る。nextFrame は包む前の関数を使う。
  let ahead = 0;
  window.requestAnimationFrame = (callback) =>
    nativeFrame((now) => {
      ahead += probe.skip;
      timed("frame", () => callback(now + ahead));
    });
}

const nativeFrame = window.requestAnimationFrame.bind(window);
export const nextFrame = () =>
  new Promise<number>((resolve) => nativeFrame(() => resolve(performance.now())));

/** 指定した名前の合計時間。 */
export const total = (entries: readonly Entry[], name: string) =>
  entries.reduce((sum, entry) => sum + (entry.name === name ? entry.ms : 0), 0);
export const times = (entries: readonly Entry[], name: string) =>
  entries.filter((entry) => entry.name === name).length;

/** これまでの記録を消し、run の間の記録だけを返す。 */
export async function record(run: () => Promise<void>): Promise<Entry[]> {
  log.length = 0;
  await run();
  return [...log];
}

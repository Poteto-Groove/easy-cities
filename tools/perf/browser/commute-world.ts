// 計測用ビルドでだけ、src/world.ts の "./commute" をこのファイルに替える。
import { planCommute as plain } from "../../../src/commute";
import { timed } from "./log";

export * from "../../../src/commute";
export const planCommute: typeof plain = (site) => timed("commute@world", () => plain(site));

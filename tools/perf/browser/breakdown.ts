// 記録から内訳を求める。画面に依存しない。
import type { Entry } from "./log";

export type Sample = Record<string, number>;

/** 指定した名前の合計時間。 */
export const total = (entries: readonly Entry[], name: string) =>
  entries.reduce((sum, entry) => sum + (entry.name === name ? entry.ms : 0), 0);
export const times = (entries: readonly Entry[], name: string) =>
  entries.filter((entry) => entry.name === name).length;

const end = ({ start, ms }: Entry) => start + ms;
const inside = (entries: readonly Entry[], outer: Entry) =>
  entries.filter((entry) => entry.start >= outer.start && end(entry) <= end(outer));

function one(entries: readonly Entry[], name: string): Entry {
  const [found, ...others] = entries.filter((entry) => entry.name === name);
  if (!found || others.length) throw new Error(`${name}が1回ではありません`);
  return found;
}

export const REBUILD_NOTES = { "建物・地形の走査ほか": "上の4つを除いた残り" };
/** 路線パネルの描き直しなど、rebuild の外で走る同じ名前の処理は含めない。 */
export function rebuildParts(entries: readonly Entry[]): Sample {
  const rebuild = one(entries, "rebuild");
  const own = inside(entries, rebuild);
  // 測り方が壊れて0になったまま、結果を残さない。
  one(own, "commute@world");
  if (!times(own, "bake")) throw new Error("描画データの作成を測れていません");
  const parts = {
    "　　通勤計算（画面用）": total(own, "commute@world"),
    "　　交通": total(own, "traffic"),
    "　　線路": total(own, "rails"),
    "　　描画データの作成": total(own, "bake"),
  };
  const rest = rebuild.ms - Object.values(parts).reduce((a, b) => a + b, 0);
  return { "　World.rebuild()": rebuild.ms, ...parts, "　　建物・地形の走査ほか": rest };
}

/** at 以降で最初のゲームのコマと、その次のコマ。 */
function framesFrom(entries: readonly Entry[], at: number): [Entry, Entry] {
  const [first, second] = entries.filter(({ name, start }) => name === "frame" && start >= at);
  if (!first || !second) throw new Error("結果を反映したコマを測れていません");
  return [first, second];
}

/** 操作の開始から、結果を反映した描画を終えた次のコマの開始まで。draw は反映した1回だけ。 */
export function reaction(entries: readonly Entry[], start: number, handled: number) {
  const [first, next] = framesFrom(entries, handled);
  return { shown: next.start - start, draw: one(inside(entries, first), "draw").ms };
}

/** 月替わりのあったコマの内訳。停止は、そのコマの開始から次のコマの開始まで。 */
export function monthParts(entries: readonly Entry[]): Sample {
  const tick = one(entries, "tick");
  const frame = entries.find((e) => e.name === "frame" && inside([tick], e).length);
  if (!frame) throw new Error("月替わりのコマがありません");
  const [, next] = framesFrom(entries, frame.start);
  const own = inside(entries, frame);
  const saved = total(own, "save");
  const draw = one(own, "draw").ms;
  const rebuild = rebuildParts(own);
  return {
    月替わりの停止: next.start - frame.start,
    "　月次処理": tick.ms,
    "　　通勤計算（月次用）": total(own, "commute@city"),
    ...rebuild,
    ...(saved ? { "　自動保存": saved, "　　ブラウザへの書込": total(own, "setItem") } : {}),
    "　描画命令": draw,
    "　HUDほか": frame.ms - tick.ms - total(own, "rebuild") - saved - draw,
  };
}

import type { City } from "./city";
import type { MapSize } from "./constants";
import { monthText } from "./inventory-view";

/** 大きな街でも1MBに届かない。大きすぎるファイルで画面を止めないよう、読む前に断る。 */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const FILE_FAULTS = {
  newer:
    "新しい版のゲームで作られたファイルです。ページを再読み込みして、もう一度お試しください。今の街は変わっていません。",
  broken:
    "Easy Cities 3D のセーブファイルとして読めませんでした。ファイルが壊れているか、別のファイルです。今の街は変わっていません。",
};
const SIZES: Record<MapSize, string> = {
  small: "小 64 × 64",
  medium: "中 128 × 128",
  large: "大 256 × 256",
};
const fmt = (n: number) => Math.round(n).toLocaleString("ja-JP");

/** 書き出すファイルの名前。ゲーム内の年月を入れて、並べたときに順番が分かるようにする。 */
export function fileName(month: number): string {
  const [year, current] = monthText(month).match(/\d+/g) ?? [];
  return `easy-cities-3d-${year}-${current.padStart(2, "0")}.json`;
}

/** 今の街と、替える先の街を見比べる表の行。 */
export function compareCities(current: City, next: City): [string, string, string][] {
  const [a, b] = [current, next].map(({ engine: { state } }) => [
    `${fmt(state.population)}人`,
    `¥${fmt(state.money)}`,
    monthText(state.month),
    SIZES[state.settings.mapSize],
  ]);
  return ["人口", "資金", "年月", "地図"].map((label, i) => [label, a[i], b[i]]);
}

/** 文字列をファイルとして保存させる。 */
export function download(text: string, name: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // 保存が始まる前に消すと、空のファイルになるブラウザがある。
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

import type { City } from "./city";
import { monthText } from "./inventory-view";

/** 大きな街でも1MBに届かない。大きすぎるファイルで画面を止めないよう、読む前に断る。 */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const FILE_FAULTS = {
  newer:
    "新しい版のゲームで作られたファイルです。ページを再読み込みして、もう一度お試しください。今の街は変わっていません。",
  broken:
    "Easy Cities 3D のセーブファイルとして読めませんでした。ファイルが壊れているか、別のファイルです。今の街は変わっていません。",
};
const SIZES: Record<number, string> = {
  64: "小 64 × 64",
  128: "中 128 × 128",
  256: "大 256 × 256",
};
const fmt = (n: number) => Math.round(n).toLocaleString("ja-JP");

/** 書き出すファイルの名前。ゲーム内の年月を入れて、並べたときに順番が分かるようにする。 */
export function fileName(month: number): string {
  const [year, current] = monthText(month).match(/\d+/g) ?? [];
  return `easy-cities-3d-${year}-${current.padStart(2, "0")}.json`;
}

type Overview = { population: number; money: number; month: number; mapSize: number };
export const overviewOf = ({ engine: { state } }: City): Overview => ({
  population: state.population,
  money: state.money,
  month: state.month,
  mapSize: state.gridSize,
});
/** 2つの街を見比べる表の行。クラウドの街は、中身を受け取る前に概要だけで並べる。 */
export function compareOverviews(current: Overview, next: Overview): [string, string, string][] {
  const [a, b] = [current, next].map(({ population, money, month, mapSize }) => [
    `${fmt(population)}人`,
    `¥${fmt(money)}`,
    monthText(month),
    SIZES[mapSize],
  ]);
  return ["人口", "資金", "年月", "地図"].map((label, i) => [label, a[i], b[i]]);
}

/** 今の街と、替える先の街を見比べる表の行。 */
export const compareCities = (current: City, next: City) =>
  compareOverviews(overviewOf(current), overviewOf(next));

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

/** クラウドに送る街の圧縮と、受け取った街の検査。 */
import type { City } from "./city";
import { type Outline, readAll, type Upload } from "./cloud-api";
import { MAX_FILE_BYTES } from "./save-file";

/** 同期に要る機能が、このブラウザにあるか。 */
export const canPack = () =>
  typeof CompressionStream === "function" &&
  typeof DecompressionStream === "function" &&
  typeof crypto === "object" &&
  // 安全でない接続では、ブラウザが渡さない。
  (crypto.subtle as SubtleCrypto | undefined) !== undefined;

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 見比べる画面に出す概要。サーバーが受け付ける整数の範囲に収める。 */
export function outlineOf(city: City): Outline {
  const { population, money, month, gridSize } = city.engine.state;
  const fit = (value: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Math.round(value)));
  return {
    population: fit(population, 0, 1_000_000_000),
    money: fit(money, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
    month: fit(month, 0, 1_000_000),
    mapSize: gridSize,
  };
}

/** セーブファイルの内容を圧縮する。同じ街でも、日時が変われば hash は変わる。 */
export async function packSave(text: string): Promise<Omit<Upload, "outline">> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const body = new Uint8Array(await new Response(stream).arrayBuffer());
  return { body, hash: await sha256(body) };
}

/** 受け取った街を展開する。hash が違う、壊れている、展開後が5MBを超えるときは null。 */
export async function unpackSave(
  body: Uint8Array<ArrayBuffer>,
  hash: string,
): Promise<string | null> {
  try {
    if ((await sha256(body)) !== hash) return null;
    const stream = new Blob([body]).stream().pipeThrough(new DecompressionStream("gzip"));
    const bytes = await readAll(stream, MAX_FILE_BYTES);
    return bytes && new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export type Entry = { name: string; start: number; ms: number };

/** record の実行中だけ配列がある。計測器自身がメモリを使い続けないようにする。 */
let log: Entry[] | null = null;

export function timed<R>(name: string, run: () => R): R {
  if (!log) return run();
  const start = performance.now();
  try {
    return run();
  } finally {
    log?.push({ name, start, ms: performance.now() - start });
  }
}

/** run の間の記録だけを返す。失敗しても記録を止める。 */
export async function record(run: () => Promise<void>): Promise<Entry[]> {
  if (log) throw new Error("記録が重なっています");
  const entries: Entry[] = [];
  log = entries;
  try {
    await run();
  } finally {
    log = null;
  }
  return entries;
}

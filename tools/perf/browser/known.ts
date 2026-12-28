// 描画なしの計測結果にある照合値と比べる。run.mjs からも読むため、型以外の構文は使わない。

type Hashes = { start: string; end: string };

const cells = (line: string) =>
  line
    .split("|")
    .slice(1, -1)
    .map((cell) => cell.trim());

/** 結果の表から、都市ごとの開始時と12か月後の照合値を読む。 */
export function readHashes(report: string): Map<string, Hashes> {
  const lines = report.split(/\r?\n/);
  const row = (label: string, from = 0) =>
    lines.findIndex((line, i) => i >= from && cells(line)[0]?.startsWith(label));
  const starts = row("開始時の SHA-256");
  const ends = row("12か月後の SHA-256", starts);
  if (starts < 0 || ends < 0) throw new Error("描画なしの計測結果に照合値がありません");
  let top = starts;
  while (top > 0 && lines[top - 1]?.startsWith("|")) top--;
  const [ids, start, end] = [top, starts, ends].map((at) => cells(lines[at] ?? "").slice(1));
  const known = new Map<string, Hashes>();
  ids?.forEach((id, i) => {
    const pair = { start: start?.[i] ?? "", end: end?.[i] ?? "" };
    if (![pair.start, pair.end].every((hash) => /^[0-9a-f]{16}$/.test(hash)))
      throw new Error(`${id}の照合値を読めません`);
    known.set(id, pair);
  });
  return known;
}

/** 都市と時点の組で比べる。違えば、期待した値と実際の値を示して失敗する。 */
export function verify(
  known: ReadonlyMap<string, Hashes>,
  result: { id: string; startHash: string; endHash: string },
): void {
  const { id, startHash, endHash } = result;
  const expected = known.get(id);
  if (!expected) throw new Error(`${id}の照合値が、描画なしの計測結果にありません`);
  const wrong = (
    [
      ["開始時", expected.start, startHash],
      ["12か月後", expected.end, endHash],
    ] as const
  ).filter(([, want, got]) => got.slice(0, 16) !== want);
  if (wrong.length)
    throw new Error(
      `${id}が描画なしの計測と違います。${wrong
        .map(([when, want, got]) => `${when}：期待 ${want}、実際 ${got.slice(0, 16)}`)
        .join("／")}`,
    );
}

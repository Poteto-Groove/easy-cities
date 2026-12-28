// 使い方：node tools/perf/run.mjs [--only dense-256] [--out 結果.md] [--cities 都市の保存先]
// 1都市ずつ新しいプロセスで測る。並べて動かすと値がぶれるため、必ず順番に行う。
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const self = fileURLToPath(import.meta.url);
const here = fileURLToPath(new URL(".", import.meta.url));
const root = join(here, "../..");
const option = (name) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? null : (process.argv[at + 1] ?? null);
};

const child = option("--child");
if (child) {
  const { measure } = await import(pathToFileURL(join(here, "dist/measure.js")).href);
  // ゲーム側の開発用ログは、結果の出力に混ぜない。
  console.log = () => {};
  process.stdout.write(JSON.stringify(await measure(child)));
} else main();

function main() {
  // 測っている間に変わらないよう、使った版は始める前に控える。
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  // 結果の表そのものは測る処理に影響しないため、除いて調べる。
  const changed = git("status", "--porcelain", "--", "src", "tools/perf", ":!tools/perf/results");
  const revision = `${git("rev-parse", "HEAD")}${changed ? "（src か tools/perf に未コミットの変更あり）" : ""}`;
  const vite = join(root, "node_modules/vite/bin/vite.js");
  execFileSync(process.execPath, [vite, "build", "--config", join(here, "vite.config.ts")], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  });
  const ids = ["initial", "dense"].flatMap((kind) => [64, 128, 256].map((n) => `${kind}-${n}`));
  const only = option("--only");
  const results = ids
    .filter((id) => !only || id === only)
    .map((id) => {
      process.stderr.write(`${id}\n`);
      const text = execFileSync(process.execPath, [self, "--child", id], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "inherit"],
      });
      return JSON.parse(text);
    });
  if (!results.length) throw new Error(`${only}という都市はありません`);

  const cities = option("--cities");
  if (cities) {
    mkdirSync(resolve(cities), { recursive: true });
    for (const { id, saved } of results) writeFileSync(join(resolve(cities), `${id}.json`), saved);
  }
  const report = markdown(results, revision);
  const out = option("--out");
  if (out) writeFileSync(resolve(out), report);
  else process.stdout.write(report);
}

function markdown(results, revision) {
  const ms = (value) => (value === null ? "—" : value < 0.1 ? value.toFixed(3) : value.toFixed(1));
  const int = (value) => value.toLocaleString("ja-JP");
  const table = (head, rows) =>
    [
      head,
      head.map((name, i) => (i && !["値", "備考", "駅間と方向"].includes(name) ? "---:" : "---")),
      ...rows,
    ]
      .map((cells) => `| ${cells.join(" | ")} |`)
      .join("\n");
  const labels = {
    month: "開始時の月",
    money: "資金（円）",
    tax: "税率（%）",
    budget: "公共予算（%）",
    disasters: "災害",
    autoStreets: "細街路の自動生成",
    homes: "住宅（マス）",
    workplaces: "職場（マス）",
    population: "人口",
    jobs: "求人",
    roads: "幹線（マス）",
    streets: "細街路（マス）",
    stations: "駅",
    lines: "路線",
    sections: "区間",
    commuters: "通勤者",
    railRiders: "鉄道の利用者",
    transferRiders: "乗換の利用者",
    denied: "乗り残し（延べ）",
  };
  const show = (value) => (typeof value === "boolean" ? (value ? "あり" : "なし") : int(value));
  const parts = [
    "# ⑤-1A 描画なしの計測結果",
    "`node tools/perf/run.mjs --out <このファイル>` の出力。手で書き換えない。読み方と測れない項目は [README](../README.md) を参照。",
    "## 環境",
    table(
      ["項目", "値"],
      [
        ["計測日時", new Date().toISOString()],
        ["コミット", revision],
        ["OS", `${os.version()} ${os.release()}`],
        ["CPU", `${os.cpus()[0].model.trim()}（${os.cpus().length}スレッド）`],
        ["メモリ", `${Math.round(os.totalmem() / 1024 ** 3)}GB`],
        ["実行環境", `Node ${process.version}（V8 ${process.versions.v8}）`],
      ],
    ),
    "## 都市の条件",
    table(
      ["項目", ...results.map((r) => r.id)],
      [
        ...Object.keys(labels).map((key) => [
          labels[key],
          ...results.map((r) => show(r.facts[key])),
        ]),
        ["保存データ（UTF-8 バイト）", ...results.map((r) => int(r.bytes))],
        ["保存データ（文字）", ...results.map((r) => int(r.characters))],
      ],
    ),
    "## 12か月後と照合値",
    table(
      ["項目", ...results.map((r) => r.id)],
      [
        ...["month", "population", "jobs", "money", "streets", "commuters", "denied"].map((key) => [
          key === "month" ? "月" : labels[key],
          ...results.map((r) => show(r.end[key])),
        ]),
        ["開始時の SHA-256（先頭16桁）", ...results.map((r) => r.startHash.slice(0, 16))],
        ["12か月後の SHA-256（先頭16桁）", ...results.map((r) => r.endHash.slice(0, 16))],
      ],
    ),
  ];
  const crowded = results.filter((r) => r.crowded);
  if (crowded.length)
    parts.push(
      "## 増発を試した路線",
      table(
        ["都市", "路線ID", "駅間と方向", "区間の乗り残し", "全市の乗り残し", "全市の通勤者"],
        crowded.map(({ id, crowded: c }) => [
          id,
          c.line,
          `駅${c.from} → 駅${c.to}`,
          int(c.denied),
          c.allDenied.map(int).join(" → "),
          c.commuters.map(int).join(" → "),
        ]),
      ),
    );
  parts.push("## 所要時間（ms）");
  for (const { id, rows } of results)
    parts.push(
      `### ${id}`,
      table(
        ["操作", "初回", "回数", "中央値", "p95", "最大", "備考"],
        rows.map((r) => [
          r.operation,
          ms(r.first),
          r.count,
          ms(r.median),
          ms(r.p95),
          ms(r.max),
          r.note,
        ]),
      ),
    );
  return `${parts.join("\n\n")}\n`;
}

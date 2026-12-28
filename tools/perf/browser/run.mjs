// 使い方：node tools/perf/browser/run.mjs [--out 結果.md]
// 計測用のページを作って配り、ブラウザから届いた結果を表にする。
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readHashes, verify } from "./known.ts";

// ゲームの開発サーバー（5173）と別のアドレスにし、普段のセーブに触れない。
const PORT = 5199;
const LIMIT = 4 * 1024 * 1024;
const here = fileURLToPath(new URL(".", import.meta.url));
const root = join(here, "../../..");
const dist = join(here, "dist");
const at = process.argv.indexOf("--out");
const out = at < 0 ? null : (process.argv[at + 1] ?? null);
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

// 測っている間に変わらないよう、使った版は始める前に控える。
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
// 結果の表そのものは測る処理に影響しないため、除いて調べる。
const changed = git("status", "--porcelain", "--", "src", "tools/perf", ":!tools/perf/results");
const revision = `${git("rev-parse", "HEAD")}${changed ? "（src か tools/perf に未コミットの変更あり）" : ""}`;

execFileSync(
  process.execPath,
  [join(root, "node_modules/vite/bin/vite.js"), "build", "--config", join(here, "vite.config.ts")],
  { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
);

// 都市が違えば比較にならないため、照合値がなければ計測も始めない。
const known = readHashes(readFileSync(join(here, "../results/headless.md"), "utf8"));
const results = [];
const origin = `http://127.0.0.1:${PORT}`;
const server = createServer((request, response) => {
  const { pathname } = new URL(request.url ?? "/", origin);
  if (request.method === "POST") {
    // 開いている別のサイトから、偽の結果を送られないようにする。
    if (request.headers.origin !== origin) return response.writeHead(403).end();
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > LIMIT) request.destroy();
      else chunks.push(chunk);
    });
    request.on("end", () => {
      response.end();
      receive(pathname, JSON.parse(Buffer.concat(chunks).toString("utf8")));
    });
    return;
  }
  const file = resolve(dist, `.${pathname === "/" ? "/index.html" : pathname}`);
  if (!file.startsWith(dist + sep)) return response.writeHead(404).end();
  try {
    const body = readFileSync(file);
    response.writeHead(200, {
      "content-type": `${types[extname(file)] ?? "application/octet-stream"}; charset=utf-8`,
      "cache-control": "no-store",
    });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(PORT, "127.0.0.1", () => console.log(`${origin}/ をブラウザで開く`));

function receive(path, data) {
  if (path === "/result") {
    try {
      verify(known, data);
    } catch (error) {
      return finish(1, `失敗：${error.message}`);
    }
    results.push(data);
    console.log(`${data.id} 完了`);
  } else if (path === "/error") finish(1, `失敗：${data}`);
  else if (path === "/done") {
    const report = markdown(results);
    if (out) writeFileSync(resolve(out), report);
    else process.stdout.write(report);
    finish(0, "計測が終わりました");
  }
}
function finish(code, text) {
  console.log(text);
  process.exitCode = code;
  server.close();
  server.closeAllConnections();
}

function markdown(list) {
  const ms = (value) => (value === null ? "—" : value < 0.1 ? value.toFixed(3) : value.toFixed(1));
  const int = (value) => value.toLocaleString("ja-JP");
  const table = (head, rows, left = 1) =>
    [head, head.map((name, i) => (i < left || name === "備考" ? "---" : "---:")), ...rows]
      .map((cells) => `| ${cells.join(" | ")} |`)
      .join("\n");
  const { environment: env, plan } = list[0];
  const parts = [
    "# ⑤-1B ブラウザの計測結果",
    "`node tools/perf/browser/run.mjs --out <このファイル>` の出力。手で書き換えない。読み方と測れない項目は [README](../README.md) を参照。",
    ...(plan.samples < 20 ? ["**動作確認用の少ない回数で測った値。比較に使わない。**"] : []),
    "## 環境",
    table(
      ["項目", "値"],
      [
        ["計測日時", new Date().toISOString()],
        ["コミット", revision],
        ["OS", `${os.version()} ${os.release()}`],
        ["CPU", `${os.cpus()[0].model.trim()}（${os.cpus().length}スレッド）`],
        ["メモリ", `${Math.round(os.totalmem() / 1024 ** 3)}GB`],
        ["GPU", env.gpu],
        ["ブラウザ", env.browser],
        ["画面", env.screen],
        ["描画解像度", env.canvas],
        ["表示", "昼夜は自動、影あり、レイヤーは通常"],
      ],
      2,
    ),
    "## 都市の照合",
    "開始時と12か月後の都市を、[描画なしの計測](headless.md)の照合値と、都市と時点の組で比べた。12か月後は、4倍速と等速の両方で確かめる。1つでも違えば計測が失敗し、この表は作られない。",
    table(
      ["都市", "人口", "路線", "開始時", "12か月後"],
      list.map((r) => [r.id, int(r.facts.population), r.facts.lines, "一致", "一致"]),
    ),
    "## 所要時間（ms）",
  ];
  for (const { id, sections } of list) {
    parts.push(`### ${id}`);
    for (const { title, rows } of sections)
      parts.push(
        `#### ${title}`,
        table(
          ["項目", "初回", "回数", "中央値", "p95", "最大", "備考"],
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
  }
  parts.push("## コマの間隔（ms）");
  for (const { id, frames, agents } of list)
    parts.push(
      `### ${id} のコマ`,
      `車と人 ${int(agents)}。描画呼出と三角形は、最後のコマの値。`,
      table(
        ["場面", "コマ数", "中央値", "p95", "最大", "50ms超", "描画呼出", "三角形"],
        frames.map((f) => [
          f.view,
          int(f.count),
          ms(f.median),
          ms(f.p95),
          ms(f.max),
          int(f.slow),
          int(f.calls),
          int(f.triangles),
        ]),
      ),
    );
  parts.push(
    "## メモリ",
    table(
      ["都市", "時点", "JSヒープ（MB）", "ジオメトリ", "テクスチャ"],
      list.flatMap(({ id, heap }) =>
        heap.map((h) => [
          id,
          h.moment,
          h.heap === null ? "未計測" : (h.heap / 1024 ** 2).toFixed(1),
          h.geometries,
          h.textures,
        ]),
      ),
      2,
    ),
  );
  return `${parts.join("\n\n")}\n`;
}

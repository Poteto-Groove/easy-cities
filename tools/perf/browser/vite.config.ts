import { defineConfig } from "vite-plus";

const HERE = "tools/perf/browser";

// 計測専用。通常のビルドには含めない。run.mjs がリポジトリ直下で実行する。
export default defineConfig({
  root: HERE,
  publicDir: false,
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "esnext",
    reportCompressedSize: false,
    chunkSizeWarningLimit: 2000,
  },
  plugins: [
    {
      // 月次処理と画面の更新は同じ関数で通勤を計算する。呼び出し元ごとに分けて測る。
      name: "split-commute",
      enforce: "pre",
      resolveId(source, importer) {
        const from = importer?.replaceAll("\\", "/");
        if (source !== "./commute" || !from) return null;
        const caller = ["world", "city"].find((name) => from.endsWith(`/src/${name}.ts`));
        return caller
          ? this.resolve(
              `./commute-${caller}`,
              `${from.slice(0, from.lastIndexOf("/src/"))}/${HERE}/main.ts`,
            )
          : null;
      },
    },
  ],
});

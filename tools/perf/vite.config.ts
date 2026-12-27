import { defineConfig } from "vite-plus";

// 計測専用。通常のビルドには含めない。run.mjs がリポジトリ直下で実行する。
export default defineConfig({
  publicDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: "tools/perf/measure.ts",
    outDir: "tools/perf/dist",
    target: "esnext",
    reportCompressedSize: false,
  },
});

import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: { ignorePatterns: ["server/**"], options: { typeAware: true, typeCheck: true } },
  test: { exclude: ["**/node_modules/**", "**/.git/**", "server/**"] },
  base: "/",
  plugins: [
    {
      name: "easy-cities-distribution",
      apply: "build",
      async generateBundle() {
        // 未確認の public/models/ を配布せず、許諾文は配布物にも同梱する。
        for (const path of [
          "public/logo.svg",
          "public/CNAME",
          "public/.well-known/discord",
          "LICENSE.txt",
          "LICENSE-ASSETS.txt",
          "THIRD_PARTY_NOTICES.txt",
        ]) {
          this.emitFile({
            type: "asset",
            fileName: path.replace(/^public\//, ""),
            source: await this.fs.readFile(path),
          });
        }
      },
    },
  ],
  server: {
    port: 5173,
    open: true,
  },
  build: {
    copyPublicDir: false,
    outDir: "dist",
    sourcemap: false,
    target: "esnext",
    reportCompressedSize: false,
    rollupOptions: {
      // 案内ページは /about のように、拡張子なしで開ける。
      input: ["index.html", "about.html", "privacy.html", "terms.html"],
      output: {
        // ゲームだけの更新では Three.js のキャッシュを再利用する。
        advancedChunks: {
          groups: [
            { name: "three-core", test: /[/\\]three\.core\.js$/ },
            { name: "three-webgl", test: /[/\\]three\.module\.js$/ },
          ],
        },
      },
    },
  },
});

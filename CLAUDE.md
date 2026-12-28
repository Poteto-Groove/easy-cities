# CLAUDE.md

Easy Cities 3D は TypeScript と Three.js で作るブラウザ向け都市経営ゲーム。プレイヤーが交通網や主要な用途を決め、住宅街が自然に育つ様子を楽しめることを目指す。

## 作業を始める前に

1. ユーザーの `~/.claude/CLAUDE.md` を参照し、個人ルールを優先する。回答、計画、変更報告は日本語で簡潔に書く。
2. `git status -sb` と `git log -1 --oneline` で現在地を確認する。既存の差分や未追跡の素材を保護する。
3. [ロードマップ](docs/ROADMAP.md) で実装済みの範囲と担当を確認し、依頼に対応する作業票とコードを読む。資料の基準コミットから進んでいる場合は現行コードとテストで差を確認する。
4. 現状、問題、変更予定、検証方法を伝え、不明点を質問する。ユーザーが承認した範囲で実装する。作業票の掲載だけでは着手の承認にならない。

## 担当と読む資料

Claude は設計、作業票、実装、テスト、資料、PRを主導する。Codex CLI は PR ごとに独立したレビューを担当し、Claude が直接呼び出す。3Dモデルと確認用ビューアーは GPT（Codex）が制作し、Claude は必要なモデルの依頼文を用意する。方向性、仕様の選択、Git操作、公開はユーザーが判断する。レビューだけを依頼されたときはファイルを変更せず、影響、再現条件、根拠となるファイルと行、足りない検証を重要度順に伝える。

| 依頼 | 最初に読む資料 | コードの入口 |
| --- | --- | --- |
| ゲーム全体・UI | [設計方針](docs/GAME_DESIGN.md)、[構成と更新順](docs/ARCHITECTURE.md) | [play.ts](src/play.ts)、[play.css](src/play.css) |
| 都市成長・収支・セーブ | [シミュレーション](docs/SIMULATION.md) | [city.ts](src/city.ts)、[engine.ts](src/engine.ts)、[storage.ts](src/storage.ts) |
| 道路・公共交通 | [交通仕様](docs/TRANSPORT.md)、[03 道路](docs/tasks/03-road-system.md) | [traffic.ts](src/traffic.ts)、[world.ts](src/world.ts)、[constants.ts](src/constants.ts) |
| モデルの連携・レビュー | [制作ガイド](docs/MODELS.md)、[01 試作](docs/tasks/01-model-assets.md)、[02 ビューアー](docs/tasks/02-model-viewer.md) | [models.ts](src/models.ts)、[world.ts](src/world.ts) |

旧2D版の `docs/GAMEPLAY.md`、`IMPROVEMENT_PLAN.md` や `package.json` の旧名称・公開先は3D版の仕様判断に使わない。

## 実装で守ること

- TypeScript の strict を保ち、`any`、`@ts-ignore`、根拠のない非nullアサーションで問題を隠さない。依存追加や無関係な整形を行わない。
- 住民数と求人を分ける。自然発生するのは住宅のみ。商業・業務・工業は手動指定後に成長する。政策変更時は月次処理の順序と実績への影響も確認する。
- 保存仕様を変更する場合は旧データの扱いを先に合意する。旧3D版と2D版の保存を保護し、検証はテストデータで行う。
- 描画フレーム数で月次の結果を変えない。表示のための乱数で都市成長の乱数列を進めない。地図変更時は描画、経路、保存への反映を確認する。

## 実行と検証

リポジトリ直下で実行する。既存の `package-lock.json` に合わせて npm を使う。新規チェックアウト時は `npm ci` で準備する。

```nu
npm run dev
```

コード変更後は関連する回帰テストを整備し、以下を実行する。画面や入力を変更した場合はブラウザでも確認する。

```nu
npm test
npm run build
```

ビルドは型検査と Vite ビルドを含む。Windows で npm 経由の起動に失敗する場合は [直接実行の手順](docs/3D.md#検証) を参照する。報告では実行結果と未確認事項を分け、仕様変更があれば対応する資料も更新する。

## Git と公開

- 開発用の統合先は `dev/easy-cities-3d`。`main` への push で [Pages 配信](.github/workflows/deploy.yml) が起動する。ゲーム公開は保留中。開発ブランチのコードも外部から閲覧できる。
- commit、push、force push の前に `.gitignore` と対象差分を確認し、操作ごとにユーザーの承認範囲を守る。自動コミット禁止。コミットは日本語の Conventional Commits 形式を使う。
- 配布対象は `vite.config.ts` に明示する。未追跡の `public/models/` を一括追加しない。素材の出所と許諾を確認し、CC 対象は README に明記する。コードと独立素材の適用範囲は [README](README.md#ライセンス) を参照する。

## 更新のお知らせ

- 開発者向けの変更は [CHANGELOG.md](CHANGELOG.md) の未リリース欄に記録する。
- 遊び方が変わるときは [src/updates.ts](src/updates.ts) にも新しい順で追記する。「新機能」「改善」「不具合修正」から選び、何が変わったか、どこを操作するかを短く書く。内部実装やPR番号は載せない。
- 新しい配信ごとに固有の id を付ける。表記修正だけなら id を変えない。都市メニューから開いて NEW が消え、次回起動で再通知されないことを確認する。

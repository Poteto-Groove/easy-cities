# Easy Cities 3D 開発ロードマップ

目標は、プレイヤーが幹線道路や鉄道で発展の方向を決め、郊外の住宅街が育ち、複数の街がつながる過程を楽しめる都市経営ゲームにすること。

**2026-12-29 時点の基準は `dev/easy-cities-3d` の `8be254a`。** 都市成長（[旧 PR #1・36b2c83](https://github.com/Poteto-Groove/easy-cities/commit/36b2c83b82bc39bc704dc6741df5b5095d951d91)・[旧 PR #3・010e863](https://github.com/Poteto-Groove/easy-cities/commit/010e863b6161452a02ffff0d0a2c8e4f654952c8)）、細街路（[旧 PR #4・8e5e898](https://github.com/Poteto-Groove/easy-cities/commit/8e5e898f059fae3b90e07835f92f0777d8c2a53d)）、[通勤圏（旧 PR #7・65d12ab）](https://github.com/Poteto-Groove/easy-cities/commit/65d12ab2a36a0000797d01f1cd04481114a0d881)、[渋滞とバス（旧 PR #8・2dc9a41）](https://github.com/Poteto-Groove/easy-cities/commit/2dc9a41790c3d1626bc9b6074834e1b26a32007c)、[鉄道の建設・保存（旧 PR #9・74ad141）](https://github.com/Poteto-Groove/easy-cities/commit/74ad141020f75f2c0f17fbcd97a1c366342881c8)、[直通の鉄道通勤（PR #11・ee027f8）](https://github.com/Poteto-Groove/easy-cities/commit/ee027f88ffc9bbfbad906ede5fce9a3e1b7e4a08)、[定員と乗換（PR #12・a4e47a6）](https://github.com/Poteto-Groove/easy-cities/commit/a4e47a6)、[増発と減便（PR #13・7db5b35）](https://github.com/Poteto-Groove/easy-cities/commit/7db5b35)、[描画データの作成の高速化（PR #17・8be254a）](https://github.com/Poteto-Groove/easy-cities/commit/8be254a140f63a6369e0f113f7f4fc3154237047)を含む。「統合済み」はこのコードに入っている状態を示し、ゲームの一般公開とは別に扱う。旅客鉄道（④-4まで）と性能改善（⑤-2まで）が終わり、次の段階を検討中。

## 読みたい内容から探す

| 目的 | 文書 |
| --- | --- |
| 起動、操作、テストの実行 | [3D版のガイド](3D.md) |
| どこを自動化し、どこにプレイヤーの判断を残すか | [ゲーム設計](GAME_DESIGN.md) |
| 変更箇所、更新順、データの所有者 | [実装構成](ARCHITECTURE.md) |
| 建物の一覧、寸法、描画方式、制作手順 | [モデル制作規約](MODELS.md) |
| 人口、求人、税収、予算、実績 | [シミュレーション仕様](SIMULATION.md) |
| 道路、駅、バス、将来の鉄道網 | [交通設計](TRANSPORT.md) |
| 旅客鉄道の先にある物流・産業・都市間交易 | [長期ロードマップ](LONG_TERM_ROADMAP.md) |
| ゲームの配信先、共通アカウント、クラウドセーブ | [公開構成と検討事項](PUBLISHING.md) |
| Claude Code が作業を引き継ぐ | [CLAUDE.md](../CLAUDE.md) |

## 進捗と完了の目安

番号は開発テーマ。GitHub の PR 番号とは独立しており、各テーマを複数の変更に分けてもよい。

| 順序 | 状態 | プレイヤーから見た変化 | 次へ進む判断材料 |
| --- | --- | --- | --- |
| ① 都市成長 | 統合済み | 住宅が自然に建ち、商業・業務・工業の立地を選べる | 住宅以外の自然発生がなく、求人を人口に加算しない。旧セーブを保持する |
| 先行制作 A | レベル1と2の住宅・商店・工場の簡略版を統合済み。レベル3以降と詳細版は候補・Codex | 拡大時に用途や発展段階を形で見分けられる | [01 モデル](tasks/01-model-assets.md) で代表作のシルエット、敷地、描画負荷を比較 |
| 先行制作 B | 計画・Codex | モデルをゲームの進行と切り離して確認できる | [02 ビューアー](tasks/02-model-viewer.md) で回転、縮尺、夜景を確認し、都市データが変化しない |
| ② 道路 | 統合済み | 幹線道路を延ばすと必要な場所に細街路ができる | [03 道路](tasks/03-road-system.md) で接続、地形保護、撤去、費用、保存を検証 |
| ③ 地域経済 | 通勤圏・[渋滞とバス](tasks/05-congestion.md) は統合済み | 同じ求人総数でも、住宅との距離で働き口へのアクセスが変わる | [04 通勤](tasks/04-commuting.md) で近接・遠隔の都市を比較。求人を二重計上しない |
| [④ 鉄道](tasks/06-railway.md) | ④-1 建設・保存は統合済み。[④-2 直通通勤](tasks/08-rail-commuting.md) も統合済み。[④-3 定員・乗換](tasks/09-rail-capacity.md) も統合済み。[④-4 増発・減便](tasks/10-rail-service.md) も統合済み | 離れた住宅地と都心を路線でつなぐ意味が生まれる | 接続前後と切断後の到達圏、乗換、混雑の変化を説明できる |
| [⑤ 広域化](tasks/11-performance.md) | ⑤-1の計測と⑤-2（描画データの作成の高速化）は統合済み。⑤-3（2都市の俯瞰の試作）は未着手 | 複数の市街地をまとめて眺め、必要な場所に寄れる | 同一都市で月次処理時間・描画・保存サイズを比較し、拡張可能な範囲を示す |
| [⑥ 物流](LONG_TERM_ROADMAP.md) | [⑥-1 日用品の在庫](tasks/07-inventory.md) は統合済み。[⑥-2 自動配送](tasks/12-delivery.md)も統合済み。[⑥-3 売れ行きの反映](tasks/13-sales.md)は実装済み | 工場から商店へ商品が届く。標準は自動で、路線・工場ごとに調整できる | 橋の切断と復旧で、欠品・配送・税収の変化を説明できる |

先行制作 A と B は代表モデルを1点ずつ確認しながら往復する。全種類の量産を先に済ませる必要はない。負荷は各段階で測り、広域化の段階でデータ分割の要否を決める。

## 次の打ち合わせで決めること

1. **モデル**　日本の地方都市を念頭に置いた住宅・店舗の試作から始めるか。既存の自動生成で足りない形状がある場合のみ GLB を比較する。
2. **確認方法**　開発専用の独立ページで十分か。ゲーム本体の配布物に含めるかは別途決める。
3. **旅客鉄道と物流**　④-4 までの旅客鉄道と⑤-2までの性能改善は統合済み。⑥-1 から[⑥-3](tasks/13-sales.md) までの物流も実装済みで、初回公開に入れるゲーム内容がそろった。

## 引き継ぎと公開

- ユーザーが仕様と変更範囲を決定。Claude が設計、承認済みの機能の実装、検証、資料を担当し、レビューで合意した点を修正する。Codex CLI が PR ごとに独立してレビューし、3Dモデルは GPT（Codex）が制作する。
- 実装時は対象タスクの未決事項を解消し、変更後にテスト結果・未検証項目・次の判断事項を記録する。設計案は承認後に実装し、実装を確認してから現行仕様へ移す。
- 初回公開のゲーム内容は⑥-3まで。⑦以降は公開後に加える。オンライン機能を含む範囲は[公開構成](PUBLISHING.md#初回公開の範囲)を参照。
- 公開は保留。開発用の統合先は `dev/easy-cities-3d`。`main` への push で [Pages 配信](../.github/workflows/deploy.yml) が起動する。リポジトリは公開のため開発ブランチも閲覧できる。
- 旧版の [GAMEPLAY.md](GAMEPLAY.md) と [IMPROVEMENT_PLAN.md](../IMPROVEMENT_PLAN.md) は履歴資料。2026-12-24 の移植メモに含まれる旧試作値や将来案は、採用が決まるまでは参考情報として扱う。

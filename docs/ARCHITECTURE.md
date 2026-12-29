# 3D版の実装構成

[開発計画](ROADMAP.md) ｜ [モデル](MODELS.md) ｜ [決算](SIMULATION.md) ｜ [交通](TRANSPORT.md)

## 実行経路と状態の持ち主

[入口のHTML](../index.html) が [play.ts](../src/play.ts) を読み込む。起動時は `City.load() ?? new City()` で都市を選び、`World.reset(city.engine)` で表示を初期化する。

| 変更したいもの | 主なファイル | 責務と境界 |
| --- | --- | --- |
| 建設操作、画面、時間 | [play.ts](../src/play.ts)、[play.css](../src/play.css)、[icons.ts](../src/icons.ts) | ツールの選択、ポインター操作、HUD、ダイアログ。速度と昼夜は画面側が持つ |
| 初期都市、政策、目標 | [city.ts](../src/city.ts) | `City` がエンジンを所有。税率、予算、レベル、実績、履歴をまとめる |
| 建設、地図、成長 | [engine.ts](../src/engine.ts)、[constants.ts](../src/constants.ts) | `GameState` に地図と各種グリッド。`employment` と `officeDemand` はエンジン側の派生値 |
| 細街路の自動生成 | [streets.ts](../src/streets.ts)、[city.ts](../src/city.ts) | streets は更新前の地図から今月分のマスを返すだけ。反映と停止条件は City、撤去したマスの記録はエンジンの `streetBlocks` |
| 通勤圏・渋滞・バス・鉄道通勤 | [commute.ts](../src/commute.ts)、[rail-commute.ts](../src/rail-commute.ts)、[city.ts](../src/city.ts) | commute は地図と確定済みの路線から結果を返すだけ。rail-commute は2回までの乗換を含む候補を探し、commute が求人と区間ごとの席を一緒に割り当てる。成長倍率は City がエンジンの `housingFactors` に渡す。混雑した幹線の維持費も City が決算に加える。World も再構築のたびに計算し、レイヤーの色と車の速さに使う。保存しない |
| 鉄道の線路と路線 | [rail.ts](../src/rail.ts)、[rail-editor.ts](../src/rail-editor.ts)、[rail-ui.ts](../src/rail-ui.ts)、[rail-usage.ts](../src/rail-usage.ts) | rail は経路、検証、分割、見積もり、保存形式の純粋関数。確定済みの `rail` はエンジンが持ち、差し替えで更新する。駅の撤去と焼失は `clearLot`、建設費と維持費は City が反映する。rail-editor は下書きと編集位置を扱い、「ひとつ戻す」で両方を戻す。確定まで都市を変えない。rail-ui は画面の表示と入力。rail-usage は混雑の段階、運行規模を変えたときの比較、文言を決める。運行規模の試算と確定は City の `tryService` と `setService` が受け持ち、試算した前提が変わっていれば確定しない |
| 日用品の在庫 | [inventory.ts](../src/inventory.ts)、[inventory-view.ts](../src/inventory-view.ts)、[inventory-ui.ts](../src/inventory-ui.ts)、[pick.ts](../src/pick.ts) | inventory は台帳、1か月の計算、保存形式。台帳はエンジンが持ち、月次の計算と作り直しは City が呼ぶ。inventory-view は画面に出す値を読むだけで、何も変えない。inventory-ui は確認欄、都市統計の欄、作り直しの確認。pick は画面で指した建物を求める。`building` が出す部品と視線の交わりで決めるため、建物の形を変えても合う |
| 保存と検証 | [city.ts](../src/city.ts)、[storage.ts](../src/storage.ts) | 3D固有の保存項目は City、共通の状態変換とグリッドの復元は storage |
| ログインとクラウドの同期 | [cloud-sync.ts](../src/cloud-sync.ts)、[cloud-api.ts](../src/cloud-api.ts)、[cloud-save.ts](../src/cloud-save.ts)、[cloud-link.ts](../src/cloud-link.ts)、[account-ui.ts](../src/account-ui.ts)、[account-text.ts](../src/account-text.ts) | cloud-sync は、いつ送るか、どの街を選んでもらうかを決める。処理は1つずつ順に行い、画面には触れない。通信、時刻、街の入れ替えは `Host` で受け取る。cloud-api は要求と応答の検査、時間切れ、ログインから戻った `#` の読み取り。例外を投げず、理由を返す。cloud-save は圧縮、SHA-256、展開の上限。cloud-link は街と一緒に保存するひも付けと、街の中身の指紋。account-ui は画面、account-text は文言。サーバーは [server/](../server/) で、ゲーム本体から読み込まない。決まりは[仕様](tasks/14-cloud-save.md) |
| 表示、座標、地形 | [world.ts](../src/world.ts)、[models.ts](../src/models.ts) | `World` が Three.js のシーンを所有。`frontage` が建物の向きを道路に合わせ、`building` が敷地ごとに形状を出力。レベル1と2の形は [lots.ts](../src/lots.ts) |
| 道路上の移動 | [traffic.ts](../src/traffic.ts)、[rng.ts](../src/rng.ts) | 経路と混雑は道路と施設の配置から再構築。車両の現在位置は保存しない |

## 3つの更新経路

### マスを建設したとき

`World.point()` でポインターから地表への交点を求め、`cell()` が X・Z を丸める。`points()` は道路なら横方向から縦方向へ曲がる経路、用途地区なら矩形を作る。`valid()` が解放条件、資金、占有、河川を確認し、各マスを `GameEngine.build()` に渡す。成功時は人口・求人とインフラを更新し、`World.rebuild()` と `hud()` を呼ぶ。

- 地図は `map[z][x]`、エンジンの引数名では `map[y][x]`。3Dの高さ Y と混同しない。マス中心が整数、敷地の基準は左上。
- 手動建設の河川制限は `play.ts`、自動開発用の `canDevelop` は `World.reset()` で設定する。エンジンを単独で呼ぶと地形条件が欠ける。新しい建設経路でも河川を検証する。
- 事前表示と確定で許可条件がずれないよう両経路を試す。範囲指定は有効なマスごとに処理される。

### 毎フレームと月末

`frame()` は経過時間を最大0.25秒に抑えて速度を掛ける。停止、ダイアログ表示、破産時は加算しない。累積8秒以上かつドラッグ中でなければ1か月を消費し、`City.tick()`、表示再構築、HUD更新を行う。`World.draw()` はフレームごとに昼夜と交通を描く。

`City.tick()` が政策を成長率へ反映し、インフラ、成長、月次更新、政策適用後の収支と実績を扱う。3D全体の検証には `tick()` を使う。`monthlyUpdate()` だけでは税率と公共予算を反映した最終残高を検証できない。

### ロードしたとき

`City.load()` がマップサイズを確認し、`deserializeState()` でグリッドを復元する。状態の setter がキャッシュを無効化し、人口・求人・需要を再集計する。そこからインフラ、決算報告、政策、履歴などを復元する。表示側は `World.reset()` で地形制約・カメラ・交通を構築し直す。

| キー | 扱い |
| --- | --- |
| `easy-cities-3d-v2` | 現行版の1都市。`autoStreets` と `streetBlocks` がない旧データは自動生成OFF、`rail` がない旧データは路線なしで開く。`rail` は独自の版番号（現在は2）を持ち、版1は全路線を標準の運行で開く。読めない版なら鉄道の編集を止めて元のまま書き戻す。`inventory` も独自の版番号（現在は2）を持つ。項目がなければ地図から初期化し、読めなければ在庫の更新を止めて元のまま書き戻す。プレイヤーが作り直しを選ぶと、次の保存で新しい在庫に置き換わる。手動保存、3か月ごと、タブが隠れたとき、`pagehide` で上書き。遊んで保存できるタブは [tab-guard.ts](../src/tab-guard.ts) が Web Locks で1つに絞る（Web Locks のないブラウザを除く）。都市として読めなければ、退避するまでどこからも上書きしない。保存領域を読めなかったときも、読み直せるまで保存を止める。ログインした端末だけ、任意項目 `cloud` にクラウドのどの街の続きか（アカウントの目印、世代、最後に同期した街の指紋、送信中の `hash`、保存した時刻など）を持つ。ログインしたことがなければ項目を作らない。書き出すファイルと `…-previous` には入れず、読めなかったデータをファイルに書き出すときも除く（JSON として壊れていれば、見分けられる範囲で除き、街のデータを残すことを優先する）。`cloud` を読めなければ、ひも付いていない街として扱い、選ぶまで送らない |
| `easy-cities-3d-account` | ログインしたことがあるかと、「ログイン先が1つだけ」と最後に知らせた時刻。起動時に `/api/` を呼ぶかをこれで決める。ログインしたことがなければ書かない |
| `easy-cities-3d-account-next`（sessionStorage） | 本人確認のために各サービスへ移る前に選んだ操作の種類。戻った画面で1回だけ読んで消し、続きの画面を開く。押すまで操作はしない |
| `easy-cities-3d-v2-unreadable` | 読めなかった `easy-cities-3d-v2` の退避先。プレイヤーが「この街で始める」を選んだときに、1つだけ書く。ゲームは読み込まない |
| `easy-cities-3d-v2-previous` | セーブファイルなどから別の街に替える直前の街。形は `easy-cities-3d-v2` と同じで、1つだけ残す |
| `easy-cities-3d-v1` | 求人を含む人口履歴がある3D初版。現行版は読み書きしない |

保存先はブラウザのオリジンごとに分かれる。読み込み失敗時は新しい都市を表示し、元のデータを退避するまで保存を止める。復元失敗の試験は別ポートかモックで行う。新たな保存項目は、旧データで欠けた場合と不正値の場合を分けて検証する。

## マス種別を変える前に

`TileType` の 0 は空き地、負数は道路・施設・名所、正数は用途地区。住宅 1–4、商業 11–14、工業 21–24、業務 31–34 は連番を使って成長する。保存済みの番号を別用途に流用しない。

1. 用途地区なら人口・求人・税収表、`isZone`、成長と降格の上下限を確認する。施設なら面積、設置費、維持費、解放条件を確認する。
2. 入力・プレビュー・建設・撤去・描画・交通・保存の各分岐を追う。多マス施設は全マスに同じ番号が入る。隣接する同種施設でも1棟ずつ扱う。
3. 旧2D版の `main.ts`、`renderer.ts`、`ui.ts` は3Dの入口ではないが、`tsconfig.json` は `src` 全体を検査する。共通型を変更した場合は旧ファイルへの型の影響も確認する。

## 性能を測る場所

現行の `World.rebuild()` は交通網を再計算し、静的な配置を全域から作り直す。モデルの部品は `InstancedMesh` にまとめている。変更前後の同じ都市で、建設時・月次の再構築時間と通常描画時のフレーム時間を分けて記録する。差分更新、チャンク分割、遠景の簡略化は将来案。

# データベースを復元する手順

[仕様6章](14-cloud-save.md#6-消すとき) ｜ [設定の手順](14-cloud-save-setup.md)

クラウドの街が壊れたり、誤って消えたりしたとき、7日以内の時点へ戻す手順。運営だけが行う。道具は [recover.ts](../../server/tools/recover.ts)。ゲームの都市メニューにある「前の街に戻す」とは別のもので、全員の街が戻る。

**戻るのは街だけ。** 登録、ログイン先、退会、街の削除は、復元する直前の内容を保つ。全員がログアウトになり、次にログインしたとき、端末とクラウドの街を選び直す。復元した時点より後の街は、クラウドからなくなる（端末には残る）。

> [!WARNING]
> - 途中で失敗したら、API を止めたままにする。最後の確認が済むまで再開しない。
> - 控えのファイルには利用者 ID が入る。管理者だけが読める場所に置き、終わったら消す。リポジトリの中には置けない。
> - 下は検証環境の例。本番では `easy-cities-dev` を `easy-cities` に、`--env dev` を `--env=""` に替える。道具だけは `--env production` と書く。確認で開く `cities-dev.poteto.eat` も `cities.poteto.eat` に替える。検証環境が止まっていても、本番が止まったことにはならない。

`server/` で、Nushell から実行する。**今配信しているのと同じコミット**を使い、先にルートで `npm run build` を済ませる（画面も一緒に配信されるため）。途中で確認を聞く命令があるので、1行ずつ貼って、終わってから次へ進む。

## 1. API を止める

```nu
npx wrangler deploy --env dev --var API_STOPPED:1
```

ゲームは動き続け、街は端末に保存される。配信の画面では `API_STOPPED` の値が `(hidden)` と出て、止まったかは分からない。ブラウザで `https://cities-dev.poteto.eat/api/me` を開き（検証環境は Access を通ってから）、`{"error":"stopped"}` と出ることを確かめる。開発者ツールの Network では `503` になる。確かめたら、送信中の要求が終わるまで2分待つ。控えるときも、道具が1分あけて2回読み、変わっていれば断る。ゲームからの要求は最長60秒で打ち切られ、データベースの1回の処理は30秒までなので、合わせて3分待てば、止める前の書き込みはまず残らない。完全な保証ではなく、残っていた場合は、その人の直前の変更が失われる。復元が終わるまで、ほかの人も配信しない。普通に配信すると、API が再開する。

## 2. 今の状態を控える

```nu
let backup = ("~/easy-cities-restore.json" | path expand)
npx wrangler d1 time-travel info easy-cities-dev --env dev
npm run recover -- backup --env dev --database easy-cities-dev --file $backup
```

- 最後に出る「控えの番号」を書き留める。4で使い、前の復元の控えとの取り違えを防ぐ。
- 控えは、同じデータベースに、24時間以内だけ使える。
- 1つ目の印（ブックマーク）を書き留める。復元をやめて、元の状態に戻すときに使う。
- アカウント、ログイン先、記録の件数が出れば、控えられている。
- `accounts` か `identities` が壊れていて失敗したら、`backup-journal` で記録だけを控え、4で `rebuild` を使う。
- 直したい人の街が、いつ保存されたものかを見ておく。5でもう一度実行して比べる。時刻は日本時間。出てくる番号は、アカウントの番号の先頭だけ。表示は新しい順に20件まで。対象が出ないときは、`LIMIT 20` を消して全員を出す。番号が分かったら、`GROUP BY` の前に `WHERE substr(account_id, 1, 8) = '番号'` を足し、5でも同じ命令を使う（保存が増減しても、必ずその人が出る）。

  ```nu
  npx wrangler d1 execute easy-cities-dev --env dev --remote --command "SELECT substr(account_id, 1, 8) AS account, max(generation) AS latest, datetime(max(saved_at), 'unixepoch', '+9 hours') AS saved FROM saves GROUP BY account_id ORDER BY max(saved_at) DESC LIMIT 20"
  ```

- 記録も控えられなければ、最新のログイン先を確かめられない。ここで止めて、[仕様6章](14-cloud-save.md#6-消すとき)に沿って決める。

## 3. 戻す

戻したい時点を、時差（日本は `+09:00`）を付けて書く。問題が起きる前の、できるだけ遅い時刻にする。

**指定した時刻より前に戻ることがある。** 戻せるのは[分単位](https://developers.cloudflare.com/d1/reference/time-travel/)で、練習では 9:33:35 を指定すると、31秒前（9:33:04）の保存も入っていなかった。9:34:00 を指定しても同じ所に戻った。残したい保存があるなら、問題が起きる前の範囲で、その保存から1分以上あとの、できるだけ遅い時刻を選ぶ。それでも入るとは限らないので、どこまで戻ったかを5で必ず確かめる。

```nu
npx wrangler d1 time-travel restore easy-cities-dev --env dev --timestamp "2027-01-01T12:00:00+09:00"
```

確認の質問には印だけが出て、時刻は出ない。打った命令のデータベースの名前と時刻を、声に出して確かめてから答える。

戻した後に、表の形を今のコードに合わせる。戻した時点より後に列を足していると、ここで足さなければ4が失敗する。足すものがなければ、何も起きない。

```nu
npx wrangler d1 migrations apply easy-cities-dev --env dev --remote
```

## 4. 人と記録を、控えた内容にする

```nu
npm run recover -- restore --env dev --database easy-cities-dev --file $backup --work 控えの番号
```

記録だけを控えたときは、`restore` を `rebuild` に替える。通信で失敗したら、同じ命令をもう一度実行できる。

## 5. 確かめてから再開する

- [ ] 「ログイン先のないアカウントは0件です」と出た。
- [ ] `rebuild` では、最初の実行で「やり直す記録」が0件ではなかった。0件なら、復元が効いていないか、復元した時点より後に登録や解除がなかったかを確かめるまで再開しない。
- [ ] `accounts` と `identities` が、2で控えた件数と同じ（`rebuild` では比べられない）。
- [ ] `sessions` と `pending` が0件。
- [ ] `rebuild` では、[ログインを止めた人](14-cloud-save-suspend.md#復元したとき)の停止と解除を、書き留めた内容に合わせた。
- [ ] `saves` が、復元した時点の数として不自然でない。
- [ ] 「最新の街の保存時刻」が、戻したい時点から離れすぎていない。行数が同じでも、街だけが古いことがある。古すぎたら、問題が起きる前の範囲でより遅い時刻を選び、3と4をやり直す。問題が起きた後の時刻なら、より早い時刻でやり直す。
- [ ] 直したい人の街が、2の命令で見て、残したい保存に戻っている。全体の最新の時刻だけでは分からない。
- [ ] 残したい保存と問題の間が短く、どの時刻を選んでも両方を満たせないときは、復元をやめて[元に戻す](#元に戻す)。`backup-journal` しか取れなかったときは元に戻せないので、問題が起きる前のいちばん遅い時点を選び、失われる街をお知らせで伝える。

すべて済んだら、いつもの配信で API を再開する。

```nu
npx wrangler deploy --env dev
```

ログインして、街を開けることを確かめる。

## 6. 片づける

```nu
rm $backup
```

起きたこと、戻した時点、件数を、利用者 ID を書かずに残す。お知らせで、ログインし直すことと、街を選ぶ画面が出ることを伝える。

## 元に戻す

**`backup` で控えたときだけ使える。** `backup-journal` しか取れなかったときの元の状態は、`accounts` か `identities` が壊れている。そこへ戻して `rebuild` しても直らないので、別の時点への復元をやり直す。

復元をやめるときは、API を止めたまま、2で書き留めた印に戻す。その後、3の `migrations apply` と4を行う。古いログインが戻ったままになるため、4を省かない。

```nu
npx wrangler d1 time-travel restore easy-cities-dev --env dev --bookmark "書き留めた印"
```

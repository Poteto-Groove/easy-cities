# データベースを復元する手順

[仕様6章](14-cloud-save.md#6-消すとき) ｜ [設定の手順](14-cloud-save-setup.md)

クラウドの街が壊れたり、誤って消えたりしたとき、7日以内の時点へ戻す手順。運営だけが行う。道具は [recover.ts](../../server/tools/recover.ts)。

**戻るのは街だけ。** 登録、ログイン先、退会、街の削除は、復元する直前の内容を保つ。全員がログアウトになり、次にログインしたとき、端末とクラウドの街を選び直す。復元した時点より後の街は、クラウドからなくなる（端末には残る）。

> [!WARNING]
> - 途中で失敗したら、API を止めたままにする。最後の確認が済むまで再開しない。
> - 控えのファイルには利用者 ID が入る。管理者だけが読める場所に置き、終わったら消す。リポジトリの中には置けない。
> - 下は検証環境の例。本番では `easy-cities-dev` を `easy-cities` に、`--env dev` を `--env=""` に替える。道具だけは `--env production` と書く。

`server/` で、Nushell から実行する。**今配信しているのと同じコミット**を使い、先にルートで `npm run build` を済ませる（画面も一緒に配信されるため）。

## 1. API を止める

```nu
npx wrangler deploy --env dev --var API_STOPPED:1
```

ゲームは動き続け、街は端末に保存される。`/api/me` が `503` と `{"error":"stopped"}` を返すことを確かめ、送信中の要求が終わるまで2分待つ。控えるときも、道具が1分あけて2回読み、変わっていれば断る。ゲームからの要求は最長60秒で打ち切られ、データベースの1回の処理は30秒までなので、合わせて3分待てば、止める前の書き込みはまず残らない。完全な保証ではなく、残っていた場合は、その人の直前の変更が失われる。復元が終わるまで、ほかの人も配信しない。普通に配信すると、API が再開する。

## 2. 今の状態を控える

```nu
let backup = ($nu.home-path | path join "easy-cities-restore.json")
npx wrangler d1 time-travel info easy-cities-dev --env dev
npm run recover -- backup --env dev --database easy-cities-dev --file $backup
```

- 最後に出る「控えの番号」を書き留める。4で使い、前の復元の控えとの取り違えを防ぐ。
- 控えは、同じデータベースに、24時間以内だけ使える。
- 1つ目の印（ブックマーク）を書き留める。復元をやめて、元の状態に戻すときに使う。
- アカウント、ログイン先、記録の件数が出れば、控えられている。
- `accounts` か `identities` が壊れていて失敗したら、`backup-journal` で記録だけを控え、4で `rebuild` を使う。
- 記録も控えられなければ、最新のログイン先を確かめられない。ここで止めて、[仕様6章](14-cloud-save.md#6-消すとき)に沿って決める。

## 3. 戻す

戻したい時点を、時差（日本は `+09:00`）を付けて書く。問題が起きる直前にする。

```nu
npx wrangler d1 time-travel restore easy-cities-dev --env dev --timestamp "2027-01-01T12:00:00+09:00"
```

データベースの名前と時刻を声に出して確かめてから、確認に答える。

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
- [ ] `saves` が、復元した時点の数として不自然でない。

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

復元をやめるときは、API を止めたまま、2で書き留めた印に戻す。その後、4から続ける。古いログインが戻ったままになるため、4を省かない。

```nu
npx wrangler d1 time-travel restore easy-cities-dev --env dev --bookmark "書き留めた印"
```

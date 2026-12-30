# ログインを止める手順

[利用規約 4章](../../terms.html) ｜ [復元の手順](14-cloud-save-restore.md)

規約を守らない人のログインとクラウドセーブを止める手順。運営だけが行う。

**止めても、街は消えない。** クラウドの街はそのまま残り、端末の街でも遊べる。どのログイン先から入っても、ログインの画面に理由が出る。別のサービスの、登録していないアカウントで新しく登録することは防げない。負荷が続くときは、Cloudflare 側の回数の制限で止める。

> [!NOTE]
> 下は検証環境の例。本番では `easy-cities-dev` を `easy-cities` に、`--env dev` を `--env=""` に替える。`server/` で、Nushell から1行ずつ実行する。

## 1. 対象を確かめる

同期の回数が多い人を調べる例。1日の上限は300回。

```nu
npx wrangler d1 execute easy-cities-dev --env dev --remote --command "SELECT id, date(sync_day * 86400, 'unixepoch') AS day, sync_count, suspended FROM accounts ORDER BY sync_day DESC, sync_count DESC LIMIT 20"
```

同じ人だと言える根拠がなければ止めない。アカウントの番号（`id`）、根拠、日付を、管理者だけが読める場所に書き留める。番号は公開の場所や会話に書かない。解除したときも、同じ場所に日付を書き足す（復元のときに使う）。

## 2. 止める

| 理由 | 値 | 画面に出る文 |
| --- | --- | --- |
| 他人のアカウントや街を使う | `account` | 他人のアカウントや街を使った、または使おうとした |
| サーバーの負荷、制限の回避 | `load` | サーバーに大きな負担をかけた、または決められた制限を避けた |
| 弱点の悪用 | `exploit` | 弱点を悪用した |
| 法律違反 | `law` | 法律に反する使い方をした |

`アカウントの番号` を2か所とも置き換える。前の文で、新しいログインも今のログインも使えなくなる。後の文は、残ったログインの記録を消す。途中で失敗したら、同じ命令をもう一度実行する。その瞬間にすでに受け付けていた操作（保存、街の削除、ログイン先の変更、退会）は、通ることがある。

```nu
npx wrangler d1 execute easy-cities-dev --env dev --remote --command "UPDATE accounts SET suspended = 'load' WHERE id = 'アカウントの番号'; DELETE FROM sessions WHERE account_id = 'アカウントの番号'"
```

## 3. 確かめる

1件だけ出て、`suspended` が2で選んだ値、`sessions` が0であること。何も出なければ番号が違う。`suspended` が空か `sessions` が0でなければ、2をもう一度実行する。

```nu
npx wrangler d1 execute easy-cities-dev --env dev --remote --command "SELECT suspended, (SELECT count(*) FROM sessions WHERE account_id = accounts.id) AS sessions FROM accounts WHERE id = 'アカウントの番号'"
```

## 解除する

```nu
npx wrangler d1 execute easy-cities-dev --env dev --remote --command "UPDATE accounts SET suspended = NULL WHERE id = 'アカウントの番号'"
```

止められた人から、情報の削除を求められたら、日時を決めて解除し、本人に画面から退会してもらう。理由を残すために断らない。

## 復元したとき

[復元の手順](14-cloud-save-restore.md)の `restore` では、止めた状態も控えた内容に戻る。`rebuild` では復元した時点の状態に戻る。API を再開する前に、下で今止まっている人を出し、書き留めた内容と比べる。後から止めた人は止め直し、解除した人は解除し直す。

```nu
npx wrangler d1 execute easy-cities-dev --env dev --remote --command "SELECT id, suspended FROM accounts WHERE suspended IS NOT NULL"
```

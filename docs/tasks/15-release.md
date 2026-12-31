# 公開の手順

[公開構成](../PUBLISHING.md) ｜ [設定の手順](14-cloud-save-setup.md) ｜ [案内ページ](../site/README.md) ｜ [復元](14-cloud-save-restore.md)

`cities.poteto.eat` で初めて公開するときの手順。2026-12-31 時点の公式資料と Wrangler 4.177.0 をもとにした。**まだ実行していない。**

- **目的**　ゲーム、案内ページ、ログイン、クラウドセーブを、1つの Worker で配信する。
- **費用**　Cloudflare の無料プランの範囲。有料プランには切り替えない。無料枠を超えると、課金されずに API が止まり、ゲームと端末への保存は続く。
- **公開になる操作は1つだけ。** 4章で `cities.poteto.eat` を Worker につなぐまでは、何をしても外から見えない。
- 秘密の値は、ユーザーが自分の端末で入れる。会話、Issue、リポジトリに書かない。

`server/` で、Nushell から1行ずつ実行する。**本番の命令には `--env=""` を付ける。** 検証環境は `--env dev`。

## 1. 決めること、頼むこと（ユーザー）

- [ ] [プライバシーポリシー](../../privacy.html)と[利用規約](../../terms.html)を通して読み、約束できない所がないか確かめる。
- [ ] [Discord の開発者ポリシー](https://support-dev.discord.com/hc/en-us/articles/8563934450327-Discord-Developer-Policy)を読む。
- [ ] 問い合わせに、誰が、どのアドレスから答えるかを決める。メールを1年で消す方法も決める。
- [ ] [Search Console](https://search.google.com/search-console) で `poteto.eat` の所有を確認する。
- [ ] 本番用のアプリを3つのサービスに登録する。作り方は[検証用と同じ](14-cloud-save-setup.md#1-検証用のアプリを登録する)で、検証用とは別に作る。シークレットはパスワード管理ソフトに入れる。

| サービス | 本番の戻り先 |
| --- | --- |
| Google | `https://cities.poteto.eat/api/callback/google` |
| Discord | `https://cities.poteto.eat/api/callback/discord` |
| GitHub | `https://cities.poteto.eat/api/callback/github` |

Google の同意画面には、トップページ `https://cities.poteto.eat/about`、ポリシー `https://cities.poteto.eat/privacy`、規約 `https://cities.poteto.eat/terms` を入れ、公開ステータスを「本番環境」にする。アプリ名を同意画面に出すための確認（ブランドの確認）は、ページが見える必要があるため、公開した後に申し込む。それまでもログインはできる。

## 2. コードの準備

- [ ] 旧配信先の `.github/workflows/deploy.yml` と `public/CNAME` を外す。残したまま `main` に入れると、GitHub Pages への配信が動く。
- [ ] `public/.well-known/discord`（旧配信先のドメインの確認用）を残すか決める。
- [ ] ポリシーと規約に制定日を入れる。
- [ ] [お知らせ](../../src/updates.ts)に、公開とログインの項目を足す。
- [ ] ゲーム内のソースへのリンク（[about.ts](../../src/about.ts) の2か所）を、配布する版のソースに合わせる。
- [ ] 検証環境に同じコミットを配信し、[仕様9章](14-cloud-save.md)とスマートフォンでの操作を確かめる。
- [ ] `npm test`、`npm run build`、`server/` の `npm test`、`npm run test:d1`、`npm run typecheck` が通る。

## 3. 本番を用意する（まだ見えない）

作る前に、ユーザーの承認を得る。

### データベース

```nu
npx wrangler d1 create easy-cities --location apac --update-config=false --env=""
```

- 出てきた ID を `wrangler.jsonc` の上の階層の `database_id` に入れ、コミットする。ID は秘密ではない。
- 作られた地域を確かめ、[ポリシー](../../privacy.html)の「アジア太平洋」の説明と違えば、公開の前に直す。

```nu
npx wrangler d1 info easy-cities --env=""
npx wrangler d1 migrations apply easy-cities --env="" --remote
```

### 秘密の値

値は、[設定の手順の表](14-cloud-save-setup.md#秘密の値)と同じ種類を、本番用に新しく用意する。命令ごとに値を聞かれるので、貼って Enter を押す。最初の1回は、Worker がまだないため、作るかを聞かれる。`easy-cities` と出ていれば進める。

```nu
npx wrangler secret put SIGNING_KEY --env=""
```

同じ形で `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`DISCORD_CLIENT_ID`、`DISCORD_CLIENT_SECRET`、`GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET`、`ALERT_WEBHOOK_URL`、`ANALYTICS_ACCOUNT_ID`、`ANALYTICS_TOKEN` を入れる。1つでも足りないと、次の配信が止まる。

### 配信

先にルートで `npm run build` を行う。

```nu
npx wrangler deploy --env=""
```

- [ ] 出力に `workers.dev` の URL も `cities.poteto.eat` も出ない。
- [ ] ダッシュボードの Workers & Pages → `easy-cities` → Settings → Domains & Routes に、何もつながっていない。
- [ ] 次の毎時7分を過ぎても、記録（Logs）に `hourly-usage` などのエラーがない。
- [ ] データベースの確認: `npx wrangler d1 execute easy-cities --env="" --remote --command "SELECT count(*) AS accounts FROM accounts"` が0件。

### 回数の制限

**先に、`poteto.eat` のほかのホストが `/api/` を使っていないかを確かめる。** 無料プランではホスト名を条件にできず、全ホストの `/api/` に掛かる。使っていれば、作らずに相談する。

ダッシュボードの `poteto.eat` → Security → Security rules → Rate limiting rules で1つ作る。無料プランで使えるのは1つだけ。

| 項目 | 値 |
| --- | --- |
| 条件 | URI Path が `/api/` で始まる |
| 数え方 | IP アドレスごと |
| 回数 | 10秒に50回（案）。検証環境で、ログインから同期までの回数を数えて決める |
| 動作 | Block、10秒 |

正しい利用者を止めてしまったら、規則を無効にする。

## 4. 公開する

**ここから先は、別にユーザーの承認を得る。** 平日の、すぐに直せる時間に行う。

1. 配信したコミットが、確かめたコミットと同じことを確かめる。
2. `cities.poteto.eat` に DNS の行がないことを確かめる。
3. `wrangler.jsonc` の上の階層に、次を足してコミットし、`npx wrangler deploy --env=""` を行う。**この時点で公開される。**

   ```jsonc
   "routes": [{ "pattern": "cities.poteto.eat", "custom_domain": true }],
   ```

4. 証明書ができるまで、数分待つ。

### すぐに確かめること

- [ ] ログインしていないブラウザで、ゲームが開き、建設、保存、再読み込みができる。
- [ ] `/about`、`/privacy`、`/terms`、`/LICENSE.txt`、`/LICENSE-ASSETS.txt`、`/THIRD_PARTY_NOTICES.txt` が開ける。
- [ ] 3つのサービスで登録、ログイン、同期ができ、別の端末で同じ街が開く。試したアカウントは退会で消す。
- [ ] スマートフォンで、2本の指の操作とログインができる。
- [ ] 記録（Logs）に、想定外のエラーがない。
- [ ] `cities-dev.poteto.eat` は、今も Access なしでは開けない。

### 公開した後

- `poteto.eat` の監視に `https://cities.poteto.eat/` を足す（Uptime Kuma、通知は Discord）。`/api/me` は、ログインしていなければ `401` が正常。
- Google のブランドの確認を申し込む。
- 最初の1週間は、毎日、使用量と記録を見る。

## 5. 問題が起きたとき

| 起きたこと | すること | 影響 |
| --- | --- | --- |
| ログインや同期だけがおかしい | `npx wrangler deploy --env="" --var API_STOPPED:1` | ゲームは遊べて端末に保存される。直ったら普通に配信する |
| 新しい版だけがおかしい | `npx wrangler rollback --env=""` で前の版に戻す | データベースは戻らない。列を足した後でも、前の版は動く |
| 街が壊れた、消えた | [復元の手順](14-cloud-save-restore.md) | 全員がログアウトになる |
| 公開をやめる | Domains & Routes から `cities.poteto.eat` を外し、`routes` も消す | ゲームが開けなくなる。**端末の街はそのホスト名にひも付くので、同じ名前で戻せば続きができる** |

公開をやめるときは、外した後に DNS の行が残っていないことも確かめる。

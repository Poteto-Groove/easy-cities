# ログインとクラウドセーブ　設定の手順

[仕様](14-cloud-save.md) ｜ [実装の指示書](14-cloud-save-brief.md) ｜ [公開構成](../PUBLISHING.md)

指示書の段階C。2026-12-30 時点の公式資料をもとにした準備用の手順で、まだ何も作っていない。設定の名前とコマンドの細部は、段階A（サーバー）の実装に合わせて確定する。

## 順番

| 段階 | いつ | 内容 | 担当 |
| --- | --- | --- | --- |
| 1 | 今からできる | 検証用のアプリを3つのサービスに登録する | ユーザー |
| 2 | 段階Aの統合後 | Cloudflare に検証環境を作る | Claude（作る前に承認を得る）。秘密の値はユーザーが入れる |
| 3 | 段階B2の統合後 | 検証環境で仕様9章を通しで確かめる | Claude とユーザー |
| 4 | 案内ページの完成後 | 本番のアプリ登録と環境を作る | ユーザーと Claude |

公開は、段階4の後に別途承認を得る。

## ホスト名

| 用途 | ホスト名 | 見られる人 |
| --- | --- | --- |
| 検証（案） | `cities-dev.poteto.eat` | [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/) で許可したチームの人だけ |
| 本番 | `cities.poteto.eat` | 全員 |

検証と本番で、アプリの登録、データベース、秘密の値をすべて分ける。検証の値が漏れても、本番の利用者に影響しないようにするため。

## 1. 検証用のアプリを登録する

戻り先の URL は、文字も末尾の `/` の有無も、登録と実際の要求が完全に一致しないと失敗する。

| サービス | 検証の戻り先 |
| --- | --- |
| Google | `https://cities-dev.poteto.eat/api/callback/google` |
| Discord | `https://cities-dev.poteto.eat/api/callback/discord` |
| GitHub | `https://cities-dev.poteto.eat/api/callback/github` |

どのサービスでも、**クライアント ID** と**クライアントシークレット**の2つを控える。シークレットはパスワード管理ソフトに入れ、チャット、Issue、リポジトリに貼らない。

### Google

1. [Google Auth Platform](https://console.developers.google.com/auth/clients) を開き、新しいプロジェクト（例: `easy-cities-dev`）を作る。
2. 案内に従ってアプリを登録する。対象は「外部」。サポート用のメールは同意画面に出るため、個人のアドレスを見せたくなければ、管理している Google グループのアドレスを選ぶ。
3. ブランディングの「承認済みドメイン」に `poteto.eat` を足す。
4. クライアントを作る。種類は「ウェブ アプリケーション」、「承認済みのリダイレクト URI」に上の表の URL を入れる。
5. **シークレットは作った直後の1回しか表示されない。** その場で控える。
6. 公開ステータスは「テスト」のままにする。スコープは足さない。

- [`openid` だけなら、テスト中でもテストユーザーの登録は要らない](https://support.google.com/cloud/answer/15549945)。
- [6か月使わないクライアントは自動で消される](https://support.google.com/cloud/answer/15549257)。30日前にメールが届く。

### Discord

1. [Teams](https://discord.com/developers/teams) でチームを作る。[2段階認証](https://docs.discord.com/developers/topics/teams)が必要。
2. [Applications](https://discord.com/developers/applications) で、Team にそのチームを選んでアプリ（例: `Easy Cities Dev`）を作る。
3. OAuth2 のページで、戻り先に上の表の URL を足し、クライアント ID とシークレットを控える。
4. Public Client は有効にしない。Bot も招待の設定も要らない。

個人のアプリをチームへ移すと、個人へは戻せない。チームに入れた人は、Developer 以上でシークレットを見られる。

### GitHub

1. Organization `Poteto-Groove` の Settings → Developer settings → OAuth Apps で、新しいアプリを作る。
2. 名前は例として `Easy Cities Dev`、Homepage URL は `https://cities-dev.poteto.eat`、Authorization callback URL は上の表の URL。
3. Device Flow は有効にしない。トークンの期限は既定（有効）のままにする。トークンは利用者 ID を確かめたら捨てるので、期限は動作に影響しない。
4. クライアントシークレットを作り、控える。

GitHub App ではなく [OAuth App](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app) を選ぶ。リポジトリを操作せず、本人確認だけに使うため。

### 容量の通知先

チームの Discord に、管理者だけが見るチャンネルを作り、Webhook の URL を控える。URL を知っている人は誰でも投稿できるため、シークレットと同じように扱う。

## 2. Cloudflare の検証環境

**目的**　本番と同じ仕組みを、公開せずに試す。**費用**　無料プランの範囲。有料プランには切り替えない。

| 順 | 作るもの | 内容 | 戻し方 |
| --- | --- | --- | --- |
| 1 | Access | `cities-dev.poteto.eat` 全体に、許可した人だけのポリシーを付ける。ゲームが見える前に、必ず先に作る | アプリケーションを消す |
| 2 | D1 | `easy-cities-dev`。場所の希望は `apac`（保証はされない） | データベースを消す |
| 3 | 表と索引 | `server/migrations/` を適用する | データベースを作り直す |
| 4 | Worker | ゲーム本体と API を1つで配信する。`workers.dev` とプレビューの URL は無効にする。Access を通らない入口を残さないため | Worker を消す |
| 5 | 秘密の値 | 下の表 | 値を消し、各サービスで作り直す |
| 6 | カスタムドメイン | `cities-dev.poteto.eat` を Worker につなぐ。DNS と証明書は自動で作られる | ドメインを外し、残る証明書も消す |

- 静的ファイルは Worker のコードを通さず、`/api/*` だけを [`run_worker_first`](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/) で Worker に渡す。
- Workers の自動の記録は止める（仕様8章）。
- [ホスト名は証明書の公開記録に載る](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)。名前を隠すのではなく、Access で守る。
- **データベースの復元と削除は、必ず対象の名前を確かめてから行う。** 検証と本番を取り違えると、利用者の街を失う。

### 秘密の値

ユーザーが自分の端末で入れる。Claude には値を見せない。名前は段階Aの `.dev.vars.example` に合わせる。

| 値 | 入手先 |
| --- | --- |
| 3つのサービスのクライアントシークレット | 1章 |
| 署名の鍵 | 乱数で新しく作る。検証と本番で別にする |
| 通知先の Webhook | 1章 |
| 使用量を調べる API トークン（段階Aの実装が使う場合） | Cloudflare。使用量の読み取りだけを許可する |

[`wrangler secret put`](https://developers.cloudflare.com/workers/configuration/secrets/) は、値を入れた時点で Worker にすぐ反映される。本番で入れ替えるときは、時間を選んで行う。

## 3. 検証環境で確かめること

仕様9章のうち、手元のテストで分からないものを先に確かめる。

- [ ] 許可していない人が、ゲームの画面、画像、`/api/` のどれも開けない。
- [ ] Google に `openid` だけで要求して通る。通らなければ `profile` を足す（仕様3章）。
- [ ] 512KBのセーブの送信と取得が、計算時間10ミリ秒に収まる。
- [ ] 同期1回で数えられる行数が、テストで測った値と合う。
- [ ] 容量と回数の通知が Discord に届く。確認用に、しきい値を一時的に下げる。
- [ ] 記録に、認証コードの入った URL、トークン、利用者 ID が残らない。
- [ ] API を止めても、ゲームが起動して端末に保存できる。
- [ ] 復元の手順（仕様6章）を2回続けて行い、消したものが復活しない。

## 4. 本番の前に

- [ ] 案内ページを公開する。[Google の本番には、所有を確認したドメインに置いたトップページ、プライバシーポリシー、利用規約が必要](https://support.google.com/cloud/answer/15549049)。
- [ ] Search Console で `poteto.eat` の所有を確認する。
- [ ] 3つのサービスに、本番用のアプリを別に登録する。戻り先のホスト名は `cities.poteto.eat`。
- [ ] Google を「本番環境」にする。アプリ名を同意画面に出すには、ブランドの確認も受ける。
- [ ] 本番用の D1、秘密の値、Worker を作る。
- [ ] [回数の制限](https://developers.cloudflare.com/waf/rate-limiting-rules/)を1つ作る。無料プランで条件に使えるのはパスだけで、`poteto.eat` の全ホストの `/api/` に掛かる。数えるのは IP アドレスごと、期間は10秒。回数は検証環境で通常の操作を測って決める。
- [ ] `main` への push で動く Pages の設定と、旧配信先用の `CNAME` を外す（[公開構成](../PUBLISHING.md#公開までの確認手順案)）。
- [ ] 公開前に、上の公式資料を読み直す。

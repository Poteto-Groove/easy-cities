# ログインとクラウドセーブ　設定の手順

[仕様](14-cloud-save.md) ｜ [実装の指示書](14-cloud-save-brief.md) ｜ [公開構成](../PUBLISHING.md)

指示書の段階C。2026-12-30 時点の公式資料をもとにした手順。検証環境（1章と2章）は 2026-12-30 に作成済みで、設定は `server/wrangler.jsonc` の `env.dev`。本番は未作成。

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

1. [Google Auth Platform](https://console.developers.google.com/auth/clients) を開き、検証専用の新しいプロジェクト（例: `easy-cities-dev`）を作る。本番は別のプロジェクトにする。1人が使えなくなっても管理できるよう、IAM でチームのもう1人にもオーナー権限を付ける。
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
| 1 | Access | `cities-dev.poteto.eat` 全体に、許可した人だけのポリシーを付ける。ゲームが見える前に、必ず先に作る | **最後に消す。** 先にカスタムドメインを外し、外から開けないことを確かめてから消す |
| 2 | D1 | `easy-cities-dev`。場所の希望は `apac`（保証はされない） | データベースを消す |
| 3 | 表と索引 | `server/migrations/` を適用する | データベースを作り直す |
| 4 | Worker | ゲーム本体と API を1つで配信する。D1 と、1時間ごとの確認（[Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/)）をつなぐ | Worker を消す |
| 5 | 秘密の値 | 下の表 | 値を消し、各サービスで作り直す |
| 6 | カスタムドメイン | `cities-dev.poteto.eat` を Worker につなぐ。DNS と証明書は自動で作られる | ドメインを外し、残る証明書も消す |

- **最初に配信する前に、設定ファイルで `workers_dev = false` と `preview_urls = false` にする。** [Access を通らない入口](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)を残さないため。配信した後、`workers.dev` の URL で開けないことを確かめる。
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

[`wrangler secret put`](https://developers.cloudflare.com/workers/configuration/secrets/) は、値を入れた時点で Worker にすぐ反映される。**検証環境では、配信、表の適用、秘密の値のどのコマンドにも `--env dev` を付ける**（例: `npx wrangler secret put SIGNING_KEY --env dev`）。付けないと本番が対象になる。本番で入れ替えるときは、時間を選んで行う。

## 3. 検証環境で確かめること

仕様9章のうち、手元のテストで分からないものを先に確かめる。

- [x] 許可していない人が、ゲームの画面、画像、`/api/` のどれも開けない（2026-12-30）。
- [x] Google に `openid` だけで要求して通る（2026-12-30）。Discord と GitHub の本人確認も成功。
- [x] 256KBのセーブの送信と取得の計算時間が、中央値で10ミリ秒を十分に下回り、`1102` のエラーが出ない。各20回で、送信は中央値3.6・最大5.7ミリ秒、取得は中央値3.4・最大14.0ミリ秒（超えたのは最初の1回だけ）、エラーは0件（2026-12-30）。512KBを各20回測ると、送信は中央値8.9・最大13.0ミリ秒、取得は中央値4.6・最大7.8ミリ秒だった（2026-12-30）。送信の余裕が少ないため、上限を512KBから256KBに下げた。
- [x] 同期1回で数えられる行数が、手元の D1 とほぼ合う。平均で読み取り13行、書き込み2.5行（2026-12-30）。
- [ ] Worker が検証用の D1 につながり、1時間ごとの確認が動いている。
- [x] 容量と回数の通知が Discord に届く。しきい値を一時的に下げて確かめた（2026-12-30）。
- [x] 記録に、認証コードの入った URL、トークン、Cookie、利用者 ID が残らない。ログイン、保存、ログインの失敗で確かめた（2026-12-30）。
- [x] API を止めても、ゲームで遊べて端末に保存でき、再開すると街がクラウドに届く（2026-12-30）。
- [x] 復元の手順を2回行い、アカウント、ログイン先、街の件数が合い、再ログインして街を開けた（2026-12-30）。API を止めていたのは、どちらも約6分半。
- [ ] 復元した後に、消した街、退会したアカウント、解除したログイン先が復活しない。手元の D1 のテストでは確かめた。

### 復元の手順書

[復元の手順](14-cloud-save-restore.md)を用意した。守ることは次の3つ。

- 控えたデータには利用者 ID が入る。管理者だけが読める場所に置き、復元が済んだら消す。
- 途中で失敗したら、API を止めたままにする。確認が全部済むまで再開しない。
- 対象のデータベース名と、復元前の状態に戻すための印（ブックマーク）を、始める前に控える。

## 4. 本番の前に

### 用意するもの

- [ ] 案内ページを公開する。[Google の本番には、所有を確認したドメインに置いたトップページ、プライバシーポリシー、利用規約が必要](https://support.google.com/cloud/answer/15549049)。ポリシーは、トップページと同意画面の両方からリンクする。
- [ ] Search Console で `poteto.eat` の所有を確認する。
- [ ] 問い合わせに返信する方法と、未成年の扱いを決める。
- [ ] 3つのサービスに、本番用のアプリを別に登録する。戻り先のホスト名は `cities.poteto.eat`。
- [ ] Google を「本番環境」にする。アプリ名を同意画面に出すには、ブランドの確認も受ける。
- [ ] 本番用の D1、秘密の値、Worker、1時間ごとの確認を作る。ここでも、最初に配信する前に `workers_dev` と `preview_urls` を無効にする。**カスタムドメインはまだつながない。**
- [ ] `main` への push で動く Pages の設定と、旧配信先用の `CNAME` を外す。

### 公開の承認を得る前に確かめること

- [ ] [公開構成の確認手順](../PUBLISHING.md#公開までの確認手順案)を最後まで行う。配布物の照合、切り戻しの試験、ポリシーと実際の動作の照合を含む。
- [ ] 3章の確認がすべて済んでいる。
- [ ] 公式資料を読み直し、変わった点を手順に反映する。

### 公開の承認を得た後

1. [回数の制限](https://developers.cloudflare.com/waf/rate-limiting-rules/)を1つ作る。無料プランではホスト名を条件に指定できないため、`poteto.eat` の全ホストの `/api/` に掛かる。先に、既存の規則と、`/api/` を使うほかのホストがないかを確かめる。数えるのは IP アドレスごと、期間は10秒。回数は、検証環境で通常の操作を測って決める。正しい利用者を止めてしまったら、規則を無効にする。
2. `cities.poteto.eat` を Worker につなぐ。**この時点でゲームが公開される。** 戻すときはドメインを外す。

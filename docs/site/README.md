# 案内ページ

2026-12-30 作成、**未公開**。ゲームと一緒に配信する静的なページ。見た目は [site.css](../../src/site.css)、紹介の画像はゲームの初期都市を写したもの。

| ページ | ファイル | 公開先 |
| --- | --- | --- |
| ゲームの紹介 | [about.html](../../about.html) | `https://cities.poteto.eat/about` |
| プライバシーポリシー | [privacy.html](../../privacy.html) | `https://cities.poteto.eat/privacy` |
| 利用規約 | [terms.html](../../terms.html) | `https://cities.poteto.eat/terms` |

`poteto.eat` は今、チームの GitHub へ転送している。ゲームのページをゲームと同じホストに置けば、この転送を変えずに済み、配信も1回で終わる。Google の審査では、所有を確認したドメインの下に、ログインしなくても読める紹介ページ、機能の説明、規約とポリシーへのリンクが要る。

## 根拠

法律上の最終判断ではない。公開前に最新の原文を読み直す。

| 書いたこと | 資料 |
| --- | --- |
| 運営者の氏名と住所、利用目的、請求の手続き、安全管理の措置、苦情の申出先。求めに応じて遅滞なく答える方法も認められる | [通則ガイドライン 3-8-1](https://www.ppc.go.jp/personalinfo/legal/guidelines_tsusoku/#a3-8-1) |
| 外国の事業者のクラウドを使うとき、事業者とサーバーの所在国を示す。サーバーの国を特定できなければ、その理由と参考情報を示す | [Q&A 10-25](https://www.ppc.go.jp/all_faq_index/faq1-q10-25/) |
| 子どもの同意。今の目安は12〜15歳以下で、保護者の同意が必要。2026年7月公布の改正法は16歳未満を対象にする（主な部分は公布から2年以内に施行） | [Q&A 1-62](https://www.ppc.go.jp/all_faq_index/faq1-q1-62/)・[改正法](https://www.ppc.go.jp/personalinfo/legal/r8kaiseihogohou/) |
| Google から受け取る情報の使い方、保存、共有、削除を書き、ログインの近くにも示す | [Google](https://developers.google.com/terms/api-services-user-data-policy) |

16歳未満の案内、ページの場所、メールを1年で消すことは、2026-12-30 に合意した。

Discord の開発者ポリシーは自動では開けなかった。公開前に人が読んで確かめる。

## 公開前に合わせること

- [x] 段階B2（画面と同期）の実装と、集める情報、消える時期、ボタンの名前を照合する。
- [ ] データベースの場所を、実際に作られた地域に合わせる。
- [x] **ログインのボタンの近くに**、保存する情報が利用者 ID だけであること、規約とポリシーへのリンク、16歳未満の人への案内を出す。確認画面の前に ID を一時的に保存するため、確認画面だけでは遅い。
- [x] ゲームのメニューから、3つのページを開けるようにする。
- [ ] Google の同意画面の設定に、紹介ページ、規約、ポリシーの URL を登録する。
<<<<<<< Updated upstream
- [x] 規約を守らない人のログインを止める方法と、止めた理由の表示を決める。[手順](../tasks/14-cloud-save-suspend.md)。
- [ ] Google のログインボタンを[表示の決まり](https://developers.google.com/identity/branding-guidelines)に合わせる。
=======
- [ ] 規約を守らない人のログインを止める方法と、止めた理由の表示を決める。今のサーバーにはない。
- [x] Google のログインボタンを[表示の決まり](https://developers.google.com/identity/branding-guidelines)に合わせる。ロゴは公式の配布物（signin-assets.zip、2026-12-31 取得）から切り出し、色と形は変えていない。文字だけは、Google Sans の代わりに端末の書体を使う。
>>>>>>> Stashed changes
- [ ] 請求や問い合わせに、誰がどう答えるかを決める。メールを1年で消す手順（送信済み、ごみ箱を含む）も決める。
- [ ] 制定日を入れる。

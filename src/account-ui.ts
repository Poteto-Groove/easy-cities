/** ログイン、アカウント、クラウドの街を選ぶ画面（仕様 docs/tasks/14-cloud-save.md の3〜5章）。 */
import { City } from "./city";
import {
  CHOICE,
  CONTACT,
  deviceText,
  NO_RECOVERY,
  OUTCOME_TEXT,
  PRIVACY,
  reasonText,
  statusText,
  swapText,
  TERMS,
  timeText,
} from "./account-text";
import {
  type Api,
  type Landing,
  loginUrl,
  type Me,
  type Provider,
  PROVIDER_NAMES,
  PROVIDERS,
  type Reason,
  type Summary,
} from "./cloud-api";
import { type CloudLink, readNote, writeNote } from "./cloud-link";
import type { CloudSync, Prompt, ReplacePlan } from "./cloud-sync";
import { monthText } from "./inventory-view";
import { compareCities, compareOverviews, download, overviewOf } from "./save-file";

type Host = {
  sync: CloudSync;
  api: Api;
  city: () => City;
  modal: (title: string, body: string) => void;
  /** 画面が開いているか。 */
  isOpen: () => boolean;
  closeModal: () => void;
  /** 都市メニューを開く。 */
  menu: () => void;
  toast: (text: string) => void;
  /** 別のページへ移る。 */
  go: (url: string) => void;
  now: () => number;
};
/** 本人確認から戻ったときに、続ける操作。 */
type Next = "leave" | `${"unlink" | "link"}:${Provider}`;

const DAY = 86_400_000;
const WARN_INTERVAL = 30 * DAY;
const MINUTE = 60_000;
/** 街を替える前に、クラウドの返事を待つ時間（ミリ秒）。過ぎたら、確かめられなかったものとして進む。 */
export const PLAN_TIMEOUT = 10_000;
const NEXT_KEY = "easy-cities-3d-account-next";
const NEXTS: Next[] = [
  "leave",
  ...PROVIDERS.flatMap((provider): Next[] => [`unlink:${provider}`, `link:${provider}`]),
];

const el = (id: string) => document.getElementById(id) as HTMLElement;
const checked = (id: string) => (el(id) as HTMLInputElement).checked;
const fmt = (n: number) => Math.round(n).toLocaleString("ja-JP");
const table = (heads: [string, string], rows: string[][]) =>
  `<table class="compare"><tr><td></td>${heads.map((head) => `<th>${head}</th>`).join("")}</tr>${rows
    .map(([name, a, b]) => `<tr><th>${name}</th><td>${a}</td><td>${b}</td></tr>`)
    .join("")}</table>`;
const check = (id: string, label: string, on = false) =>
  `<label class="pick"><input type="checkbox" id="${id}"${on ? " checked" : ""}><span>${label}</span></label>`;
const savedText = ({ savedAt }: Summary) => timeText(savedAt * 1000);
const previousNote = () =>
  `今の街は、このブラウザに1つだけ残します。都市メニューの「前の街に戻す」で戻せます。${
    City.hasPrevious ? "以前に残した街は、今の街に置き換わります。" : ""
  }`;

const promptKey = (prompt: Prompt) =>
  `${prompt.kind} ${prompt.account} ${prompt.kind === "keep" ? prompt.latest.generation : prompt.generation}`;

export function createAccountUi(host: Host) {
  const { sync, api } = host;
  let views = 0;
  /** 閉じたか、選ぶのを後にしたもの。同じことを、続けて自動では開かない。 */
  let shown = "";
  let lastStatus = "";

  /** 画面を出し、それがまだ開いているかを調べる関数を返す。 */
  function show(title: string, body: string): () => boolean {
    const id = `account-view-${++views}`;
    host.modal(
      title,
      `<div class="account" id="${id}" tabindex="-1">${body}<p id="account-error" role="alert"></p></div>`,
    );
    // 開いた直後の Space や Enter で、街を替えるボタンを押さない。
    el(id).focus({ preventScroll: true });
    return () => host.isOpen() && document.getElementById(id) !== null;
  }
  const error = (text: string): void => {
    el("account-error").textContent = text;
  };

  /** ボタンを押せないようにして処理し、画面が開いたままなら続きを行う。 */
  async function act<T>(
    alive: () => boolean,
    ids: string[],
    job: () => Promise<T>,
    done: (result: T) => void,
  ): Promise<void> {
    const buttons = ids.map((id) => el(id) as HTMLButtonElement);
    for (const button of buttons) button.disabled = true;
    error("");
    const result = await job();
    if (!alive()) return;
    for (const button of buttons) button.disabled = false;
    done(result);
  }

  // ---- 各サービスへ移る ----

  /** 移る前に端末へ保存する。保存できなければ、街を失うので移らない。 */
  function leaveFor(provider: Provider, purpose: "login" | "verify" | "link", next?: Next): void {
    if (City.saveBlocked)
      return error(
        "前の街を守るため、保存を止めています。先に都市メニューの「今すぐ保存」から再開してください。",
      );
    if (!host.city().save())
      return error(
        "この端末に保存できないため、移動できません。先に都市メニューの「ファイルに保存」で、今の街を残してください。",
      );
    try {
      if (next) sessionStorage.setItem(NEXT_KEY, next);
      else sessionStorage.removeItem(NEXT_KEY);
    } catch {
      // 覚えられなければ、戻ってからアカウント画面で選び直してもらう。
    }
    host.go(loginUrl(provider, purpose));
  }
  function takeNext(): Next | null {
    try {
      const value = sessionStorage.getItem(NEXT_KEY);
      sessionStorage.removeItem(NEXT_KEY);
      return NEXTS.find((next) => next === value) ?? null;
    } catch {
      return null;
    }
  }
  const providerButtons = (providers: readonly Provider[], label: (name: string) => string) =>
    `<p class="providers">${providers
      .map((id) => `<button id="go-${id}">${label(PROVIDER_NAMES[id])}</button>`)
      .join(" ")}</p>`;
  function bindProviders(
    providers: readonly Provider[],
    purpose: "login" | "verify" | "link",
    next?: (provider: Provider) => Next | undefined,
  ): void {
    for (const id of providers) el(`go-${id}`).onclick = () => leaveFor(id, purpose, next?.(id));
  }

  // ---- ログインと登録 ----

  function login(note = ""): void {
    show(
      "ログイン",
      `${note && `<p class="account-alert">${note}</p>`}
      <p>ログインすると、ほかの端末でも同じ街の続きを遊べます。ログインしなくても、今と同じように遊べます。</p>
      <p>各サービスから受け取って保存するのは、利用者 ID だけです。名前とメールアドレスは保存しません。先に${TERMS}と${PRIVACY}をお読みください。</p>
      <p><strong>16歳未満の方は、保護者の同意をもらってから、ボタンを押してください。</strong></p>
      ${providerButtons(PROVIDERS, (name) => `${name} でログイン`)}`,
    );
    bindProviders(PROVIDERS, "login");
  }

  /** 初めてのログイン先。同意するまで、アカウントは作られない。 */
  function register(provider: Provider, pending: string): void {
    const name = PROVIDER_NAMES[provider];
    const others = PROVIDERS.filter((id) => id !== provider);
    const alive = show(
      "新しく登録しますか？",
      `<p>${name} でのログインは初めてです。登録すると、街をクラウドに保存し、ほかの端末でも続きを遊べます。</p>
      <p class="account-alert">${NO_RECOVERY}登録した後に、2つ目のログイン先を追加できます。都市メニューの「ファイルに保存」も備えになります。</p>
      ${check("agree", "復旧できないことを確かめました")}
      ${check("terms", `${TERMS}と${PRIVACY}に同意します。16歳未満の場合は、保護者の同意ももらいました`)}
      <p><button id="register" class="main" disabled>登録する</button> <button id="cancel">やめる</button></p>
      <h3>登録したことがある場合</h3>
      <p>前に使ったログイン先で入ると、クラウドの街の続きを遊べます。</p>
      ${providerButtons(others, (other) => `${other} でログイン`)}
      <small>${name} から受け取って保存するのは、利用者 ID だけです。</small>`,
    );
    const button = el("register") as HTMLButtonElement;
    const ready = () => void (button.disabled = !checked("agree") || !checked("terms"));
    for (const id of ["agree", "terms"]) el(id).onchange = ready;
    el("cancel").onclick = host.closeModal;
    bindProviders(others, "login");
    button.onclick = () =>
      void act(
        alive,
        ["register"],
        async () => {
          const result = await api.register(pending);
          // 画面を閉じていても、登録できていれば同期を始める。
          if (result.ok) {
            writeNote({ warnedAt: host.now() });
            void sync.registered(result.value);
          }
          return result;
        },
        (result) => {
          if (result.ok) return second(provider);
          if (result.reason === "pending-invalid") return login(reasonText(result.reason));
          // 送っている間に、同意を外していることがある。
          ready();
          error(
            result.reason === "unavailable"
              ? "登録できたかを確かめられませんでした。通信を確かめて、もう一度ログインしてください。"
              : reasonText(result.reason),
          );
        },
      );
  }

  /** 登録した直後に、2つ目のログイン先を勧める。 */
  function second(first: Provider): void {
    const others = PROVIDERS.filter((id) => id !== first);
    show(
      "登録しました",
      `<p>2つ目のログイン先を追加しませんか？ ${PROVIDER_NAMES[first]} を使えなくなっても、もう1つのログイン先で街の続きを遊べます。</p>
      ${providerButtons(others, (name) => `${name} を追加`)}
      <p><button id="later">あとで</button></p>
      <small>都市メニューの「アカウント」から、いつでも追加できます。</small>`,
    );
    bindProviders(others, "link", (id) => `link:${id}`);
    el("later").onclick = host.closeModal;
  }

  // ---- アカウント ----

  const statusList = () =>
    `<dl class="stock-list"><div><dt>端末</dt><dd>${deviceText(host.city().savedAt)}</dd></div>
    <div><dt>クラウド</dt><dd>${statusText(sync.status)}</dd></div></dl>`;
  /** 同期の様子と、今できること。都市メニューとアカウントの画面で使う。 */
  function statusHtml(): string {
    const { status } = sync;
    const { kind } = status;
    if (kind === "signed-out") return host.city().link || status.expired ? statusList() : "";
    const button =
      kind === "choose" || kind === "choose-keep"
        ? '<button id="cloud-choose" class="main">街を選ぶ</button>'
        : kind === "empty"
          ? '<button id="cloud-send">この端末の街を送る</button>'
          : `<button id="cloud-sync"${
              ["unsupported", "blocked", "checking", "syncing"].includes(kind) ? " disabled" : ""
            }>今すぐ同期</button>`;
    return `${statusList()}<p>${button}</p>`;
  }
  function bindStatus(): void {
    const on = (id: string, run: () => void) => {
      const button = document.getElementById(id);
      if (button) button.onclick = run;
    };
    on("cloud-choose", () => choose());
    on("cloud-sync", () => void sync.syncNow());
    on("cloud-send", () => void sync.sendAgain());
  }
  /** 同期が進むたびに呼ばれる。中のボタンのフォーカスを失わないよう、変わったときだけ書き直す。 */
  function refreshStatus(): void {
    const box = document.getElementById("cloud-status");
    if (!box || !host.isOpen()) return;
    const html = statusHtml();
    if (html === lastStatus) return;
    box.innerHTML = lastStatus = html;
    bindStatus();
  }

  /** 都市メニューの欄。表示したら bindMenu を呼ぶ。 */
  function menuSection(): string {
    lastStatus = statusHtml();
    const signedOut = sync.status.kind === "signed-out";
    const lead =
      signedOut && !lastStatus
        ? "<p>ログインすると、ほかの端末でも同じ街の続きを遊べます。ログインしなくても、今と同じように遊べます。</p>"
        : "";
    return `<h3>クラウドセーブ</h3>${lead}${warning()}<div id="cloud-status">${lastStatus}</div>
    <p><button id="account">${signedOut ? "ログイン" : "アカウント"}</button></p>`;
  }
  function bindMenu(): void {
    bindStatus();
    el("account").onclick = () => void open();
  }
  /** ログイン先が1つだけの間、30日に1回、都市メニューで知らせる。 */
  function warning(): string {
    if (sync.me?.providers.length !== 1) return "";
    const now = host.now();
    const since = now - readNote().warnedAt;
    // ほかの画面から都市メニューに戻ったときは、続けて出す。
    if (since >= WARN_INTERVAL) writeNote({ warnedAt: now });
    else if (since > MINUTE) return "";
    return `<p class="account-alert">ログイン先が1つだけです。${NO_RECOVERY}「アカウント」から、2つ目を追加してください。</p>`;
  }

  /** アカウントの画面を開く。ここでは、ログインしたことのない端末でも通信する。 */
  async function open(note = ""): Promise<void> {
    if (sync.me) {
      account(sync.me, note);
      const { account: who } = sync.me;
      const before = accountKey(sync.me);
      const alive = opened;
      await sync.refresh();
      if (!alive()) return;
      if (sync.me && accountKey(sync.me) === before) return refreshStatus();
      if (sync.me && sync.me.account !== who) note = reasonText("account-changed");
    } else {
      const alive = show("アカウント", "<p>クラウドを確かめています…</p>");
      await sync.refresh();
      if (!alive()) return;
    }
    if (sync.me) return account(sync.me, note);
    const { status } = sync;
    if (status.kind === "signed-out")
      return login(
        note ||
          (status.expired ? "ログインの期限が切れました。もう一度ログインしてください。" : ""),
      );
    show(
      "アカウント",
      `<p>クラウドにつながりません。ログインしなくても、今と同じように遊べます。この端末への保存も続きます。</p>
      <p><button id="retry">もう一度試す</button> <button id="back">都市メニューに戻る</button></p>`,
    );
    el("retry").onclick = () => void open(note);
    el("back").onclick = host.menu;
  }
  const accountKey = ({ account: id, providers }: Me) => `${id} ${providers.join()}`;
  let opened: () => boolean = () => false;

  function account({ account: who, providers }: Me, note = ""): void {
    // 開いている間に別の人に替わったら、その人の街やログイン先を操作させない。
    const own = (run: () => void) => () =>
      sync.me && sync.me.account !== who ? void open(reasonText("account-changed")) : run();
    lastStatus = statusHtml();
    const missing = PROVIDERS.filter((id) => !providers.includes(id));
    const only = providers.length === 1;
    opened = show(
      "アカウント",
      `<button id="back" class="to-menu">‹ 都市メニュー</button>
      ${note && `<p class="account-alert" role="status">${note}</p>`}
      <div id="cloud-status">${lastStatus}</div>
      <p><button id="history">履歴から戻す</button></p>
      <h3>ログイン先</h3>
      ${only ? `<p class="account-alert">ログイン先が1つだけです。${NO_RECOVERY}2つ目を追加してください。</p>` : `<p>どのログイン先でも、同じ街の続きを遊べます。すべて使えなくなると、クラウドの街を取り戻せません。運営も復旧できません。</p>`}
      <dl class="stock-list">${providers
        .map(
          (id) =>
            `<div><dt>${PROVIDER_NAMES[id]}</dt><dd><button id="unlink-${id}"${only ? " disabled" : ""}>解除</button></dd></div>`,
        )
        .join("")}</dl>
      ${only ? "<small>最後の1つは解除できません。</small>" : ""}
      ${missing.length ? providerButtons(missing, (name) => `${name} を追加`) : ""}
      <h3>そのほか</h3>
      <p>都市メニューの「ファイルに保存」で、街をファイルにも残せます。</p>
      <p><button id="logout">ログアウト</button> <button id="delete-cloud">クラウドの街を消す</button> <button id="leave">退会</button></p>`,
    );
    bindStatus();
    el("back").onclick = host.menu;
    el("history").onclick = own(() => void history());
    for (const id of providers) el(`unlink-${id}`).onclick = own(() => unlink(id));
    for (const id of missing)
      el(`go-${id}`).onclick = own(() => leaveFor(id, "link", `link:${id}`));
    el("logout").onclick = own(logout);
    el("delete-cloud").onclick = own(deleteCloud);
    el("leave").onclick = own(leave);
  }

  /** 操作に失敗したとき。アカウントが替わったか期限が切れたら、開き直す。 */
  async function fail(alive: () => boolean, reason: Reason, next: Next): Promise<void> {
    if (reason === "verify-required") return verify(next);
    if (reason === "signed-out" || reason === "account-changed" || reason === "not-linked") {
      if (reason === "signed-out") sync.signedOut(true);
      if (alive()) await open(reasonText(reason));
      return;
    }
    error(reasonText(reason));
  }

  /** 追加、解除、退会の前の本人確認。 */
  function verify(next: Next | null, note = ""): void {
    const providers = sync.me?.providers ?? [];
    show(
      "本人確認",
      `${note && `<p class="account-alert">${note}</p>`}
      <p>ログイン先の追加と解除、退会の前に、もう一度、本人確認をします。登録済みのログイン先を選んでください。確認は10分間有効です。</p>
      ${providerButtons(providers, (name) => `${name} で確認`)}
      <p><button id="back">戻る</button></p>`,
    );
    bindProviders(providers, "verify", () => next ?? undefined);
    el("back").onclick = () => void open();
  }

  /** 追加の確認待ち。押すまで追加しない。 */
  function link(provider: Provider, pending: string): void {
    const name = PROVIDER_NAMES[provider];
    const { me } = sync;
    if (!me) return void open();
    const alive = show(
      `${name} を追加しますか？`,
      `<p>追加すると、${name} でも、このアカウントにログインできます。今のログイン先：${me.providers.map((id) => PROVIDER_NAMES[id]).join("、")}</p>
      <p><button id="link" class="main">追加する</button> <button id="cancel">やめる</button></p>`,
    );
    el("cancel").onclick = host.closeModal;
    el("link").onclick = () =>
      void act(
        alive,
        ["link"],
        () => api.link(me.account, pending),
        (result) => {
          if (!result.ok) {
            if (result.reason === "pending-invalid") return void open(reasonText(result.reason));
            return void fail(alive, result.reason, `link:${provider}`);
          }
          void open(`${name} を追加しました。`);
        },
      );
  }

  function unlink(provider: Provider): void {
    const { me } = sync;
    if (!me) return void open();
    const name = PROVIDER_NAMES[provider];
    const rest = me.providers.filter((id) => id !== provider);
    const last = rest.length === 1;
    const alive = show(
      `${name} を解除しますか？`,
      `<p>${name} では、このアカウントにログインできなくなります。残るログイン先：${rest.map((id) => PROVIDER_NAMES[id]).join("、")}</p>
      ${last ? `<p class="account-alert">ログイン先が ${PROVIDER_NAMES[rest[0]]} だけになります。${NO_RECOVERY}</p>${check("agree", "復旧できないことを確かめました")}` : ""}
      ${check("others", "ほかの端末もログアウトする", true)}
      <small>この端末のログインは続きます。知らない人が使っていたログイン先を外すときは、選んだままにしてください。</small>
      <p><button id="unlink" class="main"${last ? " disabled" : ""}>解除する</button> <button id="cancel">やめる</button></p>`,
    );
    const button = el("unlink") as HTMLButtonElement;
    if (last) el("agree").onchange = () => (button.disabled = !checked("agree"));
    el("cancel").onclick = () => void open();
    button.onclick = () =>
      void act(
        alive,
        ["unlink"],
        () => api.unlink(me.account, provider, !checked("others")),
        (result) => {
          if (!result.ok) return void fail(alive, result.reason, `unlink:${provider}`);
          void open(`${name} を解除しました。`);
        },
      );
  }

  function logout(): void {
    const who = sync.me?.account ?? "";
    const alive = show(
      "ログアウトしますか？",
      `<p>この端末の街は残り、ログインしなくても遊べます。クラウドとの同期は止まります。</p>
      ${sync.status.kind === "synced" ? "" : '<p class="account-alert">この端末に、まだ同期していない分があるかもしれません。</p>'}
      <p><button id="logout-here">この端末だけログアウト</button></p>
      <p><button id="logout-all">すべての端末からログアウト</button></p>
      <p><button id="cancel">やめる</button></p>`,
    );
    const finish = (result: Awaited<ReturnType<Api["logout"]>>) => {
      // すでにログアウトしていれば、目的は済んでいる。
      if (!result.ok && result.reason !== "signed-out") {
        if (result.reason === "account-changed") return void open(reasonText(result.reason));
        return error(`まだログアウトしていません。${reasonText(result.reason)}`);
      }
      sync.signedOut(false);
      show(
        "ログアウトしました",
        `<p>この端末の街は残っています。</p>
        <p class="account-alert">ほかの人も使う端末では、Google、Discord、GitHub のサイトからもログアウトしてください。ログインしたままだと、ほかの人がこのアカウントに入れることがあります。</p>
        <p><button id="done">閉じる</button></p>`,
      );
      el("done").onclick = host.closeModal;
    };
    const ids = ["logout-here", "logout-all"];
    el("logout-here").onclick = () => void act(alive, ids, () => api.logout(), finish);
    el("logout-all").onclick = () => void act(alive, ids, () => api.logoutAll(who), finish);
    el("cancel").onclick = () => void open();
  }

  /** 消せなかったときは、消えたように見せない。 */
  const notDeleted = (what: string, reason: Reason) =>
    reason === "daily-limit"
      ? `まだ${what}いません。クラウドの今日の無料枠を使い切りました。日本時間の午前9時を過ぎてから、もう一度押すか、${CONTACT} にお問い合わせください。`
      : reason === "unavailable"
        ? `${what}いるかを確かめられませんでした。通信を確かめて、もう一度お試しください。`
        : `まだ${what}いません。${reasonText(reason)}`;

  function deleteCloud(): void {
    const { me } = sync;
    if (!me) return void open();
    const alive = show(
      "クラウドの街を消しますか？",
      `<p>クラウドの街と履歴を、すべて消します。消した街は戻せません。この端末の街は残ります。</p>
      <p>消した後は、この端末の街を自動では送りません。ほかの端末の街も、消えたことを知らせてから、送るかを選んでもらいます。</p>
      <small>障害に備えた控えには、最長7日間残ります。</small>
      <p><button id="delete" class="main">消す</button> <button id="cancel">やめる</button></p>`,
    );
    el("cancel").onclick = () => void open();
    el("delete").onclick = () =>
      void act(
        alive,
        ["delete"],
        () => sync.deleteCloud(me),
        (result) => {
          if (result.done) return void open("クラウドの街と履歴を消しました。");
          const { fault } = result;
          if (fault === "changed")
            return void open(
              "確かめている間に、クラウドの街かアカウントが変わりました。まだ消していません。",
            );
          if (fault === "signed-out" || fault === "account-changed")
            return void open(notDeleted("消して", fault));
          error(notDeleted("消して", fault));
        },
      );
  }

  function leave(): void {
    const { me } = sync;
    if (!me) return void open();
    const alive = show(
      "退会しますか？",
      `<p>アカウント、ログイン先、クラウドの街と履歴を、すべて消します。元には戻せません。この端末の街は残り、ログインしなくても遊べます。</p>
      <small>障害に備えた控えには、最長7日間残ります。消したことを確かめるための記録は8日間、その控えにはさらに7日間残ります。</small>
      ${check("agree", "クラウドの街を取り戻せないことを確かめました")}
      <p><button id="leave" class="main" disabled>退会する</button> <button id="cancel">やめる</button></p>`,
    );
    const button = el("leave") as HTMLButtonElement;
    el("agree").onchange = () => (button.disabled = !checked("agree"));
    el("cancel").onclick = () => void open();
    button.onclick = () =>
      void act(
        alive,
        ["leave"],
        async () => {
          const result = await api.leave(me.account);
          if (result.ok) sync.forget();
          return result;
        },
        (result) => {
          if (result.ok) {
            show(
              "退会しました",
              `<p>クラウドの街とアカウントを消しました。この端末の街は残っています。</p><p><button id="done">閉じる</button></p>`,
            );
            el("done").onclick = host.closeModal;
            return;
          }
          const { reason } = result;
          if (["verify-required", "signed-out", "account-changed"].includes(reason))
            return void fail(alive, reason, "leave");
          error(notDeleted("退会して", reason));
        },
      );
  }

  // ---- どの街で続けるか ----

  /** 同期が選択を待っていれば開く。 */
  function choose(note = ""): void {
    const { prompt } = sync;
    if (!prompt) return void open(note);
    shown = promptKey(prompt);
    if (prompt.kind === "keep") return chooseKeep(prompt, note);
    if (prompt.kind === "send") return chooseSend(prompt, note);
    const { save } = prompt;
    // 後にして遊んだ分があれば、端末の街も進んでいる。
    const kind = prompt.kind === "ahead" && sync.dirty ? "diverged" : prompt.kind;
    const [title, text] = CHOICE[kind];
    const city = host.city();
    const rows: string[][] = [
      ...compareOverviews(overviewOf(city), save),
      [
        "保存日時",
        city.savedAt === null ? "記録がありません" : timeText(city.savedAt),
        savedText(save),
      ],
    ];
    const alive = show(
      title,
      `${note && `<p class="account-alert" role="status">${note}</p>`}<p>${text}</p>
      ${table(["この端末", "クラウド"], rows)}
      <p><button id="use-cloud">クラウドの街に替える</button></p>
      <small>${previousNote()}</small>
      <p><button id="use-device">この端末の街で続ける</button></p>
      <small>この端末の街を送り、クラウドの街は、履歴に印を付けて1つ残します。前に印を付けて残した街があれば、消えます。</small>
      <p><button id="later">あとで決める</button></p>`,
    );
    const ids = ["use-cloud", "use-device"];
    el("later").onclick = host.closeModal;
    el("use-device").onclick = () =>
      void act(
        alive,
        ids,
        () => sync.chooseDevice(prompt),
        (done) => chosen(done, "この端末の街で続けます", prompt),
      );
    el("use-cloud").onclick = () =>
      void act(
        alive,
        ids,
        () => sync.chooseCloud(alive, prompt),
        (result) => {
          if (result.done) return host.closeModal();
          const { fault, lost } = result;
          if (fault === "changed") return choose(swapText(fault));
          if (fault === "signed-out" || fault === "account-changed")
            return void open(swapText(fault));
          failedSwap(fault === "closed" ? "" : swapText(fault), lost);
        },
      );
  }
  /** 選んだことを端末に残せたか。送れたかは、同期の表示で分かる。 */
  function chosen(done: boolean, text: string, seen: Prompt): void {
    if (!done && !sync.shows(seen)) return choose(swapText("changed"));
    if (!done)
      return error("この端末に保存できないため、変えませんでした。空き容量を確認してください。");
    host.closeModal();
    const { kind } = sync.status;
    host.toast(
      kind === "synced" ? `${text}。クラウドと同期しました` : `${text}。つながったら同期します`,
    );
  }
  function failedSwap(text: string, lost?: string): void {
    error(text);
    if (lost === undefined) return;
    el("account-error").innerHTML =
      `${text}<br>以前に残した街が、ブラウザから消えました。今ならファイルに残せます。<br><button id="lost">以前の街をファイルに保存</button>`;
    el("lost").onclick = () => download(lost, "easy-cities-3d-previous.json");
  }

  function chooseSend(prompt: Extract<Prompt, { kind: "send" }>, note: string): void {
    const { why } = prompt;
    const deleted = why === "deleted";
    const alive = show(
      deleted ? "クラウドの街が消されています" : "この端末の街を、クラウドに送りますか？",
      `${note && `<p class="account-alert" role="status">${note}</p>`}
      <p>${deleted ? "ほかの端末で、クラウドの街が消されました。この端末の街は残っています。クラウドにもう一度送りますか？" : "この端末の街は、前に別のアカウントで同期していました。今のアカウントのクラウドに、街はまだありません。"}</p>
      <p><button id="use-device">この端末の街を送る</button> <button id="later">${deleted ? "送らない" : "あとで決める"}</button></p>
      <small>${deleted ? "送らないと、この端末にだけ保存します。後から、アカウントの画面で送れます。" : "選ぶまで、この端末にだけ保存します。"}</small>`,
    );
    el("use-device").onclick = () =>
      void act(
        alive,
        ["use-device"],
        () => sync.chooseDevice(prompt),
        (done) => chosen(done, "この端末の街で続けます", prompt),
      );
    el("later").onclick = () => {
      if (deleted && !sync.shows(prompt)) return choose(swapText("changed"));
      if (deleted && !sync.decline(prompt))
        return error("この端末に保存できないため、変えませんでした。空き容量を確認してください。");
      host.closeModal();
    };
  }

  // ---- 街を入れ替えるとき、クラウドに残す街 ----

  /** クラウドの2つの街を並べ、どちらを残すかを選ぶ欄。最初は、人口の多い方を選んでおく。 */
  function keepHtml(latest: Summary, kept: Summary): string {
    const keepLatest = latest.population >= kept.population;
    const rows = [
      ["人口", `${fmt(latest.population)}人`, `${fmt(kept.population)}人`],
      ["年月", monthText(latest.month), monthText(kept.month)],
      ["保存日時", savedText(latest), savedText(kept)],
    ];
    const radio = (id: string, on: boolean, label: string, note: string) =>
      `<label class="pick"><input type="radio" name="keep" id="${id}"${on ? " checked" : ""}><span>${label}<small>${note}</small></span></label>`;
    return `<p>クラウドに印を付けて残せる街は1つです。どちらを残すかを選んでください。</p>
      ${table(["今のクラウドの街", "前に残した街"], rows)}
      ${radio("keep-latest", keepLatest, "今のクラウドの街を残す", "前に残した街は消えます。")}
      ${radio("keep-kept", !keepLatest, "前に残した街をそのままにする", "今のクラウドの街は履歴に入り、間引きで消えることがあります。")}`;
  }
  /** 確かめられないうちに街を入れ替えていた。つながったので、残す街を選んでもらう。 */
  function chooseKeep(prompt: Extract<Prompt, { kind: "keep" }>, note: string): void {
    const { latest, kept } = prompt;
    const alive = show(
      "クラウドに残す街を選んでください",
      `${note && `<p class="account-alert" role="status">${note}</p>`}
      <p>この端末の街を入れ替えました。選ぶまで同期を止め、この端末にだけ保存します。</p>
      ${keepHtml(latest, kept)}
      <p><button id="keep" class="main">決めて同期する</button> <button id="later">あとで決める</button></p>`,
    );
    el("later").onclick = host.closeModal;
    el("keep").onclick = () => {
      const keepLatest = checked("keep-latest");
      void act(
        alive,
        ["keep"],
        () => sync.chooseKeep(keepLatest, prompt),
        (done) => chosen(done, "残す街を決めました", prompt),
      );
    };
  }

  /**
   * 街を替える確認画面に、クラウドに残す街の欄を出す。確かめている間は、ボタンを押せないようにする。
   * 返す関数は、押したときに、替えた後の街に付けるひも付けを求める。
   */
  function plan(boxId: string, buttonId: string): () => CloudLink | null {
    // ひも付いていない街では、何も出さず、何も待たない。
    if (!host.city().link) return () => null;
    const box = el(boxId);
    const button = el(buttonId) as HTMLButtonElement;
    let result: ReplacePlan = { kind: "later" };
    button.disabled = true;
    box.innerHTML = "<p>クラウドの街を確かめています…</p>";
    const settle = (found: ReplacePlan) => {
      // 別の画面に移っていれば、何もしない。
      if (document.getElementById(boxId) !== box) return;
      result = found;
      box.innerHTML = planHtml(found);
      button.disabled = false;
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    void Promise.race([
      sync.prepareReplace(),
      new Promise<ReplacePlan>((resolve) => {
        timer = setTimeout(() => resolve({ kind: "later" }), PLAN_TIMEOUT);
      }),
    ]).then((found) => {
      clearTimeout(timer);
      settle(found);
    });
    return () => sync.linkFor(result, result.kind === "choose" && checked("keep-latest"));
  }
  function planHtml(found: ReplacePlan): string {
    if (found.kind === "local" || found.kind === "empty") return "";
    if (found.kind === "later")
      return `<p class="account-alert">クラウドの街を確かめられないため、この端末の街だけを替えます。クラウドの街はそのままにして、同期を止めます。確かめられたときに、必要なら残す街を選んでもらいます。</p>`;
    const { latest, stale } = found;
    const note = stale
      ? `<p class="account-alert">この端末の最新の分を、クラウドに送れませんでした。クラウドに残る今の街は、最後に同期した時点（${savedText(latest)}）のものです。</p>`
      : "";
    return found.kind === "choose"
      ? `${note}${keepHtml(latest, found.kept)}`
      : `${note}<p>今のクラウドの街は、印を付けて残します。アカウントの「履歴から戻す」で戻せます。</p>`;
  }

  // ---- 履歴 ----

  async function history(note = ""): Promise<void> {
    if (!sync.canRestore)
      return error(
        sync.prompt
          ? "先に、どちらの街で続けるかを選んでください。"
          : "クラウドの街を確かめてから、もう一度お試しください。",
      );
    const alive = show("履歴から戻す", "<p>履歴を確かめています…</p>");
    const result = await sync.history();
    if (!alive()) return;
    if (!result.ok) return open(reasonText(result.reason));
    const { saves } = result;
    const label = (save: Summary, i: number) =>
      i === 0 ? "今のクラウドの街" : save.kept ? "印を付けて残した街" : "";
    const listed = show(
      "履歴から戻す",
      `<button id="back" class="to-menu">‹ アカウント</button>
      ${note && `<p class="account-alert" role="status">${note}</p>`}
      <p>戻す街を選んでください。次の画面で、今の街と見比べられます。5分前の街には戻せません。残るのは、約1時間おきの街です。</p>
      <div class="history">${saves
        .map(
          (save, i) =>
            `<button id="history-${i}">${savedText(save)}<small>${monthText(save.month)}　人口 ${fmt(save.population)}人${label(save, i) && `　${label(save, i)}`}</small></button>`,
        )
        .join("")}</div>`,
    );
    el("back").onclick = () => void open();
    const ids = saves.map((_, i) => `history-${i}`);
    saves.forEach((save, i) => {
      el(ids[i]).onclick = () =>
        void act(
          listed,
          ids,
          () => sync.openHistory(save.generation),
          (found) => {
            if (found.done) return restore(found.city, save);
            if (found.fault === "signed-out" || found.fault === "account-changed")
              return void open(swapText(found.fault));
            error(
              found.fault === "no-save"
                ? "この街は、履歴からなくなりました。一覧を開き直してください。"
                : swapText(found.fault),
            );
          },
        );
    });
  }
  function restore(next: City, save: Summary): void {
    const alive = show(
      "この街に戻しますか？",
      `${table(["今の街", "履歴の街"], [...compareCities(host.city(), next)])}
      <p>クラウドに保存した日時：${savedText(save)}</p>
      <p>${previousNote()}</p>
      <p><button id="restore" class="main">この街に戻す</button> <button id="cancel">やめる</button></p>`,
    );
    el("cancel").onclick = () => void history();
    el("restore").onclick = () =>
      void act(
        alive,
        ["restore"],
        () => sync.restore(next),
        (result) => {
          if (result.done) return host.closeModal();
          if (result.fault === "changed") return void open(swapText(result.fault));
          failedSwap(swapText(result.fault), result.lost);
        },
      );
  }

  // ---- 始めるとき ----

  /** 遊べるようになったとき。landing は、ログインから戻ったときの結果。 */
  async function start(landing: Landing | null): Promise<void> {
    const next = takeNext();
    if (!landing) return sync.start();
    const { outcome, provider } = landing;
    if (outcome === "register") {
      void sync.start();
      return register(provider, landing.pending);
    }
    const name = PROVIDER_NAMES[provider];
    if (outcome === "logged-in" || outcome === "verified" || outcome === "link") {
      host.toast("ログインを確かめています…");
      await sync.refresh();
      if (!sync.me)
        return login(
          sync.status.kind === "signed-out"
            ? "ログインを確かめられませんでした。ブラウザが Cookie を止めていないかを確かめて、もう一度お試しください。"
            : reasonText("unavailable"),
        );
      if (outcome === "link") return link(provider, landing.pending);
      if (outcome === "logged-in") {
        // 選ぶことがあれば、その画面を先に出す。
        host.toast(sync.prompt ? "ログインしました" : "ログインしました。クラウドと同期します");
        return;
      }
      return resume(next);
    }
    const note = OUTCOME_TEXT[outcome](name);
    if (!readNote().signedIn) {
      void sync.start();
      return login(note);
    }
    await sync.refresh();
    if (!sync.me) return open(note);
    if (outcome === "verify-required") return verify(`link:${provider}`, note);
    if (outcome === "not-linked") return verify(next, note);
    return open(note);
  }
  /** 本人確認の後で、続きの画面を開く。押すまでは、何も変えない。 */
  function resume(next: Next | null): void {
    if (next === "leave") return leave();
    const [kind, provider] = (next ?? "").split(":") as [string, Provider | undefined];
    const linked = provider !== undefined && sync.me?.providers.includes(provider);
    if (kind === "unlink" && linked && (sync.me?.providers.length ?? 0) > 1)
      return unlink(provider);
    if (kind === "link" && provider !== undefined && !linked) return linkNext(provider);
    void open("本人確認ができました。10分以内に、続きの操作をしてください。");
  }
  function linkNext(provider: Provider): void {
    const name = PROVIDER_NAMES[provider];
    show(
      `${name} を追加します`,
      `<p>本人確認ができました。続けて、追加する ${name} のアカウントでログインしてください。戻った画面で「追加する」を押すまで、追加しません。</p>
      ${providerButtons([provider], () => `${name} に進む`)}
      <p><button id="back">やめる</button></p>`,
    );
    bindProviders([provider], "link", (id) => `link:${id}`);
    el("back").onclick = () => void open();
  }

  return {
    start,
    menuSection,
    bindMenu,
    plan,
    refreshStatus,
    /** まだ見せていない選択があれば開く。遊んでいる途中では、街を替えずに聞くだけ。 */
    offer(): void {
      if (sync.prompt && promptKey(sync.prompt) !== shown) choose();
    },
  };
}

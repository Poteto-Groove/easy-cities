/** ログインとクラウドセーブの画面で使う文言。 */
import type { Outcome, Reason } from "./cloud-api";
import type { Prompt, SwapFault, SyncReason, SyncStatus } from "./cloud-sync";

export const CONTACT = "contact@poteto.eat";

/** 端末の時刻での日時。 */
export const timeText = (ms: number) =>
  new Date(ms).toLocaleString("ja-JP", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

export const deviceText = (savedAt: number | null) =>
  savedAt === null ? "まだ保存していません" : `この端末に保存しました（${timeText(savedAt)}）`;

const failedText = (reason: SyncReason, until: number | null): string => {
  const at = until === null ? "" : timeText(until);
  switch (reason) {
    case "sync-limit":
      return `今日の同期の上限（300回）に達しました。端末には保存しています。${at}より後に、また同期します`;
    case "daily-limit":
      return `クラウドに保存できません。端末には保存しています。${at}より後に、また同期します`;
    case "storage-full":
      return "クラウドに保存できません。端末には保存しています";
    case "too-large":
      return "街のデータが大きすぎて、クラウドに保存できません。端末には保存しています";
    case "device":
      return "この端末に保存できないため、同期を止めています。ブラウザの空き容量を確認してください";
    default:
      return "クラウドにつながりません。端末には保存しています。間をあけて、自動でもう一度試します";
  }
};

export function statusText(status: SyncStatus): string {
  switch (status.kind) {
    case "signed-out":
      return status.expired
        ? "ログインの期限が切れました。この端末にだけ保存しています"
        : "ログインしていません。この端末にだけ保存しています";
    case "unsupported":
      return "このブラウザでは、クラウドの同期を使えません。この端末にだけ保存しています";
    case "checking":
      return "クラウドを確かめています…";
    case "syncing":
      return "クラウドと同期しています…";
    case "choose":
      return "どちらの街で続けるかを選ぶまで、同期を止めています";
    case "choose-keep":
      return "クラウドに残す街を選ぶまで、同期を止めています";
    case "empty":
      return "クラウドに街はありません。この端末にだけ保存しています";
    case "blocked":
      return "前の街を守るため、保存を止めています。再開するまで同期しません";
    case "synced":
      return `クラウドと同期しました（${timeText(status.at)}）`;
    case "waiting":
      return status.at === null
        ? "まだクラウドと同期していません"
        : `未同期の分があります。最後の同期は ${timeText(status.at)}`;
    case "failed":
      return failedText(status.reason, status.until);
  }
}

/** アカウントの操作に失敗したとき。 */
export function reasonText(reason: Reason): string {
  switch (reason) {
    case "signed-out":
      return "ログインの期限が切れました。もう一度ログインしてください。";
    case "account-changed":
      return "別のタブで、別のアカウントに替わりました。内容を確かめて、もう一度お試しください。";
    case "pending-invalid":
      return "確認の期限が切れたか、別のタブで操作がありました。ログインからやり直してください。";
    case "verify-required":
      return "もう一度、本人確認が必要です。";
    case "last-login":
      return "最後の1つは解除できません。";
    case "not-linked":
      return "このログイン先は、すでに解除されています。";
    case "registration-closed":
      return "ただいま新しい登録を止めています。ログインしなくても、今と同じように遊べます。";
    case "daily-limit":
      return "クラウドの今日の無料枠を使い切りました。日本時間の午前9時を過ぎてから、もう一度お試しください。";
    case "storage-full":
      return "クラウドの空きがないため、できませんでした。";
    default:
      return "クラウドにつながりませんでした。通信を確かめて、もう一度お試しください。";
  }
}

/** 街を替えられなかった理由。どの場合も、端末の街は変わっていない。 */
export function swapText(fault: SwapFault): string {
  switch (fault) {
    case "newer":
      return "新しい版のゲームで作られた街です。ページを再読み込みして、もう一度お試しください。この端末の街は変わっていません。";
    case "broken":
      return "クラウドの街を読めませんでした。データが壊れているか、途中で切れました。この端末の街は変わっていません。";
    case "changed":
      return "見比べている間に、クラウドの街が変わりました。もう一度選んでください。";
    case "device":
      return "空き容量が足りないなどの理由で、この端末の街を残せないため、替えませんでした。先に都市メニューの「ファイルに保存」で、今の街を残してください。";
    case "closed":
      return "";
    default:
      return `${reasonText(fault)}この端末の街は変わっていません。`;
  }
}

const suspendedText = (reason: string) => () =>
  `利用規約を守っていただけなかったため、このアカウントのログインを止めています。理由：${reason}。ログインしなくても、この端末の街で今と同じように遊べます。納得できないときや、クラウドの情報の削除を求めるときは、${CONTACT} にご連絡ください。`;

/** ログインから戻ったときに伝えること。確認画面を開くものは含まない。 */
export const OUTCOME_TEXT: Record<
  Exclude<Outcome, "register" | "link" | "logged-in" | "verified">,
  (name: string) => string
> = {
  "verify-required": (name) => `${name} を追加する前に、もう一度、本人確認が必要です。`,
  "signed-out": () =>
    "ログインしていないか、期限が切れています。ログインしてから、もう一度お試しください。",
  "not-linked": (name) =>
    `確認に使った ${name} は、今のアカウントのログイン先ではありません。登録済みのログイン先を選んでください。`,
  "in-use": (name) => `この ${name} は、別のアカウントで使われているため、追加できません。`,
  "already-linked": (name) => `${name} は登録済みです。同じサービスを2つは追加できません。`,
  // 利用規約の4章に合わせる。
  "suspended-account": suspendedText("他人のアカウントや街を使った、または使おうとした"),
  "suspended-load": suspendedText("サーバーに大きな負担をかけた、または決められた制限を避けた"),
  "suspended-exploit": suspendedText("弱点を悪用した"),
  "suspended-law": suspendedText("法律に反する使い方をした"),
  cancelled: (name) => `${name} での確認をやめました。もう一度お試しください。`,
  expired: () => "確認の期限が切れました。もう一度お試しください。",
  failed: (name) => `${name} で確認できませんでした。時間をおいて、もう一度お試しください。`,
};

const page = (path: string, name: string) =>
  `<a href="/${path}" target="_blank" rel="noopener">${name}</a>`;
export const TERMS = page("terms", "利用規約");
export const PRIVACY = page("privacy", "プライバシーポリシー");
export const ABOUT = page("about", "ゲームの紹介");

export const NO_RECOVERY =
  "このログイン先を使えなくなると、クラウドの街を取り戻せません。運営も復旧できません。";

export const CHOICE: Record<Extract<Prompt, { save: unknown }>["kind"], [string, string]> = {
  ahead: [
    "クラウドの街が先に進んでいます",
    "ほかの端末で進めた続きが、クラウドにあります。この端末の街は、前に同期してから変わっていません。",
  ],
  diverged: [
    "端末とクラウドの街が食い違っています",
    "前に同期した後で、この端末とほかの端末の両方で街が進みました。選ぶまで同期を止め、この端末にだけ保存します。",
  ],
  untied: [
    "どちらの街で続けますか？",
    "クラウドにも街があります。選ぶまで同期を止め、この端末にだけ保存します。",
  ],
  "other-account": [
    "この端末に、別のアカウントの街があります",
    "この端末の街は、前に別のアカウントで同期していました。選ぶまで、今のアカウントには送りません。",
  ],
};

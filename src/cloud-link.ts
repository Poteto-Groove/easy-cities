/** earlier は、入れ替える前の街として送ったもの。 */
type Sent = { readonly hash: string; readonly base: string; readonly earlier?: true };

/** 端末の街が、クラウドのどの街の続きか。街と同じ値に保存し、書き出すファイルには入れない（仕様5章）。 */
export type CloudLink = {
  /** サーバーが決めた、意味を持たない目印。 */
  readonly account: string;
  /** 続けているクラウドの世代。自分の同期が成功したときだけ進める。 */
  readonly generation: number;
  /** その世代の街の指紋。今の街と違えば、未同期の分がある。null なら未同期とみなす。 */
  readonly base: string | null;
  /** この世代から送った街。応答が失われても、届いていたかを hash で見分ける。 */
  readonly sending: readonly Sent[];
  /** 次に送るとき、今のクラウドの街に印を付けて残す。クラウドに街がなければ、送ると選んだことを表す。 */
  readonly keep: boolean;
  /** 街を入れ替えたが、クラウドの街の残し方が決まっていない。決まるまで送らない。 */
  readonly replaced: boolean;
};

/** 送り直しで覚えておく数。あふれた分が届いていたら、食い違いとして選んでもらう。 */
const MAX_SENDING = 10;

export const HASH = /^[0-9a-f]{64}$/;
export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

export const tie = (account: string, generation: number): CloudLink => ({
  account,
  generation,
  base: null,
  sending: [],
  keep: false,
  replaced: false,
});

export const addSending = (link: CloudLink, hash: string, base: string): CloudLink => ({
  ...link,
  sending: [...link.sending, { hash, base }].slice(-MAX_SENDING),
});

/** 保存した値を読む。1つでも形が違えば、ひも付いていないものとして扱い、選んでもらう。 */
export function readLink(value: unknown): CloudLink | null {
  if (!isObject(value)) return null;
  const { account, generation, base, sending, keep, replaced } = value;
  if (typeof account !== "string" || !account || !isCount(generation)) return null;
  if (base !== null && typeof base !== "string") return null;
  if (typeof keep !== "boolean" || typeof replaced !== "boolean") return null;
  if (!Array.isArray(sending)) return null;
  const sent: Sent[] = [];
  for (const each of sending as unknown[]) {
    if (!isObject(each) || typeof each.hash !== "string" || typeof each.base !== "string")
      return null;
    if (!HASH.test(each.hash)) return null;
    const { hash, base: from } = each;
    sent.push({ hash, base: from, ...(each.earlier === true && { earlier: true }) });
  }
  return { account, generation, base, sending: sent, keep, replaced };
}

/** 街が変わったかを見分けるための、文字列の要約。安全のためには使わない。 */
export function digest(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
  return `${hex(a)}${hex(b)}-${text.length}`;
}

/**
 * ログインしたことがあるかと、ログイン先が1つだけだと最後に知らせた時刻（ミリ秒）。
 * 街とのひも付けではないので、街とは別に置く。ログインしたことのない端末では、起動時に通信しないために使う。
 */
const NOTE_KEY = "easy-cities-3d-account";
export type AccountNote = { signedIn: boolean; warnedAt: number };

export function readNote(): AccountNote {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(NOTE_KEY) ?? "null");
    if (isObject(value))
      return {
        signedIn: value.signedIn === true,
        warnedAt: isCount(value.warnedAt) ? value.warnedAt : 0,
      };
  } catch {
    // 読めなければ、ログインしたことがないものとする。
  }
  return { signedIn: false, warnedAt: 0 };
}

export function writeNote(change: Partial<AccountNote>): void {
  try {
    localStorage.setItem(NOTE_KEY, JSON.stringify({ ...readNote(), ...change }));
  } catch {
    // 書けなくても、このページでは続けられる。
  }
}

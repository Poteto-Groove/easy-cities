/** ログインとクラウドセーブの API との通信（仕様 docs/tasks/14-cloud-save.md の3章と5章）。 */
import { HASH, isCount, isObject } from "./cloud-link";

export const PROVIDERS = ["google", "discord", "github"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const PROVIDER_NAMES: Record<Provider, string> = {
  google: "Google",
  discord: "Discord",
  github: "GitHub",
};

export type Outline = { population: number; money: number; month: number; mapSize: number };
export type Summary = Outline & {
  generation: number;
  /** サーバーが受け取った時刻（UNIX 秒）。 */
  savedAt: number;
  /** 印を付けて残した街。 */
  kept: boolean;
  hash: string;
};
/** 世代と、最新の街。世代は次の保存に使う値で、街の番号とは違うことがある。 */
export type Latest = { generation: number; save: Summary | null };
export type Me = Latest & { account: string; providers: Provider[] };
export type Upload = { body: Uint8Array<ArrayBuffer>; hash: string; outline: Outline };

/** 画面と同期で分けて扱う失敗。unavailable は、つながらない、遅い、JSON 以外、知らない失敗のすべて。 */
const REASONS = [
  "signed-out",
  "verify-required",
  "account-changed",
  "pending-invalid",
  "last-login",
  "not-linked",
  "conflict",
  "too-large",
  "sync-limit",
  "registration-closed",
  "daily-limit",
  "storage-full",
  "no-save",
] as const;
export type Reason = (typeof REASONS)[number] | "unavailable";
export type Failure = {
  ok: false;
  reason: Reason;
  /** 次に試してよいまでの秒数。 */
  retryAfter?: number;
  /** conflict のときの、今のクラウド。 */
  latest?: Latest;
};
export type Result<T> = { ok: true; value: T } | Failure;

const UNAVAILABLE: Failure = { ok: false, reason: "unavailable" };
/** 応答を待つ時間（ミリ秒）。街の送受信は、遅い回線でも終わるように長くする。 */
export const TIMEOUT = { short: 15_000, save: 60_000 };
/** 圧縮した街の上限。サーバーと同じ。 */
export const MAX_SAVE_BYTES = 256 * 1024;
/** ページを離れても送り続けられる大きさ。ブラウザの上限（64KB）より少し小さくする。 */
const KEEPALIVE_BYTES = 60_000;

const isProvider = (value: unknown): value is Provider =>
  (PROVIDERS as readonly unknown[]).includes(value);
const isMapSize = (value: unknown): value is number =>
  value === 64 || value === 128 || value === 256;

function readSummary(value: unknown): Summary | null {
  if (!isObject(value)) return null;
  const { generation, savedAt, kept, population, money, month, mapSize, hash } = value;
  if (!isCount(generation) || !isCount(savedAt) || !isCount(population) || !isCount(month))
    return null;
  if (typeof money !== "number" || !Number.isSafeInteger(money) || !isMapSize(mapSize)) return null;
  if (typeof kept !== "boolean" || typeof hash !== "string" || !HASH.test(hash)) return null;
  return { generation, savedAt, kept, population, money, month, mapSize, hash };
}

/** save が null なのは街がないとき。読めない形なら undefined とし、街がないことにしない。 */
function readLatest(value: unknown): Latest | undefined {
  if (!isObject(value) || !isCount(value.generation)) return undefined;
  const save = value.save === null ? null : (readSummary(value.save) ?? undefined);
  return save === undefined ? undefined : { generation: value.generation, save };
}

function readMe(value: unknown): Me | undefined {
  const latest = readLatest(value);
  if (!latest || !isObject(value)) return undefined;
  const { account, providers } = value;
  if (typeof account !== "string" || !account) return undefined;
  if (!Array.isArray(providers) || !providers.length || !providers.every(isProvider))
    return undefined;
  return { ...latest, account, providers };
}

function readGeneration(value: unknown): number | undefined {
  return isObject(value) && isCount(value.generation) ? value.generation : undefined;
}

async function readFailure(response: Response): Promise<Failure> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return UNAVAILABLE;
  }
  const reason = isObject(body) ? REASONS.find((value) => value === body.error) : undefined;
  if (!reason) return UNAVAILABLE;
  const failure: Failure = { ok: false, reason };
  const seconds = Number(response.headers.get("Retry-After") ?? Number.NaN);
  if (isCount(seconds)) failure.retryAfter = seconds;
  if (reason === "conflict") {
    const latest = readLatest(body);
    if (!latest) return UNAVAILABLE;
    failure.latest = latest;
  }
  return failure;
}

/** 上限を超えたら、残りを読まずにやめる。 */
export async function readAll(
  stream: ReadableStream<Uint8Array>,
  limit: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

/** 受け取った街。中身は、まだ調べていない。 */
export type Download = {
  generation: number | null;
  summary: Summary;
  body: Uint8Array<ArrayBuffer>;
};

async function readDownload(response: Response): Promise<Download | undefined> {
  const { headers, body } = response;
  const number = (name: string) => {
    const text = headers.get(name);
    return text !== null && /^-?\d{1,16}$/.test(text) ? Number(text) : undefined;
  };
  const summary = readSummary({
    generation: number("X-Save-Generation"),
    savedAt: number("X-Save-Saved-At"),
    population: number("X-Save-Population"),
    money: number("X-Save-Money"),
    month: number("X-Save-Month"),
    mapSize: number("X-Save-Map-Size"),
    hash: headers.get("X-Save-Hash"),
    kept: false,
  });
  if (!summary || !body) return undefined;
  const bytes = await readAll(body, MAX_SAVE_BYTES);
  // 途中の機器が値を弱い ETag に変えることがある。世代の番号は同じ。
  const etag = /^(?:W\/)?"(\d{1,15})"$/.exec(headers.get("ETag") ?? "");
  return bytes ? { generation: etag ? Number(etag[1]) : null, summary, body: bytes } : undefined;
}

type Request = {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  account?: string;
  headers?: Record<string, string>;
  body?: BodyInit;
  timeout?: number;
  keepalive?: boolean;
};

export type Api = ReturnType<typeof createApi>;

/** send は通信の差し替え。どの操作も例外を投げず、失敗は理由で返す。 */
export function createApi(send: typeof fetch = (input, init) => fetch(input, init)) {
  /** read が undefined を返したら、応答の形が違うものとして失敗にする。 */
  async function call<T>(
    path: string,
    read: (response: Response) => T | undefined | Promise<T | undefined>,
    { method = "GET", account, headers, body, timeout = TIMEOUT.short, keepalive }: Request = {},
  ): Promise<Result<T>> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeout);
    try {
      const response = await send(`/api${path}`, {
        method,
        headers: {
          ...(method !== "GET" && { "X-Easy-Cities": "1" }),
          ...(account !== undefined && { "X-Account": account }),
          ...headers,
        },
        body,
        cache: "no-store",
        redirect: "error",
        signal: abort.signal,
        ...(keepalive && { keepalive }),
      });
      if (!response.ok) return await readFailure(response);
      const value = await read(response);
      return value === undefined ? UNAVAILABLE : { ok: true, value };
    } catch {
      return UNAVAILABLE;
    } finally {
      clearTimeout(timer);
    }
  }
  const json =
    <T>(read: (value: unknown) => T | undefined) =>
    async (response: Response) =>
      read(await response.json());
  /** 中身のない成功。HTML を返す 200 を、成功と取り違えない。 */
  const empty = (response: Response) => (response.status === 204 ? true : undefined);
  const match = (generation: number) => ({ "If-Match": `"${generation}"` });
  const confirm = (pending: string) => ({
    method: "POST" as const,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pending }),
  });

  return {
    me: () => call("/me", json(readMe)),
    register: (pending: string) => call("/account", json(readMe), confirm(pending)),
    link: (account: string, pending: string) =>
      call("/links", empty, { ...confirm(pending), account }),
    unlink: (account: string, provider: Provider, keepOthers: boolean) =>
      call(`/links/${provider}${keepOthers ? "?others=keep" : ""}`, empty, {
        method: "DELETE",
        account,
      }),
    leave: (account: string) => call("/account", empty, { method: "DELETE", account }),
    logout: () => call("/logout", empty, { method: "POST" }),
    logoutAll: (account: string) => call("/sessions", empty, { method: "DELETE", account }),
    /** 新しい順。1つでも読めなければ、残っている街を見落とさないよう失敗にする。 */
    saves: (account: string) =>
      call(
        "/saves",
        json((value) => {
          if (!isObject(value) || !Array.isArray(value.saves)) return undefined;
          const saves = value.saves.map(readSummary);
          return saves.every((save) => save !== null) ? saves : undefined;
        }),
        { account },
      ),
    /** 番号を省くと最新。 */
    save: (account: string, generation?: number) =>
      call(generation === undefined ? "/save" : `/saves/${generation}`, readDownload, {
        account,
        timeout: TIMEOUT.save,
      }),
    put: (
      account: string,
      generation: number,
      { body, hash, outline }: Upload,
      { keep, leaving }: { keep: boolean; leaving: boolean },
    ) =>
      call(
        "/save",
        json((value) => {
          const next = readGeneration(value);
          if (next === undefined || !isObject(value) || !isCount(value.savedAt)) return undefined;
          return { generation: next, savedAt: value.savedAt };
        }),
        {
          method: "PUT",
          account,
          headers: {
            ...match(generation),
            "Content-Type": "application/gzip",
            "X-Save-Population": String(outline.population),
            "X-Save-Money": String(outline.money),
            "X-Save-Month": String(outline.month),
            "X-Save-Map-Size": String(outline.mapSize),
            "X-Save-Hash": hash,
            ...(keep && { "X-Save-Keep": "1" }),
          },
          body,
          timeout: TIMEOUT.save,
          keepalive: leaving && body.length <= KEEPALIVE_BYTES,
        },
      ),
    deleteSave: (account: string, generation: number) =>
      call("/save", json(readGeneration), {
        method: "DELETE",
        account,
        headers: match(generation),
      }),
  };
}

// ---- ログインから戻ったとき ----

/** URL の # 以降で届く目的（仕様5章）。 */
const OUTCOMES = [
  "register",
  "link",
  "logged-in",
  "verified",
  "verify-required",
  "signed-out",
  "not-linked",
  "in-use",
  "already-linked",
  "suspended-account",
  "suspended-load",
  "suspended-exploit",
  "suspended-law",
  "cancelled",
  "expired",
  "failed",
] as const;
export type Outcome = (typeof OUTCOMES)[number];
export type Landing =
  | { outcome: "register" | "link"; provider: Provider; pending: string }
  | { outcome: Exclude<Outcome, "register" | "link">; provider: Provider };

/** 決まった種類と形式だけを受け付ける。余分な値、重なった値、足りない値があれば使わない。 */
export function parseLanding(hash: string): Landing | null {
  const values = [...new URLSearchParams(hash.replace(/^#/, ""))];
  const names = values.map(([name]) => name);
  if (new Set(names).size !== names.length) return null;
  if (!names.every((name) => ["account", "provider", "pending"].includes(name))) return null;
  const { account, provider, pending } = Object.fromEntries(values) as Record<
    string,
    string | undefined
  >;
  const outcome = OUTCOMES.find((value) => value === account);
  if (!outcome || !isProvider(provider)) return null;
  if (outcome === "register" || outcome === "link")
    return pending !== undefined && HASH.test(pending) ? { outcome, provider, pending } : null;
  return pending === undefined ? { outcome, provider } : null;
}

/** 読んだら、使えない値でも、すぐ URL から消す。 */
export function takeLanding(
  { hash, pathname, search }: Pick<Location, "hash" | "pathname" | "search">,
  history: Pick<History, "replaceState" | "state">,
): Landing | null {
  if (!/^#(?:.*&)?(?:account|provider|pending)=/.test(hash)) return null;
  history.replaceState(history.state, "", pathname + search);
  return parseLanding(hash);
}

export const loginUrl = (provider: Provider, purpose: "login" | "verify" | "link") =>
  `/api/login/${provider}?purpose=${purpose}`;

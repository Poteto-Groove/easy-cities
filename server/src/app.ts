/**
 * ログインとクラウドセーブの API（仕様 docs/tasks/14-cloud-save.md）。
 *
 * どこで動かすかに依存しない。データベース、時刻、乱数、通信、秘密の値は Deps で受け取る。
 * 失敗の応答は `{ "error": "理由" }`。内部のエラーの内容は返さない。
 */
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, getSignedCookie, setCookie, setSignedCookie } from "hono/cookie";
import { authorizeUrl, type Client, identify, LoginError, SERVICES } from "./providers.ts";
import {
  CONFIRM_SECONDS,
  DAY,
  limitOf,
  type Outline,
  PROVIDERS,
  type Provider,
  type Session,
  SESSION_SECONDS,
  type Store,
  type Summary,
  type Suspension,
} from "./store.ts";

export interface Deps {
  store: Store;
  /** 公開するときのオリジン。戻り先と Origin の照合は、要求の Host ではなくこの値を使う。 */
  origin: string;
  /** ログインの途中の Cookie に付ける署名の鍵。 */
  signingKey: string;
  clients: Record<Provider, Client>;
  fetch: typeof fetch;
  /** UNIX 秒。 */
  now: () => number;
  /** 暗号用の乱数。 */
  random: (bytes: number) => Uint8Array;
  /** 容量が上限に近く、新しい登録を止めているか。 */
  registrationClosed: () => Promise<boolean>;
  log: (entry: Record<string, string>) => void;
}

type App = { Bindings: Deps; Variables: { session: Session } };
type Ctx = Context<App>;

/** 1つの街の、圧縮後の上限。 */
export const MAX_SAVE_BYTES = 256 * 1024;
const MAX_JSON_BYTES = 1024;

const PURPOSES = ["login", "verify", "link"] as const;
type Purpose = (typeof PURPOSES)[number];

/** ログインの途中で、署名付きの Cookie に入れておくもの。 */
interface Flow {
  provider: Provider;
  purpose: Purpose;
  state: string;
  verifier: string;
  nonce: string;
  /** 始めたときのセッションのハッシュ。 */
  session: string | null;
  expires: number;
}

/**
 * ゲームへ戻すとき、URL の # 以降に入れる目的（仕様5章）。
 * register と link は確認画面を開く。その下は、確認画面の要らない結果。
 */
type Outcome =
  | "register"
  | "link"
  | "logged-in"
  | "verified"
  | "cancelled"
  | "expired"
  | "failed"
  | "signed-out"
  | "verify-required"
  | "not-linked"
  | "in-use"
  | "already-linked"
  | `suspended-${Suspension}`;

const encoder = new TextEncoder();
const COOKIE = {
  prefix: "host",
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "Lax",
} as const;

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
const digest = async (text: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
const hashOf = async (token: string) =>
  Array.from(await digest(token), (byte) => byte.toString(16).padStart(2, "0")).join("");
const isProvider = (value: string): value is Provider =>
  (PROVIDERS as readonly string[]).includes(value);

/** 予想できない値の一致を、長さのほかに手がかりを残さず調べる。 */
function same(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return diff === 0;
}

const app = new Hono<App>().basePath("/api");

const fail = (
  c: Ctx,
  status: 400 | 401 | 403 | 404 | 409 | 412 | 413 | 428 | 429 | 503 | 507,
  error: string,
) => c.json({ error }, status);

app.use(async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
});

// 状態を変える要求は、自分のページからのものだけを受け付ける。
app.use(async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const own = c.req.header("Origin") === c.env.origin && c.req.header("X-Easy-Cities") === "1";
    if (!own) return fail(c, 403, "forbidden");
  }
  return next();
});

app.notFound((c) => c.json({ error: "not-found" }, 404));

app.onError((error, c) => {
  c.header("Cache-Control", "no-store");
  const limit = limitOf(error);
  report(c, limit ?? "error", error);
  if (limit === "daily-limit") {
    retryTomorrow(c);
    return fail(c, 503, limit);
  }
  if (limit === "storage-full") return fail(c, 507, limit);
  return c.json({ error: "internal" }, 500);
});

/** 残すのは、起きたことの種類だけ。URL、Cookie、利用者 ID、セーブの中身は入れない。 */
function report(c: Ctx, event: string, error: unknown): void {
  const entry: Record<string, string> = { event, method: c.req.method };
  if (error instanceof LoginError) entry.reason = error.message;
  else if (error instanceof Error) {
    entry.name = error.name;
    // データベースのエラーの文には、表と列の名前だけが入る。値は入らない。
    const constraint = /[A-Z]+ constraint failed: [\w., ]+|no such \w+: \w+/.exec(error.message);
    if (constraint) entry.reason = constraint[0];
  }
  c.env.log(entry);
}

function retryTomorrow(c: Ctx): void {
  c.header("Retry-After", String(DAY - (c.env.now() % DAY)));
}

// ---- セッション ----

async function cookieHash(c: Ctx, name: "session" | "pending"): Promise<string | null> {
  const token = getCookie(c, name, "host");
  return token ? hashOf(token) : null;
}

async function currentSession(c: Ctx): Promise<Session | undefined> {
  const hash = await cookieHash(c, "session");
  return hash ? c.env.store.session(hash, c.env.now()) : undefined;
}

function startSession(c: Ctx, token: string): void {
  setCookie(c, "session", token, { ...COOKIE, maxAge: SESSION_SECONDS });
  deleteCookie(c, "pending", COOKIE);
}

const verified = (c: Ctx, session: Session) => c.env.now() - session.verifiedAt <= CONFIRM_SECONDS;

const signedIn: MiddlewareHandler<App> = async (c, next) => {
  const session = await currentSession(c);
  if (!session) return fail(c, 401, "signed-out");
  c.set("session", session);
  return next();
};

/** 最後に使った時刻を進める。書き込みの枠を使い切った日も、読み出しは続けられるようにする。 */
async function touch(c: Ctx): Promise<void> {
  try {
    await c.env.store.touch(c.get("session"), c.env.now());
  } catch (error) {
    report(c, "touch", error);
  }
}

/** 画面が覚えているアカウントと、今のセッションのアカウントが同じことを確かめてから、読み書きする。 */
const sameAccount: MiddlewareHandler<App> = async (c, next) => {
  const session = c.get("session");
  if (c.req.header("X-Account") !== session.tag) return fail(c, 409, "account-changed");
  await touch(c);
  return next();
};

// ---- ログイン ----

const callbackUrl = (c: Ctx, provider: Provider) => `${c.env.origin}/api/callback/${provider}`;

/** 戻り先は固定。# 以降には、目的、ログイン先の種類、確認待ちの識別子だけを入れる。 */
function back(c: Ctx, outcome: Outcome, provider: Provider, pending?: string): Response {
  const values = new URLSearchParams({ account: outcome, provider, ...(pending && { pending }) });
  return c.redirect(`${c.env.origin}/#${values.toString()}`, 302);
}

app.get("/login/:provider", async (c) => {
  const provider = c.req.param("provider");
  const purpose = PURPOSES.find((value) => value === (c.req.query("purpose") ?? "login"));
  if (!isProvider(provider) || !purpose) return fail(c, 404, "not-found");
  if (purpose !== "login") {
    const session = await currentSession(c);
    if (!session) return back(c, "signed-out", provider);
    if (purpose === "link" && !verified(c, session)) return back(c, "verify-required", provider);
  }
  const { random } = c.env;
  const flow: Flow = {
    provider,
    purpose,
    state: base64url(random(32)),
    verifier: base64url(random(32)),
    nonce: base64url(random(32)),
    session: await cookieHash(c, "session"),
    expires: c.env.now() + CONFIRM_SECONDS,
  };
  await setSignedCookie(
    c,
    "login",
    base64url(encoder.encode(JSON.stringify(flow))),
    c.env.signingKey,
    {
      ...COOKIE,
      maxAge: CONFIRM_SECONDS,
    },
  );
  const challenge = base64url(await digest(flow.verifier));
  return c.redirect(
    authorizeUrl(provider, c.env.clients[provider].id, callbackUrl(c, provider), flow, challenge),
    302,
  );
});

/** Cookie を読んで消し、期限、認証先、state、セッションを照合する。 */
async function takeFlow(c: Ctx, provider: Provider): Promise<Flow | undefined> {
  const value = await getSignedCookie(c, c.env.signingKey, "login", "host");
  deleteCookie(c, "login", COOKIE);
  if (!value) return undefined;
  // 署名を確かめた後なので、自分で書いた形だと分かっている。
  const flow = JSON.parse(atob(value.replaceAll("-", "+").replaceAll("_", "/"))) as Flow;
  const issuer = c.req.query("iss");
  const matched =
    flow.expires > c.env.now() &&
    flow.provider === provider &&
    same(flow.state, c.req.query("state") ?? "") &&
    flow.session === (await cookieHash(c, "session")) &&
    (!issuer || !SERVICES[provider].issuer || issuer === SERVICES[provider].issuer);
  return matched ? flow : undefined;
}

app.get("/callback/:provider", async (c) => {
  const provider = c.req.param("provider");
  if (!isProvider(provider)) return fail(c, 404, "not-found");
  try {
    const flow = await takeFlow(c, provider);
    if (!flow) return back(c, "expired", provider);
    const code = c.req.query("code");
    if (!code) return back(c, "cancelled", provider);
    const now = c.env.now();
    const subject = await identify(
      provider,
      { code, verifier: flow.verifier, redirectUri: callbackUrl(c, provider) },
      { client: c.env.clients[provider], nonce: flow.nonce, now, fetch: c.env.fetch },
    );
    if (flow.purpose === "login") return await finishLogin(c, provider, subject);
    const session = await currentSession(c);
    if (!session) return back(c, "signed-out", provider);
    if (flow.purpose === "verify") {
      const token = base64url(c.env.random(32));
      const { store } = c.env;
      if (!(await store.verify(session.hash, await hashOf(token), provider, subject, now)))
        return back(c, "not-linked", provider);
      // 待っている追加の Cookie は残す。
      setCookie(c, "session", token, { ...COOKIE, maxAge: SESSION_SECONDS });
      return back(c, "verified", provider);
    }
    return await prepareLink(c, session, provider, subject);
  } catch (error) {
    // 画面の移動なので、JSON ではなくゲームへ戻して知らせる。
    report(c, limitOf(error) ?? "login", error);
    return back(c, "failed", provider);
  }
});

async function finishLogin(c: Ctx, provider: Provider, subject: string): Promise<Response> {
  const { store, random } = c.env;
  const now = c.env.now();
  const token = base64url(random(32));
  const sessionHash = await cookieHash(c, "session");
  const pendingHash = await cookieHash(c, "pending");
  const login = { provider, subject, newHash: await hashOf(token) };
  if (await store.login(login, { sessionHash, pendingHash }, now)) {
    startSession(c, token);
    return back(c, "logged-in", provider);
  }
  const reason = await store.suspension(provider, subject);
  if (reason) return back(c, `suspended-${reason}`, provider);
  const current = await currentSession(c);
  const pending = {
    purpose: "register",
    provider,
    subject,
    sessionHash: current?.hash ?? null,
  } as const;
  return back(c, "register", provider, await wait(c, pending));
}

async function prepareLink(
  c: Ctx,
  session: Session,
  provider: Provider,
  subject: string,
): Promise<Response> {
  const { store } = c.env;
  if (!verified(c, session)) return back(c, "verify-required", provider);
  const owner = await store.owner(provider, subject);
  if (owner && owner !== session.accountId) return back(c, "in-use", provider);
  if ((await store.providers(session.accountId)).includes(provider))
    return back(c, "already-linked", provider);
  return back(
    c,
    "link",
    provider,
    await wait(c, { purpose: "link", provider, subject, sessionHash: session.hash }),
  );
}

/** 同意を待つ間の情報を置き、画面に渡す識別子を返す。 */
async function wait(c: Ctx, pending: Parameters<Store["addPending"]>[1]): Promise<string> {
  const token = base64url(c.env.random(32));
  const hash = await hashOf(token);
  await c.env.store.addPending(hash, pending, c.env.now());
  setCookie(c, "pending", token, { ...COOKIE, maxAge: CONFIRM_SECONDS });
  return hash;
}

/** 画面に出ている確認待ちと、Cookie の確認待ちが同じなら、その識別子。 */
async function confirmed(c: Ctx): Promise<string | undefined> {
  const hash = await cookieHash(c, "pending");
  const bytes = await readBody(c.req.raw, MAX_JSON_BYTES);
  if (!hash || !bytes) return undefined;
  try {
    const body: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const shown =
      typeof body === "object" && body !== null && "pending" in body ? body.pending : undefined;
    return typeof shown === "string" && same(hash, shown) ? hash : undefined;
  } catch {
    return undefined;
  }
}

app.post("/account", async (c) => {
  const { store, random } = c.env;
  const pending = await confirmed(c);
  if (!pending) return fail(c, 409, "pending-invalid");
  if (await c.env.registrationClosed()) return fail(c, 503, "registration-closed");
  const token = base64url(random(32));
  const made = {
    id: base64url(random(16)),
    tag: base64url(random(16)),
    sessionHash: await hashOf(token),
  };
  const old = await currentSession(c);
  const provider = await store.register(pending, old?.hash ?? null, made, c.env.now());
  if (!provider) {
    deleteCookie(c, "pending", COOKIE);
    return fail(c, 409, "pending-invalid");
  }
  startSession(c, token);
  return c.json({ account: made.tag, providers: [provider], generation: 0, save: null }, 201);
});

app.post("/logout", async (c) => {
  // 行を消せなくても、このブラウザからは先に外す。
  const hashes = [await cookieHash(c, "session"), await cookieHash(c, "pending")] as const;
  deleteCookie(c, "session", COOKIE);
  deleteCookie(c, "pending", COOKIE);
  if (hashes[0] || hashes[1]) await c.env.store.logout(...hashes);
  return c.body(null, 204);
});

// ---- ログイン先と退会 ----

app.get("/me", signedIn, async (c) => {
  await touch(c);
  return c.json(await c.env.store.me(c.get("session")));
});

app.delete("/sessions", signedIn, sameAccount, async (c) => {
  await c.env.store.logoutAll(c.get("session"));
  deleteCookie(c, "session", COOKIE);
  deleteCookie(c, "pending", COOKIE);
  return c.body(null, 204);
});

app.post("/links", signedIn, sameAccount, async (c) => {
  const session = c.get("session");
  const pending = await confirmed(c);
  if (!pending) return fail(c, 409, "pending-invalid");
  if (!verified(c, session)) return fail(c, 403, "verify-required");
  const linked = await c.env.store.link(pending, session.hash, c.env.now());
  deleteCookie(c, "pending", COOKIE);
  return linked ? c.body(null, 204) : fail(c, 409, "pending-invalid");
});

app.delete("/links/:provider", signedIn, sameAccount, async (c) => {
  const session = c.get("session");
  const provider = c.req.param("provider");
  if (!verified(c, session)) return fail(c, 403, "verify-required");
  // 指定がなければ、安全な方（ほかの端末をログアウトさせる）にする。
  const keepOthers = c.req.query("others") === "keep";
  if (
    isProvider(provider) &&
    (await c.env.store.unlink(session, provider, keepOthers, c.env.now()))
  )
    return c.body(null, 204);
  const rest = await c.env.store.providers(session.accountId);
  return rest.some((value) => value === provider)
    ? fail(c, 409, "last-login")
    : fail(c, 404, "not-linked");
});

app.delete("/account", signedIn, sameAccount, async (c) => {
  const session = c.get("session");
  if (!verified(c, session)) return fail(c, 403, "verify-required");
  if (!(await c.env.store.leave(session, c.env.now()))) return fail(c, 401, "signed-out");
  deleteCookie(c, "session", COOKIE);
  deleteCookie(c, "pending", COOKIE);
  return c.body(null, 204);
});

// ---- セーブ ----

const etag = (generation: number) => `"${generation}"`;

function expectedGeneration(c: Ctx): number | undefined {
  const match = /^"(\d{1,15})"$/.exec(c.req.header("If-Match") ?? "");
  return match ? Number(match[1]) : undefined;
}

/** 上限を超えたら、残りを読まずに断る。 */
async function readBody(request: Request, limit: number): Promise<Uint8Array | undefined> {
  if (Number(request.headers.get("Content-Length") ?? 0) > limit) return undefined;
  if (!request.body) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      return undefined;
    }
    parts.push(value);
  }
  if (parts.length === 1) return parts[0];
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

/** 概要の値と、その範囲。中身との一致は調べない（本人にしか見せない値のため）。 */
const RANGES = {
  population: ["X-Save-Population", 0, 1_000_000_000],
  money: ["X-Save-Money", -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  month: ["X-Save-Month", 0, 1_000_000],
  mapSize: ["X-Save-Map-Size", 64, 256],
} as const;

function readOutline(c: Ctx): Outline | undefined {
  const integer = ([name, min, max]: (typeof RANGES)[keyof typeof RANGES]) => {
    const text = c.req.header(name) ?? "";
    const value = /^(0|-?[1-9]\d{0,15})$/.test(text) ? Number(text) : Number.NaN;
    return value >= min && value <= max ? value : undefined;
  };
  const population = integer(RANGES.population);
  const money = integer(RANGES.money);
  const month = integer(RANGES.month);
  const mapSize = integer(RANGES.mapSize);
  const hash = c.req.header("X-Save-Hash") ?? "";
  if (population === undefined || money === undefined || month === undefined) return undefined;
  if (mapSize !== 64 && mapSize !== 128 && mapSize !== 256) return undefined;
  return /^[0-9a-f]{64}$/.test(hash) ? { population, money, month, mapSize, hash } : undefined;
}

function sendSave(
  c: Ctx,
  { body, summary }: { body: Uint8Array<ArrayBuffer>; summary: Summary },
): Response {
  return c.body(body, 200, {
    "Content-Type": "application/gzip",
    "X-Save-Generation": String(summary.generation),
    "X-Save-Saved-At": String(summary.savedAt),
    "X-Save-Population": String(summary.population),
    "X-Save-Money": String(summary.money),
    "X-Save-Month": String(summary.month),
    "X-Save-Map-Size": String(summary.mapSize),
    "X-Save-Hash": summary.hash,
  });
}

app.get("/save", signedIn, sameAccount, async (c) => {
  const save = await c.env.store.save(c.get("session").accountId, null);
  if (!save) return fail(c, 404, "no-save");
  c.header("ETag", etag(save.etag));
  return sendSave(c, save);
});

app.put("/save", signedIn, sameAccount, async (c) => {
  const expected = expectedGeneration(c);
  if (expected === undefined) return fail(c, 428, "if-match-required");
  const outline = readOutline(c);
  const keep = c.req.header("X-Save-Keep") ?? "0";
  if (!outline || (keep !== "0" && keep !== "1")) return fail(c, 400, "bad-outline");
  const body = await readBody(c.req.raw, MAX_SAVE_BYTES);
  if (!body) return fail(c, 413, "too-large");
  if (!body.length) return fail(c, 400, "empty");
  const now = c.env.now();
  const result = await c.env.store.put(
    c.get("session").accountId,
    expected,
    outline,
    body,
    keep === "1",
    now,
  );
  if (result.status === "limited") {
    retryTomorrow(c);
    return fail(c, 429, "sync-limit");
  }
  c.header("ETag", etag(result.generation));
  if (result.status === "conflict")
    return c.json({ error: "conflict", generation: result.generation, save: result.save }, 412);
  return c.json({ generation: result.generation, savedAt: now });
});

app.delete("/save", signedIn, sameAccount, async (c) => {
  const expected = expectedGeneration(c);
  if (expected === undefined) return fail(c, 428, "if-match-required");
  const result = await c.env.store.deleteSaves(c.get("session").accountId, expected, c.env.now());
  c.header("ETag", etag(result.generation));
  if (result.status === "conflict")
    return c.json({ error: "conflict", generation: result.generation, save: result.save }, 412);
  return c.json({ generation: result.generation });
});

app.get("/saves", signedIn, sameAccount, async (c) =>
  c.json({ saves: await c.env.store.saves(c.get("session").accountId) }),
);

app.get("/saves/:generation{[0-9]{1,15}}", signedIn, sameAccount, async (c) => {
  const save = await c.env.store.save(
    c.get("session").accountId,
    Number(c.req.param("generation")),
  );
  return save ? sendSave(c, save) : fail(c, 404, "no-save");
});

export default app;

import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { createApi, MAX_SAVE_BYTES, parseLanding, readAll, takeLanding } from "./cloud-api";
import { addSending, readLink, tie } from "./cloud-link";
import { packSave, unpackSave } from "./cloud-save";

const ID = "0123456789abcdef".repeat(4);
const save = {
  generation: 3,
  savedAt: 1_798_761_600,
  kept: false,
  population: 1500,
  money: -20,
  month: 4,
  mapSize: 64,
  hash: ID,
};
const me = { account: "tag", providers: ["google"], generation: 3, save };

afterEach(() => {
  vi.useRealTimers();
});

/** 決まった応答を返す通信と、届いた要求。 */
function answering(...responses: (Response | (() => Response))[]) {
  const calls: { url: string; init: RequestInit; headers: Headers }[] = [];
  const api = createApi(async (input, init = {}) => {
    calls.push({
      url: input instanceof Request ? input.url : input.toString(),
      init,
      headers: new Headers(init.headers),
    });
    const next = responses.length > 1 ? responses.shift() : responses[0];
    if (!next) throw new Error("応答がありません");
    return typeof next === "function" ? next() : next;
  });
  return { api, calls };
}

describe("ログインから戻った URL", () => {
  test("決まった目的、種類、識別子だけを受け付ける", () => {
    expect(parseLanding(`#account=register&provider=google&pending=${ID}`)).toEqual({
      outcome: "register",
      provider: "google",
      pending: ID,
    });
    expect(parseLanding("#account=logged-in&provider=discord")).toEqual({
      outcome: "logged-in",
      provider: "discord",
    });
    expect(parseLanding("#account=suspended-load&provider=google")).toEqual({
      outcome: "suspended-load",
      provider: "google",
    });
    for (const hash of [
      "",
      "#",
      "#account=suspended-&provider=google",
      "#account=suspended-other&provider=google",
      "#account=register&provider=google",
      `#account=register&provider=google&pending=${ID.toUpperCase()}`,
      `#account=register&provider=google&pending=${ID}0`,
      "#account=register&provider=google&pending=<script>",
      `#account=logged-in&provider=google&pending=${ID}`,
      "#account=admin&provider=google",
      "#account=__proto__&provider=google",
      "#account=logged-in&provider=example",
      "#account=logged-in",
      "#provider=google",
      "#account=logged-in&provider=google&next=https://example.com",
      "#account=logged-in&account=verified&provider=google",
      "#account=logged-in&provider=google&provider=github",
    ])
      expect([hash, parseLanding(hash)]).toEqual([hash, null]);
  });

  test("読んだら、使えない値でも、すぐ URL から消す。関係のない # には触れない", () => {
    const history = { state: { a: 1 }, replaceState: vi.fn() };
    const at = (hash: string) => takeLanding({ hash, pathname: "/", search: "?x=1" }, history);
    expect(at(`#account=link&provider=github&pending=${ID}`)).toMatchObject({ outcome: "link" });
    expect(history.replaceState).toHaveBeenLastCalledWith({ a: 1 }, "", "/?x=1");
    expect(at("#account=link&provider=github&pending=bad")).toBeNull();
    expect(at("#x=1&pending=secret")).toBeNull();
    expect(history.replaceState).toHaveBeenCalledTimes(3);
    expect([at(""), at("#top")]).toEqual([null, null]);
    expect(history.replaceState).toHaveBeenCalledTimes(3);
  });
});

describe("API との通信", () => {
  test("同じオリジンだけに送り、別の場所へ移されたら失敗にする", async () => {
    const { api, calls } = answering(() => Response.json(me));
    expect(await api.me()).toEqual({ ok: true, value: me });
    expect(calls[0].url).toBe("/api/me");
    expect(calls[0].init).toMatchObject({ method: "GET", redirect: "error", cache: "no-store" });
    // アカウントを受け取るための要求には、目印も X-Account も付けない。
    expect([...calls[0].headers]).toEqual([]);
  });

  test("状態を変える要求には、独自のヘッダーと、覚えているアカウントを付ける", async () => {
    const { api, calls } = answering(() => new Response(null, { status: 204 }));
    await api.link("tag", ID);
    await api.unlink("tag", "github", false);
    await api.unlink("tag", "github", true);
    await api.logoutAll("tag");
    await api.leave("tag");
    await api.logout();
    expect(calls.map(({ url, init }) => `${init.method} ${url}`)).toEqual([
      "POST /api/links",
      "DELETE /api/links/github",
      "DELETE /api/links/github?others=keep",
      "DELETE /api/sessions",
      "DELETE /api/account",
      "POST /api/logout",
    ]);
    expect(calls.map(({ headers }) => headers.get("X-Easy-Cities"))).toEqual(Array(6).fill("1"));
    expect(calls.map(({ headers }) => headers.get("X-Account"))).toEqual([
      ...Array(5).fill("tag"),
      null,
    ]);
    expect(calls[0].init.body).toBe(JSON.stringify({ pending: ID }));
  });

  test("街を送る要求に、世代、概要、hash、残す印を付ける", async () => {
    const { api, calls } = answering(() => Response.json({ generation: 4, savedAt: 9 }));
    const upload = {
      body: new Uint8Array(10),
      hash: ID,
      outline: { population: 1, money: -2, month: 3, mapSize: 64 },
    };
    expect(await api.put("tag", 3, upload, { keep: true, leaving: true })).toEqual({
      ok: true,
      value: { generation: 4, savedAt: 9 },
    });
    expect(Object.fromEntries(calls[0].headers)).toMatchObject({
      "if-match": '"3"',
      "content-type": "application/gzip",
      "x-account": "tag",
      "x-save-population": "1",
      "x-save-money": "-2",
      "x-save-month": "3",
      "x-save-map-size": "64",
      "x-save-hash": ID,
      "x-save-keep": "1",
    });
    expect(calls[0].init.keepalive).toBe(true);
    // 大きな街は、ブラウザが閉じた後に送り続けられない。
    const large = { ...upload, body: new Uint8Array(100_000) };
    await api.put("tag", 3, large, { keep: false, leaving: true });
    expect(calls[1].init.keepalive).toBeUndefined();
    expect(calls[1].headers.has("X-Save-Keep")).toBe(false);
  });

  test("形の違う成功を、成功と取り違えない", async () => {
    const wrong = [
      () => new Response("<!doctype html>", { status: 200 }),
      () => Response.json(null),
      () => Response.json([]),
      () => Response.json({ ...me, account: 5 }),
      () => Response.json({ ...me, providers: [] }),
      () => Response.json({ ...me, providers: ["example"] }),
      () => Response.json({ ...me, generation: -1 }),
      // 街がないことと、読めないことを区別する。
      () => Response.json({ ...me, save: undefined }),
      () => Response.json({ ...me, save: { ...save, hash: "x" } }),
      () => Response.json({ ...me, save: { ...save, mapSize: 100 } }),
      () => Response.json({ ...me, save: { ...save, population: 1.5 } }),
    ];
    for (const response of wrong)
      expect(await answering(response).api.me()).toEqual({ ok: false, reason: "unavailable" });
    const html = () => new Response("<!doctype html>", { status: 200 });
    const { api } = answering(html);
    const results = await Promise.all([
      api.logout(),
      api.leave("tag"),
      api.saves("tag"),
      api.save("tag"),
      api.deleteSave("tag", 1),
      api.register(ID),
    ]);
    for (const result of results) expect(result).toEqual({ ok: false, reason: "unavailable" });
    // 履歴の1つでも読めなければ、残っている街を見落とさないよう失敗にする。
    const broken = answering(() => Response.json({ saves: [save, { ...save, kept: 1 }] }));
    expect(await broken.api.saves("tag")).toEqual({ ok: false, reason: "unavailable" });
  });

  test("失敗の理由を、決まったものだけ読み分ける", async () => {
    const fail = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      answering(() => Response.json(body, { status, headers })).api.me();
    expect(await fail(401, { error: "signed-out" })).toEqual({ ok: false, reason: "signed-out" });
    expect(await fail(503, { error: "daily-limit" }, { "Retry-After": "60" })).toEqual({
      ok: false,
      reason: "daily-limit",
      retryAfter: 60,
    });
    expect(await fail(429, { error: "sync-limit" }, { "Retry-After": "soon" })).toEqual({
      ok: false,
      reason: "sync-limit",
    });
    expect(await fail(412, { error: "conflict", generation: 5, save: null })).toEqual({
      ok: false,
      reason: "conflict",
      latest: { generation: 5, save: null },
    });
    for (const [status, body] of [
      [500, { error: "internal" }],
      [412, { error: "conflict", generation: 5 }],
      [400, "x"],
    ] as const)
      expect(await fail(status, body)).toEqual({ ok: false, reason: "unavailable" });
  });

  test("受け取る街は、概要、世代、大きさを確かめる", async () => {
    const headers = {
      ETag: '"5"',
      "X-Save-Generation": "3",
      "X-Save-Saved-At": "1798761600",
      "X-Save-Population": "1500",
      "X-Save-Money": "-20",
      "X-Save-Month": "4",
      "X-Save-Map-Size": "64",
      "X-Save-Hash": ID,
    };
    const get = (change: Record<string, string>, size = 3) =>
      answering(
        () => new Response(new Uint8Array(size), { headers: { ...headers, ...change } }),
      ).api.save("tag");
    expect(await get({})).toEqual({
      ok: true,
      value: { generation: 5, summary: save, body: new Uint8Array(3) },
    });
    expect(await get({ ETag: 'W/"5"' })).toMatchObject({ value: { generation: 5 } });
    expect(await get({ ETag: "5" })).toMatchObject({ value: { generation: null } });
    for (const result of [
      await get({ "X-Save-Population": "many" }),
      await get({ "X-Save-Hash": "x" }),
      await get({}, MAX_SAVE_BYTES + 1),
    ])
      expect(result).toEqual({ ok: false, reason: "unavailable" });
  });

  test("応答の途中で止まっても、時間切れで終わる", async () => {
    vi.useFakeTimers();
    const api = createApi(async (_, init) => {
      const body = new ReadableStream({
        start: (controller) =>
          init?.signal?.addEventListener("abort", () => controller.error(new Error("中止"))),
      });
      return new Response(body, { headers: { "Content-Type": "application/json" } });
    });
    const waiting = api.me();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await waiting).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("圧縮と検査", () => {
  test("圧縮した街を展開すると、元に戻る。1バイトでも変わっていれば断る", async () => {
    const text = JSON.stringify({ name: "みなと市", tiles: Array(5000).fill(1) });
    const { body, hash } = await packSave(text);
    expect(body.length).toBeLessThan(500);
    expect(await unpackSave(body, hash)).toBe(text);
    const broken = body.slice();
    broken[20] ^= 1;
    expect(await unpackSave(broken, hash)).toBeNull();
    expect(await unpackSave(body.slice(0, -5), hash)).toBeNull();
  });

  test("上限を超えたら、残りを読まずにやめる", async () => {
    let made = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        made++;
        controller.enqueue(new Uint8Array(1000));
      },
    });
    expect(await readAll(endless, 5000)).toBeNull();
    expect(made).toBeLessThan(10);
  });
});

describe("ひも付け", () => {
  test("保存した値を読み戻せる。形が違えば、ひも付いていないものとする", () => {
    const link = addSending({ ...tie("tag", 3), base: "x", keep: true }, ID, "y");
    expect(readLink(JSON.parse(JSON.stringify({ ...link, savedAt: 1 })))).toEqual(link);
    for (const value of [
      undefined,
      null,
      [],
      "tag",
      {},
      { ...link, account: "" },
      { ...link, generation: 1.5 },
      { ...link, base: undefined },
      { ...link, keep: "yes" },
      { ...link, replaced: undefined },
      { ...link, sending: [{ hash: "x", base: "y" }] },
      { ...link, sending: {} },
    ])
      expect(readLink(value)).toBeNull();
  });

  test("送った街は、新しい10回分だけを覚える", () => {
    let link = tie("tag", 0);
    for (let i = 0; i < 15; i++) link = addSending(link, ID, String(i));
    expect(link.sending.map(({ base }) => base)).toEqual(
      Array.from({ length: 10 }, (_, i) => String(i + 5)),
    );
  });
});

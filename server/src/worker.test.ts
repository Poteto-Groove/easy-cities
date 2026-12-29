import assert from "node:assert/strict";
import { CAPACITY_BYTES, type Database } from "./store.ts";
import { addressOf, DAY, HOUR, MINUTE, test, World } from "./testing.ts";
import worker, { hourly } from "./worker.ts";

const WEBHOOK = "https://discord.example/webhooks/1/secret-token";

/** 大きさと、今日の回数を好きに決められる世界。 */
async function watch() {
  const world = await World.open();
  const state = { size: 0, written: 0, read: 0, requests: 0, webhookDown: false, analytics: "ok" };
  const messages: string[] = [];
  const queries: { authorization: string | null; variables: Record<string, string> }[] = [];
  world.store.size = async () => state.size * CAPACITY_BYTES;
  const send: typeof fetch = async (input, init = {}) => {
    const body = JSON.parse(init.body as string);
    if (addressOf(input) === WEBHOOK) {
      if (state.webhookDown) return new Response("no", { status: 500 });
      assert.deepEqual(body.allowed_mentions, { parse: [] });
      messages.push(body.content);
      return new Response(null, { status: 204 });
    }
    assert.equal(addressOf(input), "https://api.cloudflare.com/client/v4/graphql");
    queries.push({
      authorization: new Headers(init.headers).get("Authorization"),
      variables: body.variables,
    });
    if (state.analytics === "error")
      return Response.json({ data: null, errors: [{ message: "secret" }] });
    if (state.analytics === "empty")
      return Response.json({
        data: {
          viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: [], workersInvocationsAdaptive: [] }] },
        },
        errors: null,
      });
    const d1 = { sum: { rowsRead: state.read * 5_000_000, rowsWritten: state.written * 100_000 } };
    const workers = { sum: { requests: state.requests * 100_000 } };
    const accounts = [{ d1AnalyticsAdaptiveGroups: [d1], workersInvocationsAdaptive: [workers] }];
    return Response.json({ data: { viewer: { accounts } }, errors: null });
  };
  /** 1時間進めて確認し、その回に届いた通知を返す。 */
  const run = async (change: Partial<typeof state> = {}) => {
    Object.assign(state, change);
    messages.length = 0;
    world.now += HOUR;
    await hourly({
      store: world.store,
      fetch: send,
      now: () => world.now,
      log: (entry) => world.logs.push(entry),
      webhook: WEBHOOK,
      accountId: "account",
      analyticsToken: "token",
    });
    return [...messages];
  };
  return { world, run, queries };
}

test("容量が50%、75%、90%を超えるたびに、1回ずつ知らせる", async () => {
  const { run } = await watch();
  assert.deepEqual(await run({ size: 0.5 }), []);
  assert.deepEqual(await run({ size: 0.51 }), [
    "【Easy Cities】無料枠の50%を超えました。\nデータベースの容量：255.0MB / 500.0MB",
  ]);
  assert.deepEqual(await run(), []);
  assert.match((await run({ size: 0.76 })).join(), /75%/);
  assert.deepEqual(await run(), []);
  assert.match((await run({ size: 0.91 })).join(), /90%[^]*新しい登録を止めました/);
  // 日付が替わっても、容量は知らせ直さない。
  for (let i = 0; i < 30; i++) assert.deepEqual(await run(), []);
  // 下回ってから、また超えたとき。
  assert.deepEqual(await run({ size: 0.8 }), []);
  assert.match((await run({ size: 0.95 })).join(), /90%/);
});

test("段階を飛ばして超えたら、いちばん高い段階を1回だけ知らせる", async () => {
  const { run } = await watch();
  const sent = await run({ size: 0.92 });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /90%/);
  assert.deepEqual(await run(), []);
});

test("今日の行数と要求数は、日付が替わるたびに知らせ直す", async () => {
  const { world, run, queries } = await watch();
  const sent = await run({ written: 0.6, read: 0.8, requests: 0.95 });
  assert.equal(sent.length, 3);
  assert.match(sent[0], /50%[^]*D1 の書き込み（今日）：60,000 \/ 100,000行/);
  assert.match(sent[1], /75%[^]*D1 の読み取り（今日）：4,000,000 \/ 5,000,000行/);
  assert.match(sent[2], /90%[^]*Worker の要求（今日）：95,000 \/ 100,000回/);
  assert.deepEqual(await run(), []);
  assert.deepEqual(queries[0], {
    authorization: "Bearer token",
    variables: {
      account: "account",
      date: "2027-01-01",
      start: "2027-01-01T00:00:00Z",
      end: "2027-01-01T01:00:00Z",
    },
  });
  world.now += DAY;
  assert.equal((await run()).length, 3);
  assert.deepEqual(await run({ written: 0, read: 0, requests: 0 }), []);
});

test("通知に失敗したら記録に残し、次の回に送り直す。通知先は記録に残さない", async () => {
  const { world, run } = await watch();
  assert.deepEqual(await run({ size: 0.6, webhookDown: true }), []);
  assert.deepEqual(world.logs, [{ event: "hourly-capacity", reason: "status-500" }]);
  assert.equal(await world.count("alerts"), 0);
  assert.equal((await run({ webhookDown: false })).length, 1);
  assert.ok(!JSON.stringify(world.logs).includes("secret"));
});

test("無料枠を使い切って印を書けなくても、毎時知らせ、残りの確認も続ける", async () => {
  const { world, run } = await watch();
  const { claimAlerts } = world.store;
  const full = "D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade";
  const tried: string[] = [];
  world.store.claimAlerts = async (kind) => {
    tried.push(kind);
    throw new Error(full);
  };
  for (let i = 0; i < 2; i++) {
    const sent = await run({ written: 1 });
    assert.equal(sent.length, 1);
    assert.match(sent[0], /使い切りました/);
  }
  assert.deepEqual(tried.slice(0, 4), ["capacity", "written", "read", "requests"]);
  assert.ok(world.logs.every(({ reason }) => reason === "daily-limit"));
  world.store.claimAlerts = claimAlerts;
  assert.deepEqual(await run({ written: 0 }), []);
});

test("集計を読めなくても、容量は確認する。まだ使っていない日は0とみなす", async () => {
  const { world, run } = await watch();
  assert.equal((await run({ size: 0.6, analytics: "error" })).length, 1);
  assert.deepEqual(world.logs, [{ event: "hourly-usage", reason: "analytics" }]);
  assert.deepEqual(await run({ analytics: "empty" }), []);
  assert.equal(world.logs.length, 1);
});

test("1時間ごとの確認で、期限切れの行を消す", async () => {
  const { world, run } = await watch();
  await world.browser().visit("google", "waiting");
  await world.player("google", "1001");
  world.now -= HOUR - 9 * MINUTE;
  await run();
  assert.equal(await world.count("pending"), 1);
  await run();
  assert.equal(await world.count("pending"), 0);
  assert.equal(await world.count("sessions"), 1);
  world.now += 7 * DAY;
  await run();
  assert.equal(await world.count("journal"), 1);
  world.now += DAY;
  await run();
  assert.equal(await world.count("journal"), 0);
  world.now += 30 * DAY;
  await run();
  assert.equal(await world.count("sessions"), 0);
  assert.equal(await world.count("accounts"), 1);
});

/** Worker の入口に渡す値。通信はしない経路だけを試す。 */
function environment(world: World, size: number): Env {
  const db: Database = {
    prepare: (sql) => {
      const statement = world.db.prepare(sql);
      if (sql !== "SELECT 1") return statement;
      return {
        bind: () => statement,
        all: async () => ({ results: [], meta: { changes: 0, size_after: size } }),
      };
    },
    batch: (statements) => world.db.batch(statements),
  };
  const secret = "test";
  return {
    DB: db as unknown as D1Database,
    APP_ORIGIN: "https://cities.poteto.eat",
    API_STOPPED: "0",
    SIGNING_KEY: secret,
    GOOGLE_CLIENT_ID: "google-id",
    GOOGLE_CLIENT_SECRET: secret,
    DISCORD_CLIENT_ID: "discord-id",
    DISCORD_CLIENT_SECRET: secret,
    GITHUB_CLIENT_ID: "github-id",
    GITHUB_CLIENT_SECRET: secret,
    ALERT_WEBHOOK_URL: secret,
    ANALYTICS_ACCOUNT_ID: secret,
    ANALYTICS_TOKEN: secret,
  };
}

test("Worker の入口は、設定した値で動き、容量が90%を超えたら新しい登録だけを断る", async () => {
  const world = await World.open();
  const origin = "https://cities.poteto.eat";
  const hash = (text: string) =>
    crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(text))
      .then((bytes) => Buffer.from(bytes).toString("hex"));
  const call = async (path: string, size: number, init: RequestInit = {}) => {
    const request = new Request(origin + path, init) as Parameters<typeof worker.fetch>[0];
    return worker.fetch(request, environment(world, size));
  };
  const login = await call("/api/login/google", 0);
  const location = new URL(login.headers.get("Location") ?? "");
  assert.equal(location.searchParams.get("client_id"), "google-id");
  assert.equal(location.searchParams.get("redirect_uri"), `${origin}/api/callback/google`);
  assert.equal((await call("/api/me", 0)).status, 401);

  const pending = await hash("token");
  const now = Math.floor(Date.now() / 1000);
  const waiting = {
    purpose: "register",
    provider: "google",
    subject: "1",
    sessionHash: null,
  } as const;
  await world.store.addPending(pending, waiting, now);
  const register = (size: number) =>
    call("/api/account", size, {
      method: "POST",
      headers: { Origin: origin, "X-Easy-Cities": "1", Cookie: "__Host-pending=token" },
      body: JSON.stringify({ pending }),
    });
  assert.equal((await register(CAPACITY_BYTES * 0.9 + 1)).status, 503);
  assert.equal((await register(CAPACITY_BYTES * 0.9)).status, 201);
});

test("容量は、データベース全体の大きさを読む", async () => {
  const world = await World.open();
  const before = await world.store.size();
  assert.ok(before > 0);
  const browser = await world.player("google", "1001");
  await browser.put(0, "x".repeat(200_000));
  assert.ok((await world.store.size()) - before >= 200_000);
});

test("復元の間に止めると、どの要求も1時間ごとの確認も、データベースに触れない", async () => {
  const world = await World.open();
  const untouched = {
    prepare: () => assert.fail("読み書きした"),
    batch: () => assert.fail("読み書きした"),
  };
  // 配信するときに付ける値は、設定の型に入らない。
  for (const value of ["1", "", "true"]) {
    const env = {
      ...environment(world, 0),
      DB: untouched as unknown as D1Database,
      API_STOPPED: value,
    } as unknown as Env;
    for (const [method, path] of [
      ["GET", "/api/me"],
      ["PUT", "/api/save"],
      ["DELETE", "/api/account"],
      ["GET", "/api/callback/google?code=x&state=y"],
    ]) {
      const request = new Request(`https://cities.poteto.eat${path}`, { method });
      const response = await worker.fetch(request as Parameters<typeof worker.fetch>[0], env);
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { error: "stopped" });
      assert.equal(response.headers.get("Cache-Control"), "no-store");
    }
    await worker.scheduled({} as ScheduledController, env);
  }
});

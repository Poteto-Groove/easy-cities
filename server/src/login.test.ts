import assert from "node:assert/strict";
import { PROVIDERS } from "./store.ts";
import { DAY, errorOf, MINUTE, ORIGIN, statuses, test, World } from "./testing.ts";

const subjects = { google: "1001", discord: "2002", github: "3003" } as const;

test("3つのサービスで登録し、別のブラウザから同じアカウントに入れる", async () => {
  const world = await World.open();
  for (const provider of PROVIDERS) {
    const first = await world.player(provider, subjects[provider]);
    const second = world.browser();
    assert.deepEqual(await second.visit(provider, subjects[provider]), {
      account: "logged-in",
      provider,
      pending: null,
    });
    const me = await second.open();
    assert.equal(me.account, first.tag);
    assert.deepEqual(me.providers, [provider]);
  }
  assert.equal(await world.count("accounts"), 3);
});

test("認証先へは、決まった範囲、PKCE、固定の戻り先だけを送る", async () => {
  const world = await World.open();
  const scopes = { google: "openid", discord: "identify", github: null };
  for (const provider of PROVIDERS) {
    const { searchParams } = await world.browser().start(provider);
    assert.equal(searchParams.get("scope"), scopes[provider]);
    assert.equal(searchParams.get("code_challenge_method"), "S256");
    assert.match(searchParams.get("code_challenge") ?? "", /^[\w-]{43}$/);
    assert.equal(searchParams.get("redirect_uri"), `${ORIGIN}/api/callback/${provider}`);
    assert.equal(searchParams.has("nonce"), provider === "google");
  }
});

test("Cookie は __Host- で始め、HttpOnly、Secure、SameSite=Lax、Path=/ を付ける", async () => {
  const world = await World.open();
  const browser = world.browser();
  const start = await browser.request("/api/login/google");
  const { searchParams } = new URL(start.headers.get("Location") ?? "");
  const code = encodeURIComponent(`1001|${searchParams.get("nonce")}`);
  const back = await browser.request(
    `/api/callback/google?state=${searchParams.get("state")}&code=${code}`,
  );
  const pending = new URLSearchParams(
    new URL(back.headers.get("Location") ?? "").hash.slice(1),
  ).get("pending");
  const done = await browser.confirm("/api/account", pending);
  const lines = [start, back, done].flatMap((response) => response.headers.getSetCookie());
  const names = new Set(lines.map((line) => line.split("=")[0]));
  assert.deepEqual(names, new Set(["__Host-login", "__Host-pending", "__Host-session"]));
  for (const line of lines)
    for (const part of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"])
      assert.ok(line.includes(part), line);
});

test("# 以降には、目的、ログイン先の種類、確認待ちの識別子だけを入れる", async () => {
  const world = await World.open();
  const browser = world.browser();
  const at = await browser.start("google");
  const query = `state=${at.searchParams.get("state")}&code=1001|${at.searchParams.get("nonce")}`;
  const { hash } = new URL(
    (await browser.request(`/api/callback/google?${query}`)).headers.get("Location") ?? "",
  );
  assert.match(hash, /^#account=register&provider=google&pending=[0-9a-f]{64}$/);
  assert.ok(!hash.includes(browser.cookies.get("__Host-pending") ?? "?"));
});

test("同意するまで、アカウントの行を作らない", async () => {
  const world = await World.open();
  const browser = world.browser();
  const { pending } = await browser.visit("google", "1001");
  for (const table of ["accounts", "identities", "sessions", "journal"])
    assert.equal(await world.count(table), 0);
  assert.equal((await browser.confirm("/api/account", pending)).status, 201);
  for (const table of ["accounts", "identities", "sessions", "journal"])
    assert.equal(await world.count(table), 1);
  assert.equal(await world.count("pending"), 0);
});

test("同時に2回押しても、アカウントは1つだけできる", async () => {
  const world = await World.open();
  const browser = world.browser();
  const { pending } = await browser.visit("google", "1001");
  const responses = await Promise.all([1, 2].map(() => browser.confirm("/api/account", pending)));
  assert.deepEqual(statuses(responses), [201, 409]);
  // 別のブラウザで、同じ人の登録を同時に確かめた場合。
  const [a, b] = [world.browser(), world.browser()];
  const [x, y] = [await a.visit("github", "3003"), await b.visit("github", "3003")];
  const both = await Promise.all([
    a.confirm("/api/account", x.pending),
    b.confirm("/api/account", y.pending),
  ]);
  assert.deepEqual(statuses(both), [201, 409]);
  assert.equal(await world.count("accounts"), 2);
  assert.equal(await world.count("identities"), 2);
  assert.equal(await world.count("journal"), 2);
});

test("登録の確認中に別のタブでログイン、登録、ログアウトをすると、待っていた登録は無効になる", async () => {
  const world = await World.open();
  await world.player("discord", "2002");
  const others = {
    login: async (browser: ReturnType<World["browser"]>) =>
      void (await browser.visit("discord", "2002")),
    register: async (browser: ReturnType<World["browser"]>) => {
      const { pending } = await browser.visit("github", "3003");
      await browser.confirm("/api/account", pending);
    },
    logout: async (browser: ReturnType<World["browser"]>) =>
      void (await browser.call("POST", "/api/logout")),
    // ログインしてからログアウトし、始めたときと同じ「未ログイン」に戻った場合。
    both: async (browser: ReturnType<World["browser"]>) => {
      await browser.visit("discord", "2002");
      await browser.call("POST", "/api/logout");
    },
  };
  for (const [name, other] of Object.entries(others)) {
    const browser = world.browser();
    const { pending } = await browser.visit("google", "1001");
    await other(browser);
    const response = await browser.confirm("/api/account", pending);
    assert.equal(response.status, 409, name);
    assert.equal(await errorOf(response), "pending-invalid");
  }
  assert.equal((await world.rows("SELECT * FROM identities WHERE provider = 'google'")).length, 0);
});

test("確認待ちは10分で切れる", async () => {
  const world = await World.open();
  const browser = world.browser();
  const { pending } = await browser.visit("google", "1001");
  world.now += 10 * MINUTE;
  assert.equal((await browser.confirm("/api/account", pending)).status, 409);
  assert.equal(await world.count("accounts"), 0);
});

test("state、nonce、認証先、目的の書き換え、期限切れ、使い回しを断る", async () => {
  const world = await World.open();
  const browser = world.browser();
  const expired = { account: "expired", provider: "google", pending: null };

  let at = await browser.start("google");
  assert.deepEqual(await browser.finish("google", "1001", at, { state: "other" }), expired);

  // 1回照合したら、Cookie は消えている。
  assert.deepEqual(await browser.finish("google", "1001", at), expired);

  at = await browser.start("google");
  assert.equal((await browser.finish("discord", "1001", at)).account, "expired");

  at = await browser.start("google");
  assert.equal(
    (await browser.finish("google", "1001", at, { code: "1001|other" })).account,
    "failed",
  );
  world.services.claims = { aud: "someone-else" };
  assert.equal((await browser.visit("google", "1001")).account, "failed");
  world.services.claims = { iss: "https://evil.example" };
  assert.equal((await browser.visit("google", "1001")).account, "failed");
  world.services.claims = { exp: world.now };
  assert.equal((await browser.visit("google", "1001")).account, "failed");
  world.services.claims = {};

  at = await browser.start("google");
  world.now += 10 * MINUTE;
  assert.deepEqual(await browser.finish("google", "1001", at), expired);

  // 目的は署名付きの Cookie の中にあるため、書き換えると読めなくなる。
  at = await browser.start("google");
  const [value, signature] = decodeURIComponent(browser.cookies.get("__Host-login") ?? "").split(
    ".",
  );
  const flow = JSON.parse(Buffer.from(value, "base64url").toString()) as object;
  const forged = Buffer.from(JSON.stringify({ ...flow, purpose: "link" })).toString("base64url");
  browser.cookies.set("__Host-login", encodeURIComponent(`${forged}.${signature}`));
  assert.deepEqual(await browser.finish("google", "1001", at), expired);

  at = await browser.start("discord");
  assert.equal(
    (await browser.finish("discord", "2002", at, { iss: "https://evil.example" })).account,
    "expired",
  );
  for (const table of ["accounts", "pending"]) assert.equal(await world.count(table), 0);
});

test("認証をやめたとき、サービスが失敗したとき、何も変えずに戻る", async () => {
  const world = await World.open();
  const browser = world.browser();
  const at = await browser.start("github");
  const state = at.searchParams.get("state");
  const response = await browser.request(`/api/callback/github?state=${state}&error=access_denied`);
  assert.equal(response.headers.get("Location"), `${ORIGIN}/#account=cancelled&provider=github`);
  assert.equal((await browser.visit("github", "bad")).account, "failed");
  world.services.down = true;
  assert.equal((await browser.visit("github", "3003")).account, "failed");
  assert.equal(await world.count("pending"), 0);
});

test("途中でセッションが替わったら、始めた処理を断る", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await world.player("discord", "2002");
  const at = await browser.start("github", "link");
  // 別のタブで、別の人としてログインし直す。最初の処理の Cookie は残しておく。
  const flow = browser.cookies.get("__Host-login") ?? "";
  await browser.visit("discord", "2002");
  browser.cookies.set("__Host-login", flow);
  assert.equal((await browser.finish("github", "3003", at)).account, "expired");
  assert.equal(await world.count("identities"), 2);
});

test("ログイン先を足し、外せる。最後の1つは外せない", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await browser.link("discord", "2002");
  await browser.link("github", "3003");
  assert.deepEqual((await browser.open()).providers, ["discord", "github", "google"]);
  assert.equal((await browser.call("DELETE", "/api/links/google")).status, 204);
  assert.equal(await errorOf(await browser.call("DELETE", "/api/links/google")), "not-linked");
  assert.equal((await browser.call("DELETE", "/api/links/github")).status, 204);
  const last = await browser.call("DELETE", "/api/links/discord");
  assert.equal(last.status, 409);
  assert.equal(await errorOf(last), "last-login");
  assert.deepEqual((await browser.open()).providers, ["discord"]);
  const kinds = await world.rows("SELECT kind, provider FROM journal ORDER BY seq");
  assert.deepEqual(
    kinds.map(({ kind, provider }) => `${String(kind)} ${String(provider)}`),
    ["register google", "link discord", "link github", "unlink google", "unlink github"],
  );
});

test("解除すると、ほかの端末はログアウトする。残すことも選べる", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await browser.link("discord", "2002");
  await browser.link("github", "3003");
  const other = world.browser();
  await other.visit("discord", "2002");
  await other.open();
  const stranger = await world.player("google", "1009");
  const status = async (who: typeof browser) => (await who.call("GET", "/api/me")).status;

  assert.equal((await browser.call("DELETE", "/api/links/github?others=keep")).status, 204);
  assert.equal(await status(other), 200);
  // 外せなかったときは、ログアウトさせない。
  assert.equal((await browser.call("DELETE", "/api/links/github")).status, 404);
  assert.equal(await status(other), 200);
  assert.equal((await browser.call("DELETE", "/api/links/discord")).status, 204);
  assert.deepEqual([await status(browser), await status(other)], [200, 401]);
  assert.equal((await browser.call("DELETE", "/api/links/google")).status, 409);
  assert.equal(await status(stranger), 200);
});

test("すべての端末からログアウトできる。ほかの人には影響しない", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const other = world.browser();
  await other.visit("google", "1001");
  const stranger = await world.player("google", "1009");
  const wrong = await browser.call("DELETE", "/api/sessions", { "X-Account": stranger.tag });
  assert.equal(wrong.status, 409);
  assert.equal(await world.count("sessions"), 3);
  assert.equal((await browser.call("DELETE", "/api/sessions")).status, 204);
  assert.equal(browser.cookies.has("__Host-session"), false);
  assert.equal((await other.call("GET", "/api/me")).status, 401);
  assert.equal((await stranger.call("GET", "/api/me")).status, 200);
});

test("本人確認をやり直すと、前のトークンは使えなくなる", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const thief = world.browser();
  for (const [name, value] of browser.cookies) thief.cookies.set(name, value);
  thief.tag = browser.tag;
  world.now += 11 * MINUTE;
  // 失敗した確認では、替えない。
  assert.equal((await browser.visit("google", "1009", "verify")).account, "not-linked");
  assert.equal((await thief.call("GET", "/api/me")).status, 200);
  assert.equal((await browser.visit("google", "1001", "verify")).account, "verified");
  assert.equal((await thief.call("DELETE", "/api/account")).status, 401);
  assert.equal(await world.count("sessions"), 1);
  assert.equal((await browser.call("DELETE", "/api/account")).status, 204);
});

test("ページを開くだけでも、最後に使った時刻が1日1回進む", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  for (let day = 0; day < 3; day++) {
    world.now += 20 * DAY;
    assert.equal((await browser.call("GET", "/api/me")).status, 200);
  }
  assert.deepEqual(await world.rows("SELECT used_at FROM sessions"), [{ used_at: world.now }]);
});

test("2つのログイン先を同時に外しても、1つは残る", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await browser.link("discord", "2002");
  const responses = await Promise.all(
    ["google", "discord"].map((provider) => browser.call("DELETE", `/api/links/${provider}`)),
  );
  assert.deepEqual(statuses(responses), [204, 409]);
  assert.equal(await world.count("identities"), 1);
  assert.equal((await world.rows("SELECT * FROM journal WHERE kind = 'unlink'")).length, 1);
});

test("別のアカウントで使用中のログイン先と、同じサービスの2つ目は足せない", async () => {
  const world = await World.open();
  await world.player("discord", "2002");
  const browser = await world.player("google", "1001");
  assert.equal((await browser.visit("discord", "2002", "link")).account, "in-use");
  assert.equal((await browser.visit("google", "1009", "link")).account, "already-linked");

  // 確認画面を出している間に、別の人が登録した場合。
  const { pending } = await browser.visit("github", "3003", "link");
  await world.player("github", "3003");
  assert.equal((await browser.confirm("/api/links", pending)).status, 409);
  assert.deepEqual((await browser.open()).providers, ["google"]);
});

test("追加は、押して確定するまで反映されない。同時に2回押しても1つだけ", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const { account, pending } = await browser.visit("discord", "2002", "link");
  assert.equal(account, "link");
  assert.deepEqual((await browser.open()).providers, ["google"]);
  const responses = await Promise.all([1, 2].map(() => browser.confirm("/api/links", pending)));
  assert.deepEqual(statuses(responses), [204, 409]);
  assert.deepEqual((await browser.open()).providers, ["discord", "google"]);
  assert.equal((await world.rows("SELECT * FROM journal WHERE kind = 'link'")).length, 1);
});

test("追加の確認画面を2つ開いても、画面に出ているログイン先と違うものは足されない", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const first = await browser.visit("discord", "2002", "link");
  const second = await browser.visit("github", "3003", "link");
  // Cookie は後の確認待ちに替わっている。
  assert.equal((await browser.confirm("/api/links", first.pending)).status, 409);
  assert.deepEqual((await browser.open()).providers, ["google"]);
  assert.equal((await browser.confirm("/api/links", second.pending)).status, 204);
  assert.deepEqual((await browser.open()).providers, ["github", "google"]);
});

test("登録の確認待ちで追加を、追加の確認待ちで登録を確定できない", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const link = await browser.visit("discord", "2002", "link");
  assert.equal((await browser.confirm("/api/account", link.pending)).status, 409);
  const register = await browser.visit("github", "3003");
  assert.equal(register.account, "register");
  assert.equal((await browser.confirm("/api/links", register.pending)).status, 409);
  assert.equal(await world.count("accounts"), 1);
  assert.equal(await world.count("identities"), 1);
});

test("確定するときに画面から届いたログイン先の種類は使わない", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const { pending } = await browser.visit("discord", "2002", "link");
  const body = JSON.stringify({ pending, provider: "github", subject: "9999" });
  assert.equal((await browser.call("POST", "/api/links", {}, body)).status, 204);
  const added = await world.rows(
    "SELECT provider, subject FROM identities WHERE provider <> 'google'",
  );
  assert.deepEqual(added, [{ provider: "discord", subject: "2002" }]);
});

test("別のセッションでは、始めた追加を確定できない", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const { pending } = await browser.visit("github", "3003", "link");
  const cookie = browser.cookies.get("__Host-pending") ?? "";
  const other = await world.player("discord", "2002");
  other.cookies.set("__Host-pending", cookie);
  assert.equal((await other.confirm("/api/links", pending)).status, 409);
  assert.equal(await world.count("identities"), 2);
});

test("本人確認から10分を過ぎると、追加、解除、退会ができない。登録済みのログイン先で確認し直すとできる", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await browser.link("discord", "2002");
  const { pending } = await browser.visit("github", "3003", "link");
  world.now += 9 * MINUTE;
  const late = await browser.visit("github", "3003", "link");
  world.now += 2 * MINUTE;
  assert.notEqual(pending, late.pending);
  for (const response of [
    await browser.confirm("/api/links", late.pending),
    await browser.call("DELETE", "/api/links/discord"),
    await browser.call("DELETE", "/api/account"),
  ]) {
    assert.equal(response.status, 403);
    assert.equal(await errorOf(response), "verify-required");
  }
  assert.equal((await browser.visit("github", "3003", "link")).account, "verify-required");
  assert.equal(await world.count("identities"), 2);

  // 登録していないログイン先や、別の人のログイン先では、確認したことにならない。
  await world.player("github", "3999");
  assert.equal((await browser.visit("google", "1002", "verify")).account, "not-linked");
  assert.equal((await browser.visit("github", "3999", "verify")).account, "not-linked");
  assert.equal((await browser.call("DELETE", "/api/links/discord")).status, 403);

  assert.equal((await browser.visit("discord", "2002", "verify")).account, "verified");
  // 待っていた追加は、確認し直した後に確定できる。
  assert.equal((await browser.confirm("/api/links", late.pending)).status, 204);
  assert.equal((await browser.call("DELETE", "/api/links/discord")).status, 204);
  assert.equal((await browser.call("DELETE", "/api/account")).status, 204);
});

test("ログインしていないと、追加と再確認を始められない", async () => {
  const browser = (await World.open()).browser();
  for (const purpose of ["link", "verify"])
    assert.equal((await browser.visit("google", "1001", purpose)).account, "signed-out");
  assert.equal((await browser.request("/api/login/google?purpose=other")).status, 404);
  assert.equal((await browser.request("/api/login/twitter")).status, 404);
});

test("セッションは、最後に使ってから30日、作ってから180日で切れる", async () => {
  const world = await World.open();
  const idle = await world.player("google", "1001");
  world.now += 30 * DAY;
  assert.equal((await idle.call("GET", "/api/me")).status, 401);

  const active = await world.player("discord", "2002");
  for (let day = 0; day < 179; day += 20) {
    assert.equal((await active.call("GET", "/api/saves")).status, 200, `${day}日目`);
    world.now += 20 * DAY;
  }
  assert.equal((await active.call("GET", "/api/saves")).status, 401);
});

test("最後に使った時刻の更新は1日1回まで", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const used = async () =>
    (await world.rows<{ used_at: number }>("SELECT used_at FROM sessions"))[0].used_at;
  const first = await used();
  world.now += DAY - 1;
  await browser.call("GET", "/api/saves");
  assert.equal(await used(), first);
  world.now += 1;
  await browser.call("GET", "/api/saves");
  assert.equal(await used(), world.now);
});

test("ログインし直すと、このブラウザの前のセッションを消す", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const old = browser.cookies.get("__Host-session") ?? "";
  await browser.visit("google", "1001");
  assert.equal(await world.count("sessions"), 1);
  const stolen = world.browser();
  stolen.cookies.set("__Host-session", old);
  assert.equal((await stolen.call("GET", "/api/me")).status, 401);
});

test("ログアウトすると、セッションと確認待ちが消える", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await browser.visit("discord", "2002", "link");
  assert.equal((await browser.call("POST", "/api/logout")).status, 204);
  assert.equal(browser.cookies.size, 0);
  for (const table of ["sessions", "pending"]) assert.equal(await world.count(table), 0);
  assert.equal((await browser.call("GET", "/api/me")).status, 401);
});

test("止めた人は、どのログイン先でも入れず、理由を受け取る。街は残り、解除すると続きができる", async () => {
  const world = await World.open();
  const [browser, other] = [
    await world.player("google", "1001"),
    await world.player("google", "9"),
  ];
  await browser.link("github", "2002");
  await browser.put(0, "city");
  const [{ id }] = await world.rows<{ id: string }>(
    "SELECT account_id AS id FROM identities WHERE subject = '1001'",
  );
  // 手順書（docs/tasks/14-cloud-save-suspend.md）と同じ文。
  await world.rows("UPDATE accounts SET suspended = 'load' WHERE id = ?1", id);
  // セッションの行を消す前でも、消した後でも使えない。
  for (const clear of [false, true]) {
    if (clear) await world.rows("DELETE FROM sessions WHERE account_id = ?1", id);
    assert.equal((await browser.call("GET", "/api/me")).status, 401);
    assert.equal((await browser.put(1, "more")).status, 401);
    assert.equal((await browser.call("DELETE", "/api/account")).status, 401);
    assert.equal((await browser.visit("google", "1001", "verify")).account, "signed-out");
  }
  for (const [provider, subject] of [
    ["google", "1001"],
    ["github", "2002"],
  ] as const) {
    const fresh = world.browser();
    assert.deepEqual(await fresh.visit(provider, subject), {
      account: "suspended-load",
      provider,
      pending: null,
    });
    assert.equal(fresh.cookies.size, 0);
  }
  assert.equal(await world.count("pending"), 0);
  // ほかの人は、止めた人のログイン先を自分に足せない。
  assert.equal((await other.visit("github", "2002", "link")).account, "in-use");
  assert.equal((await other.call("GET", "/api/me")).status, 200);

  await world.rows("UPDATE accounts SET suspended = NULL WHERE id = ?1", id);
  assert.equal((await browser.visit("google", "1001")).account, "logged-in");
  await browser.open();
  assert.equal(await (await browser.call("GET", "/api/save")).text(), "city");
});

test("決まった理由のほかでは止められない", async () => {
  const world = await World.open();
  await world.player("google", "1001");
  await assert.rejects(world.rows("UPDATE accounts SET suspended = 'other'"), /CHECK/);
});

test("退会すると、その人の行がすべて消え、やり直しに要る記録だけが残る", async () => {
  const world = await World.open();
  const other = await world.player("discord", "2002");
  await other.put(0, "other");
  // 登録より前から、別のブラウザに残っていた確認待ち。
  const second = world.browser();
  await second.visit("github", "3003");
  const browser = await world.player("google", "1001");
  await browser.put(0, "mine");
  const link = await browser.visit("github", "3003", "link");
  await browser.confirm("/api/links", link.pending);
  await browser.visit("discord", "2009", "link");
  assert.equal((await browser.call("DELETE", "/api/account")).status, 204);
  assert.equal(browser.cookies.size, 0);
  for (const table of ["accounts", "identities", "sessions", "saves"])
    assert.equal(await world.count(table), 1, table);
  assert.equal(await world.count("pending"), 0);
  const journal = await world.rows("SELECT kind, provider, subject FROM journal ORDER BY seq");
  assert.deepEqual(journal.slice(1), [
    { kind: "register", provider: "google", subject: "1001" },
    { kind: "link", provider: "github", subject: "3003" },
    { kind: "leave", provider: null, subject: null },
  ]);
  assert.equal((await other.open()).save?.population, 5);
  world.now += 8 * DAY;
  await world.store.purge(world.now);
  assert.equal(await world.count("journal"), 0);
});

test("同時に2回退会しても、記録は1つ", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const responses = await Promise.all([1, 2].map(() => browser.call("DELETE", "/api/account")));
  assert.ok(responses.some(({ status }) => status === 204));
  assert.equal((await world.rows("SELECT * FROM journal WHERE kind = 'leave'")).length, 1);
});

test("別のホストのページからの要求では、状態が変わらない", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await browser.put(0, "city");
  const { pending } = await browser.visit("discord", "2002", "link");
  const requests: [string, string, string?][] = [
    ["POST", "/api/account", JSON.stringify({ pending })],
    ["POST", "/api/links", JSON.stringify({ pending })],
    ["PUT", "/api/save", "evil"],
    ["DELETE", "/api/save"],
    ["DELETE", "/api/links/google"],
    ["DELETE", "/api/account"],
    ["POST", "/api/logout"],
  ];
  const wrong: Record<string, string>[] = [
    { Origin: "https://evil.example" },
    { Origin: "null" },
    { Origin: "" },
    { "X-Easy-Cities": "" },
  ];
  for (const [method, path, body] of requests)
    for (const headers of wrong) {
      const response = await browser.call(method, path, { "If-Match": '"1"', ...headers }, body);
      assert.equal(response.status, 403, `${method} ${path}`);
    }
  const me = await browser.open();
  assert.deepEqual([me.providers, me.generation], [["google"], 1]);
});

test("新しい登録だけを止められる", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const waiting = world.browser();
  const { pending } = await waiting.visit("discord", "2002");
  world.closed = true;
  const refused = await waiting.confirm("/api/account", pending);
  assert.equal(refused.status, 503);
  assert.equal(await errorOf(refused), "registration-closed");
  assert.equal((await browser.put(0, "city")).status, 200);
  assert.equal((await world.browser().visit("google", "1001")).account, "logged-in");
  await browser.link("github", "3003");
  // 再開すれば、待っていた登録を続けられる。
  world.closed = false;
  assert.equal((await waiting.confirm("/api/account", pending)).status, 201);
});

test("受け取ったのは利用者 ID だけを残し、メールアドレスやトークンは残さない", async () => {
  const world = await World.open();
  const browser = await world.player("discord", "2002");
  await browser.put(0, "city");
  const token = browser.cookies.get("__Host-session") ?? "?";
  const tables = ["accounts", "identities", "sessions", "pending", "saves", "journal", "alerts"];
  const all = JSON.stringify(
    await Promise.all(tables.map((table) => world.rows(`SELECT * FROM ${table}`))),
  );
  for (const secret of ["secret@example.com", "token-2002", token])
    assert.ok(!all.includes(secret), secret);
});

test("記録に、認証コード、利用者 ID、トークン、URL を残さない", async () => {
  const world = await World.open();
  const browser = world.browser();
  world.services.down = true;
  await browser.visit("google", "1001");
  world.services.down = false;
  await browser.visit("github", "bad");
  assert.deepEqual(world.logs, [
    { event: "login", method: "GET", reason: "network" },
    { event: "login", method: "GET", reason: "token" },
  ]);
});

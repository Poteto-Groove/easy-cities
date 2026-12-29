import assert from "node:assert/strict";
import { MAX_SAVE_BYTES } from "./app.ts";
import { type Database, Store } from "./store.ts";
import { DAY, errorOf, HOUR, MINUTE, outline, statuses, test, World } from "./testing.ts";

interface Conflict {
  error: string;
  generation: number;
  save: { generation: number; hash: string; population: number } | null;
}

test("保存した街を、別の端末で同じバイト列のまま受け取る", async () => {
  const world = await World.open();
  const pc = await world.player("google", "1001");
  const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i * 7);
  const headers = { ...outline("x"), "If-Match": '"0"' };
  const saved = await pc.call("PUT", "/api/save", headers, bytes);
  assert.deepEqual([saved.status, saved.headers.get("ETag")], [200, '"1"']);
  assert.deepEqual(await saved.json(), { generation: 1, savedAt: world.now });

  const phone = world.browser();
  await phone.visit("google", "1001");
  const me = await phone.open();
  assert.deepEqual(me.save, {
    generation: 1,
    savedAt: world.now,
    kept: false,
    population: 1,
    money: -500,
    month: 12,
    mapSize: 128,
    hash: outline("x")["X-Save-Hash"],
  });
  const response = await phone.call("GET", "/api/save");
  assert.equal(response.headers.get("ETag"), '"1"');
  assert.equal(response.headers.get("X-Save-Money"), "-500");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
});

test("2端末が同じ世代から同時に保存すると、片方だけが成功し、もう片方に最新の概要を返す", async () => {
  const world = await World.open();
  const pc = await world.player("google", "1001");
  const phone = world.browser();
  await phone.visit("google", "1001");
  await phone.open();
  await pc.put(0, "start");
  const responses = await Promise.all([pc.put(1, "pc"), phone.put(1, "phone!")]);
  assert.deepEqual(statuses(responses), [200, 412]);
  const lost = responses.find(({ status }) => status === 412);
  const { generation, save } = (await (lost as Response).json()) as Conflict;
  assert.equal(generation, 2);
  assert.equal(save?.population, responses[0].status === 200 ? 2 : 6);
  assert.equal(lost?.headers.get("ETag"), '"2"');
  assert.equal(await world.count("saves"), 2);
});

test("応答が失われた後に送り直すと、最新の hash が同じなので成功だと分かる", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await browser.put(0, "city");
  const again = await browser.put(0, "city");
  assert.equal(again.status, 412);
  const { generation, save } = (await again.json()) as Conflict;
  assert.equal(save?.hash, outline("city")["X-Save-Hash"]);
  // その世代から続けられる。
  assert.equal((await browser.put(generation, "later")).status, 200);
});

test("別のタブで B に替わった後、A の街を開いたタブは B の街を読み書きできない", async () => {
  const world = await World.open();
  const b = await world.player("discord", "2002");
  await b.put(0, "city-b");
  const tab = await world.player("google", "1001");
  await tab.put(0, "a");
  await tab.visit("discord", "2002"); // 同じブラウザの別のタブ。tab.tag は A のまま。
  const before = await world.rows("SELECT * FROM saves");
  const used = await world.rows("SELECT used_at FROM sessions");
  world.now += 2 * DAY;
  const responses = [
    await tab.put(1, "overwrite"),
    await tab.call("GET", "/api/save"),
    await tab.call("GET", "/api/saves"),
    await tab.call("GET", "/api/saves/1"),
    await tab.call("DELETE", "/api/save", { "If-Match": '"1"' }),
    await tab.call("DELETE", "/api/links/discord"),
    await tab.call("DELETE", "/api/account"),
    await tab.confirm("/api/links", null),
    await tab.call("GET", "/api/save", { "X-Account": "" }),
  ];
  for (const response of responses) {
    assert.equal(response.status, 409);
    assert.equal(await errorOf(response), "account-changed");
  }
  assert.deepEqual(await world.rows("SELECT * FROM saves"), before);
  assert.deepEqual(await world.rows("SELECT used_at FROM sessions"), used);
});

test("他人の tag を付けても、自分のものにしか届かない", async () => {
  const world = await World.open();
  const victim = await world.player("google", "1001");
  await victim.put(0, "victim");
  const attacker = await world.player("discord", "2002");
  assert.equal((await attacker.call("GET", "/api/save")).status, 404);
  assert.equal((await attacker.call("GET", "/api/saves/1")).status, 404);
  assert.deepEqual(await attacker.saves(), []);
  attacker.tag = victim.tag;
  assert.equal((await attacker.put(1, "x")).status, 409);
  assert.equal((await attacker.call("DELETE", "/api/save", { "If-Match": '"1"' })).status, 409);
  const stranger = world.browser();
  stranger.tag = victim.tag;
  for (const [method, path] of [
    ["GET", "/api/save"],
    ["GET", "/api/saves"],
    ["DELETE", "/api/account"],
  ] as const)
    assert.equal((await stranger.call(method, path)).status, 401);
  assert.equal(await (await victim.call("GET", "/api/save")).text(), "victim");
});

test("街を消すと履歴も消え、古い世代の端末は消した街を復活させられない", async () => {
  const world = await World.open();
  const pc = await world.player("google", "1001");
  await pc.put(0, "one");
  world.now += HOUR;
  await pc.put(1, "two");
  assert.equal((await pc.call("DELETE", "/api/save", { "If-Match": '"1"' })).status, 412);
  const deleted = await pc.call("DELETE", "/api/save", { "If-Match": '"2"' });
  assert.deepEqual([deleted.status, deleted.headers.get("ETag")], [200, '"3"']);
  assert.equal(await world.count("saves"), 0);
  const old = await pc.put(2, "zombie");
  assert.equal(old.status, 412);
  assert.deepEqual(await old.json(), { error: "conflict", generation: 3, save: null });
  assert.equal(await world.count("saves"), 0);
  // 利用者が選んで送り直せば、続きの世代で保存できる。
  assert.equal((await pc.put(3, "again")).headers.get("ETag"), '"4"');
});

test("消す街がなければ、何も書かない", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  for (let i = 0; i < 3; i++) {
    const response = await browser.call("DELETE", "/api/save", { "If-Match": '"0"' });
    assert.deepEqual([response.status, await response.json()], [200, { generation: 0 }]);
  }
  assert.equal((await world.rows("SELECT * FROM journal WHERE kind = 'delete-save'")).length, 0);
});

test("保存と削除が同時に届いても、片方だけが成功する", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await browser.put(0, "one");
  const responses = await Promise.all([
    browser.put(1, "two"),
    browser.call("DELETE", "/api/save", { "If-Match": '"1"' }),
  ]);
  assert.deepEqual(statuses(responses), [200, 412]);
  const rows = await world.count("saves");
  const deletions = (await world.rows("SELECT * FROM journal WHERE kind = 'delete-save'")).length;
  assert.deepEqual([rows > 0, deletions], responses[0].status === 200 ? [true, 0] : [false, 1]);
});

test("5分おきに同期を続けると、今の街と、約1時間おきの街が残る", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const start = world.now;
  for (let i = 0; i <= 12 * 8; i++) {
    world.now = start + i * 5 * MINUTE;
    assert.equal((await browser.put(i, `city-${i}`)).status, 200);
    const saves = await browser.saves();
    assert.ok(saves.length <= 5);
    assert.equal(saves[0].savedAt, world.now);
    // 最新を除いて、となりの街とは1時間以上離れている。
    for (let j = 1; j + 1 < saves.length; j++)
      assert.ok(saves[j].savedAt - saves[j + 1].savedAt >= HOUR);
  }
  const ages = (await browser.saves()).map(({ savedAt }) => (world.now - savedAt) / MINUTE);
  assert.deepEqual(ages, [0, 60, 120, 180, 240]);
});

test("1時間以上あけて同期すると、最新を含めて5世代が残る", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  for (let i = 0; i < 8; i++) {
    await browser.put(i, `city-${i}`);
    world.now += HOUR;
  }
  const saves = await browser.saves();
  assert.deepEqual(
    saves.map(({ generation }) => generation),
    [8, 7, 6, 5, 4],
  );
  assert.equal(await (await browser.call("GET", "/api/saves/5")).text(), "city-4");
  assert.equal((await browser.call("GET", "/api/saves/3")).status, 404);
  assert.equal((await browser.call("GET", "/api/saves/x")).status, 404);
});

test("食い違いで残した街は、何度同期しても消えず、5世代と1時間の間隔に数えない", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const start = world.now;
  for (let i = 0; i < 6; i++) {
    world.now = start + i * HOUR;
    await browser.put(i, `cloud-${i}`);
  }
  // クラウドの最新（6）を残し、端末の街を送る。5分後から、5分おきに同期を続ける。
  world.now += 5 * MINUTE;
  assert.equal((await browser.put(6, "device", { "X-Save-Keep": "1" })).status, 200);
  let saves = await browser.saves();
  assert.deepEqual(
    saves.map(({ generation, kept }) => [generation, kept]),
    [
      [7, false],
      [6, true],
      [5, false],
      [4, false],
      [3, false],
      [2, false],
    ],
  );
  const resumed = world.now;
  for (let i = 1; i <= 12 * 6; i++) {
    world.now = resumed + i * 5 * MINUTE;
    assert.equal((await browser.put(6 + i, `device-${i}`)).status, 200);
    saves = await browser.saves();
    assert.deepEqual(
      saves.filter(({ kept }) => kept).map(({ generation }) => generation),
      [6],
    );
    const rest = saves.filter(({ kept }) => !kept);
    assert.ok(rest.length <= 5);
    for (let j = 1; j + 1 < rest.length; j++)
      assert.ok(rest[j].savedAt - rest[j + 1].savedAt >= HOUR);
  }
  assert.equal(saves.length, 6);
  assert.equal(await (await browser.call("GET", "/api/saves/6")).text(), "cloud-5");

  // 次に食い違ったら、置き換える。
  const { generation } = await browser.open();
  assert.equal((await browser.put(generation, "third", { "X-Save-Keep": "1" })).status, 200);
  saves = await browser.saves();
  assert.deepEqual(
    saves.filter(({ kept }) => kept).map((save) => save.generation),
    [generation],
  );
  assert.equal(saves.length, 6);
});

test("食い違いを重ねても、前に残した街が履歴に戻らず、間隔が崩れない", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const start = world.now;
  const at = async (minutes: number, generation: number, keep: "0" | "1") => {
    world.now = start + minutes * MINUTE;
    const response = await browser.put(generation, `at-${minutes}`, { "X-Save-Keep": keep });
    assert.equal(response.status, 200);
  };
  await at(0, 0, "0");
  await at(5, 1, "0");
  await at(60, 2, "1"); // 5分の街を残す
  await at(120, 3, "0");
  await at(180, 4, "1"); // 120分の街を残す
  assert.deepEqual(
    (await browser.saves()).map(({ generation, kept }) => [generation, kept]),
    [
      [5, false],
      [4, true],
      [3, false],
      [1, false],
    ],
  );
});

test("残した街との間隔が1時間に満たなくても、間引かない", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await browser.put(0, "a");
  world.now += 5 * MINUTE;
  await browser.put(1, "b", { "X-Save-Keep": "1" }); // a に印
  world.now += 5 * MINUTE;
  await browser.put(2, "c"); // b の1つ前は印の付いた a だけなので、b は残る
  assert.deepEqual(
    (await browser.saves()).map(({ generation }) => generation),
    [3, 2, 1],
  );
});

test("食い違いの保存に失敗したら、前に残した街の印も変えない", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await browser.put(0, "a");
  await browser.put(1, "b", { "X-Save-Keep": "1" });
  const before = await browser.saves();
  assert.equal((await browser.put(1, "c", { "X-Save-Keep": "1" })).status, 412);
  assert.deepEqual(await browser.saves(), before);
});

test("世代と最新のセーブの番号がずれていても、次の保存が成功する", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await browser.put(0, "a");
  await world.rows("UPDATE accounts SET generation = 9");
  const me = await browser.open();
  assert.deepEqual([me.generation, me.save?.generation], [9, 1]);
  const save = await browser.call("GET", "/api/save");
  assert.deepEqual([save.headers.get("ETag"), save.headers.get("X-Save-Generation")], ['"9"', "1"]);
  assert.equal((await browser.put(9, "b")).headers.get("ETag"), '"10"');
  assert.deepEqual(
    (await browser.saves()).map(({ generation }) => generation),
    [10, 1],
  );
});

test("512KBまで受け付け、超えたら読まずに断る", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const send = (body: BodyInit, generation: number, headers = {}) =>
    browser.call(
      "PUT",
      "/api/save",
      { ...outline("x"), "If-Match": `"${generation}"`, ...headers },
      body,
    );
  const full = new Uint8Array(MAX_SAVE_BYTES).fill(0xab);
  assert.equal((await send(full, 0)).status, 200);
  const back = new Uint8Array(await (await browser.call("GET", "/api/save")).arrayBuffer());
  assert.deepEqual([back.length, back.every((byte) => byte === 0xab)], [MAX_SAVE_BYTES, true]);

  const over = new Uint8Array(MAX_SAVE_BYTES + 1);
  assert.equal((await send(over, 1)).status, 413);
  assert.equal(
    (await send(new Uint8Array(1), 1, { "Content-Length": String(MAX_SAVE_BYTES + 1) })).status,
    413,
  );
  assert.equal((await send(new Uint8Array(), 1)).status, 400);
  assert.equal((await browser.open()).generation, 1);
});

test("概要は、整数と範囲を確かめてから使う", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const wrong: Record<string, string>[] = [
    { "X-Save-Population": "" },
    { "X-Save-Population": "-1" },
    { "X-Save-Population": "1.5" },
    { "X-Save-Population": "1e3" },
    { "X-Save-Population": "0x10" },
    { "X-Save-Population": "1000000001" },
    { "X-Save-Money": "9007199254740993" },
    { "X-Save-Money": "NaN" },
    { "X-Save-Month": "-1" },
    { "X-Save-Map-Size": "100" },
    { "X-Save-Hash": "abc" },
    { "X-Save-Hash": "A".repeat(64) },
    { "X-Save-Keep": "yes" },
  ];
  for (const headers of wrong) {
    const response = await browser.put(0, "city", headers);
    assert.equal(response.status, 400, JSON.stringify(headers));
  }
  assert.equal(await world.count("saves"), 0);
  for (const value of ["", "0", "*", 'W/"0"', '"-1"', '"a"'])
    assert.equal((await browser.put(0, "city", { "If-Match": value })).status, 428, value);
});

test("同期は1人1日300回まで。UTC の日付が替わると戻り、ほかの人には影響しない", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  const other = await world.player("discord", "2002");
  for (let i = 0; i < 300; i++) assert.equal((await browser.put(i, "city")).status, 200);
  // 断られた保存は数えない。
  assert.equal((await browser.put(5, "city")).status, 412);
  world.now += HOUR;
  const refused = await browser.put(300, "city");
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get("Retry-After"), String(23 * HOUR));
  assert.equal(await errorOf(refused), "sync-limit");
  assert.equal((await browser.open()).generation, 300);
  assert.equal((await other.put(0, "city")).status, 200);
  world.now += 23 * HOUR;
  assert.equal((await browser.put(300, "city")).status, 200);
});

/** 書き込みの枠を使い切った D1 の代わり。 */
function exhausted(db: Database, message: string): Database {
  const refuse = async () => {
    throw new Error(message);
  };
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      return /^\s*SELECT/.test(sql)
        ? statement
        : { bind: () => ({ ...statement, all: refuse }) as never, all: refuse };
    },
    batch: refuse,
  };
}

test("無料枠を使い切ったら、翌日まで待つように返し、消えていないことが分かる", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await browser.put(0, "city");
  world.now += 2 * DAY;
  await browser.visit("google", "1001");
  const message =
    "D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade to a paid plan or wait";
  const normal = world.deps.store;
  world.deps.store = new Store(exhausted(world.db, message));
  for (const response of [
    await browser.put(1, "next"),
    await browser.call("DELETE", "/api/save", { "If-Match": '"1"' }),
    await browser.call("DELETE", "/api/account"),
  ]) {
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("Retry-After"), String(DAY));
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(await errorOf(response), "daily-limit");
  }
  // 読み出しは続けられる。最後に使った時刻を書けなくても止めない。
  world.now += DAY;
  assert.equal(await (await browser.call("GET", "/api/save")).text(), "city");
  world.deps.store = new Store(exhausted(world.db, "D1_ERROR: Exceeded maximum DB size"));
  assert.equal((await browser.put(1, "next")).status, 507);
  world.deps.store = normal;
  assert.equal((await browser.open()).generation, 1);
});

test("内部のエラーの内容を返さず、記録にも値を残さない", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  world.deps.store = new Store(exhausted(world.db, "D1_ERROR: near 'secret-value': syntax error"));
  const response = await browser.put(0, "city");
  assert.deepEqual([response.status, await response.json()], [500, { error: "internal" }]);
  assert.deepEqual(world.logs, [{ event: "error", method: "PUT", name: "Error" }]);
});

test("どの応答も保存させない。知らない経路は 404", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  for (const path of ["/api/me", "/api/save", "/api/saves", "/api/login/google", "/api/nothing"]) {
    const response = await browser.call("GET", path);
    assert.equal(response.headers.get("Cache-Control"), "no-store", path);
  }
  assert.equal((await browser.call("GET", "/api/nothing")).status, 404);
  assert.equal(world.logs.length, 0);
});

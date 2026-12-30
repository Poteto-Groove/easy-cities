import assert from "node:assert/strict";
import { type Backup, Store } from "./store.ts";
import { Browser, HOUR, openDatabase, test, World } from "./testing.ts";

/** D1 の復元の代わり。その時点の全部の表を写しておき、あとで丸ごと戻す。 */
const TABLES = ["accounts", "identities", "sessions", "pending", "saves", "journal"];

async function snapshot(world: World): Promise<() => Promise<void>> {
  const bodies = TABLES.map((table) => (table === "saves" ? "*, hex(body) AS body" : "*"));
  const copy = await Promise.all(
    TABLES.map((table, i) => world.rows(`SELECT ${bodies[i]} FROM ${table}`)),
  );
  return async () => {
    for (const table of [...TABLES].reverse()) await world.rows(`DELETE FROM ${table}`);
    for (const [i, table] of TABLES.entries())
      for (const row of copy[i]) {
        const names = Object.keys(row);
        const marks = names.map((name) => (name === "body" ? "unhex(?)" : "?"));
        await world.rows(
          `INSERT INTO ${table} (${names.join(", ")}) VALUES (${marks.join(", ")})`,
          ...(Object.values(row) as (string | number | null)[]),
        );
      }
  };
}

const tags = () => {
  let count = 0;
  return () => `new-tag-${++count}`;
};

/** 復元する時点の後に、いろいろな変更があった世界。 */
async function history() {
  const world = await World.open();
  const keeper = await world.player("google", "keeper"); // 遊び続けた人
  await keeper.put(0, "keeper-1");
  const cleaner = await world.player("google", "cleaner"); // 街を消した人
  await cleaner.put(0, "cleaner-1");
  const leaver = await world.player("google", "leaver"); // 退会した人
  await leaver.put(0, "leaver-1");
  const mover = await world.player("google", "mover"); // ログイン先を入れ替えた人
  await mover.link("discord", "mover-d");
  await mover.put(0, "mover-1");
  const stale = new Browser(world);
  for (const [name, value] of leaver.cookies) stale.cookies.set(name, value);
  const restoreDatabase = await snapshot(world);

  world.now += HOUR;
  await keeper.put(1, "keeper-2");
  for (const [browser, subject] of [
    [cleaner, "cleaner"],
    [leaver, "leaver"],
    [mover, "mover"],
  ] as const)
    await browser.visit("google", subject, "verify");
  await cleaner.call("DELETE", "/api/save", { "If-Match": '"1"' });
  await leaver.call("DELETE", "/api/account");
  await mover.link("github", "777");
  await mover.call("DELETE", "/api/links/google");
  await mover.call("DELETE", "/api/links/discord");
  const newcomer = await world.player("google", "newcomer"); // 後から登録した人
  await newcomer.put(0, "newcomer-1");
  // mover が外したログイン先で、別の人が登録した。
  const heir = await world.player("discord", "mover-d");
  return { world, restoreDatabase, keeper, cleaner, mover, stale, newcomer, heir };
}

type History = Awaited<ReturnType<typeof history>>;

async function check({ world, keeper, stale }: History, backupSaves: number) {
  const login = async (provider: "google" | "discord" | "github", subject: string) => {
    const browser = world.browser();
    const { account } = await browser.visit(provider, subject);
    return { account, browser };
  };
  // 古いセッションは、全員分が使えない。
  assert.equal(await world.count("sessions"), 0);
  assert.equal((await stale.call("GET", "/api/me")).status, 401);
  // 消した街、退会した人、外したログイン先は戻らない。
  const cleaner = (await login("google", "cleaner")).browser;
  assert.equal((await cleaner.open()).save, null);
  assert.equal((await login("google", "leaver")).account, "register");
  assert.equal((await login("google", "mover")).account, "register");
  // 後から足したログイン先と、後から登録した人は残る。
  const mover = await login("github", "777");
  assert.equal(mover.account, "logged-in");
  assert.deepEqual((await mover.browser.open()).providers, ["github"]);
  assert.equal((await login("google", "newcomer")).account, "logged-in");
  const heir = (await login("discord", "mover-d")).browser;
  assert.deepEqual((await heir.open()).providers, ["discord"]);
  assert.notEqual(heir.tag, mover.browser.tag);
  // 復元で戻る街は、控えた時点のもの。
  assert.equal(await world.count("saves"), backupSaves);
  // 端末の街は別のアカウントの街として扱われ、黙って上書きしない。
  const oldTag = keeper.tag;
  const back = (await login("google", "keeper")).browser;
  back.tag = oldTag;
  assert.equal((await back.put(1, "silent")).status, 409);
  const { generation } = await back.open();
  assert.notEqual(back.tag, oldTag);
  assert.equal(await (await back.call("GET", "/api/save")).text(), "keeper-1");
  assert.equal((await back.put(generation, "keeper-3", { "X-Save-Keep": "1" })).status, 200);
}

test("復元しても、消した街、アカウント、ログイン先、古いセッションが戻らない。続けて2回でも同じ", async () => {
  const past = await history();
  const { world, restoreDatabase } = past;
  const newTag = tags();
  for (let round = 0; round < 2; round++) {
    const backup = await world.store.backup();
    await restoreDatabase();
    assert.equal(await world.store.restore(backup, newTag), 0);
    // 人と記録は控えたとおり。世代も巻き戻らない。
    const { accounts, identities, journal } = await world.store.backup();
    const sorted = (rows: object[]) => rows.map((row) => JSON.stringify(row)).sort();
    assert.deepEqual(sorted(accounts), sorted(backup.accounts));
    assert.deepEqual(sorted(identities), sorted(backup.identities));
    assert.deepEqual(journal, backup.journal);
    await check(past, 2); // keeper と mover の街
    world.now += HOUR;
  }
});

test("復元の後の記録は、控えた記録の続きの番号になる", async () => {
  const { world, restoreDatabase } = await history();
  const backup = await world.store.backup();
  await restoreDatabase();
  await world.store.restore(backup, tags());
  await world.player("google", "after");
  const { journal } = await world.store.backup();
  assert.equal(journal.at(-1)?.seq, (backup.journal.at(-1)?.seq ?? 0) + 1);
});

test("アカウントを控えられなくても、記録からやり直せば同じ結果になる。続けて2回でも同じ", async () => {
  const past = await history();
  const { world, restoreDatabase } = past;
  const newTag = tags();
  for (let round = 0; round < 2; round++) {
    const { journal, identities } = await world.store.backup();
    await restoreDatabase();
    assert.equal(await world.store.rebuild(journal, newTag), 0);
    const rebuilt = await world.store.backup();
    const keys = (rows: Backup["identities"]) =>
      rows.map((row) => `${row.provider} ${row.subject} ${row.account_id}`).sort();
    assert.deepEqual(keys(rebuilt.identities), keys(identities));
    assert.deepEqual(rebuilt.journal, journal);
    await check(past, 2);
    world.now += HOUR;
  }
});

test("別々の時点への復元を重ねても、次の保存が成功する", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await browser.put(0, "first");
  const restoreFirst = await snapshot(world);
  world.now += HOUR;
  await browser.put(1, "second");
  world.now += HOUR;
  await browser.put(2, "third");
  const restoreThird = await snapshot(world);
  const { journal } = await world.store.backup();
  await restoreFirst();
  await world.store.rebuild(journal, tags());
  const backup = await world.store.backup();
  assert.equal(backup.accounts[0].generation, 1);
  await restoreThird();
  await world.store.restore(backup, tags());
  await browser.visit("google", "1001");
  const { generation } = await browser.open();
  assert.equal(generation, 3);
  assert.equal((await browser.put(generation, "fourth")).status, 200);
});

test("止めたログインは、復元しても止まったままで、解除した人は止まらない", async () => {
  const world = await World.open();
  await world.player("google", "1001");
  await world.player("google", "1002");
  const suspend = (subject: string, reason: string | null) =>
    world.rows(
      "UPDATE accounts SET suspended = ?2 WHERE id = (SELECT account_id FROM identities WHERE subject = ?1)",
      subject,
      reason,
    );
  await suspend("1002", "load");
  const restoreDatabase = await snapshot(world);
  await suspend("1001", "exploit");
  await suspend("1002", null);
  const backup = await world.store.backup();
  await restoreDatabase();
  await world.store.restore(backup, tags());
  assert.equal(await world.store.suspension("google", "1001"), "exploit");
  assert.equal(await world.store.suspension("google", "1002"), null);
});

test("消した後に送り直した街は、復元しても残る", async () => {
  const world = await World.open();
  const browser = await world.player("google", "1001");
  await browser.put(0, "old");
  world.now += HOUR;
  await browser.call("DELETE", "/api/save", { "If-Match": '"1"' });
  world.now += HOUR;
  await browser.put(2, "new");
  const restoreDatabase = await snapshot(world);
  const backup = await world.store.backup();
  await restoreDatabase();
  await world.store.restore(backup, tags());
  await browser.visit("google", "1001");
  await browser.open();
  assert.equal(await (await browser.call("GET", "/api/save")).text(), "new");
});

test("ログイン先のないアカウントがあれば、数を返して知らせる", async () => {
  const store = new Store(await openDatabase());
  const account = {
    id: "a",
    created_at: 1,
    generation: 0,
    sync_day: 0,
    sync_count: 0,
    suspended: null,
  };
  assert.equal(
    await store.restore({ accounts: [account], identities: [], journal: [] }, tags()),
    1,
  );
});

test("1000件を超えるアカウントも復元できる", async () => {
  const store = new Store(await openDatabase());
  const ids = Array.from({ length: 2500 }, (_, i) => `account-${i}`);
  const backup: Backup = {
    accounts: ids.map((id) => ({
      id,
      created_at: 1,
      generation: 3,
      sync_day: 0,
      sync_count: 0,
      suspended: null,
    })),
    identities: ids.map((id) => ({
      provider: "google",
      subject: id,
      account_id: id,
      linked_at: 1,
    })),
    journal: [],
  };
  assert.equal(await store.restore(backup, tags()), 0);
  assert.equal((await store.backup()).accounts.length, 2500);
});

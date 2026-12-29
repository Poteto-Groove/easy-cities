/** 経路の側の確認をすり抜けて届いたときも、SQL の条件だけで断れることを確かめる。 */
import assert from "node:assert/strict";
import { type Session, Store } from "./store.ts";
import { MINUTE, test, World } from "./testing.ts";

const OUTLINE = { population: 1, money: 1, month: 1, mapSize: 64, hash: "0".repeat(64) };
const NEXT = { id: "next", tag: "next-tag", sessionHash: "next-session" };

async function signedIn() {
  const world = await World.open();
  await world.player("google", "1001");
  const [{ token_hash }] = await world.rows<{ token_hash: string }>(
    "SELECT token_hash FROM sessions",
  );
  const session = (await world.store.session(token_hash, world.now)) as Session;
  return { world, session };
}

test("本人確認から10分ちょうどまでは追加、解除、退会ができ、過ぎるとできない", async () => {
  const { world, session } = await signedIn();
  const { store } = world;
  const link = (subject: string) =>
    ({ purpose: "link", provider: "discord", subject, sessionHash: session.hash }) as const;
  await store.addPending("late", link("1"), world.now + 5 * MINUTE);
  await store.addPending("in-time", link("2"), world.now + 5 * MINUTE);
  const limit = world.now + 10 * MINUTE;
  assert.equal(await store.link("late", session.hash, limit + 1), false);
  assert.equal(await store.link("in-time", session.hash, limit), true);
  assert.equal(await store.unlink(session, "discord", true, limit + 1), false);
  assert.equal(await store.unlink(session, "discord", true, limit), true);
  assert.equal(await store.leave(session, limit + 1), false);
  assert.equal(await world.count("accounts"), 1);
  assert.equal(await store.leave(session, limit), true);
  const kinds = await world.rows<{ kind: string }>("SELECT kind FROM journal ORDER BY seq");
  assert.deepEqual(
    kinds.map(({ kind }) => kind),
    ["register", "link", "unlink", "leave"],
  );
});

test("失効したセッションからは、すべての端末をログアウトさせられない", async () => {
  const { world, session } = await signedIn();
  const other = world.browser();
  await other.visit("google", "1001");
  await world.store.logout(session.hash, null);
  const left = await world.count("sessions");
  assert.ok(left > 0);
  await world.store.logoutAll(session);
  assert.equal(await world.count("sessions"), left);
});

test("登録は、確認待ちを始めたときと同じセッションの場合だけ通る", async () => {
  const { world, session } = await signedIn();
  const { store } = world;
  const waiting = { purpose: "register", provider: "github", subject: "3003" } as const;
  await store.addPending("signed-out", { ...waiting, sessionHash: null }, world.now);
  assert.equal(await store.register("signed-out", session.hash, NEXT, world.now), undefined);
  await store.addPending("signed-in", { ...waiting, sessionHash: session.hash }, world.now);
  assert.equal(await store.register("signed-in", null, NEXT, world.now), undefined);
  assert.equal(await world.count("accounts"), 1);
  await store.addPending("signed-in", { ...waiting, sessionHash: session.hash }, world.now);
  assert.equal(await store.register("signed-in", session.hash, NEXT, world.now), "github");
  assert.equal(await store.session(session.hash, world.now), undefined);
});

test("ログインすると、このブラウザの確認待ちの行も消す。未登録なら何も消さない", async () => {
  const { world, session } = await signedIn();
  const { store } = world;
  await store.addPending(
    "waiting",
    { purpose: "register", provider: "github", subject: "1", sessionHash: null },
    0,
  );
  const old = { sessionHash: session.hash, pendingHash: "waiting" };
  assert.equal(
    await store.login({ provider: "github", subject: "9", newHash: "new" }, old, world.now),
    false,
  );
  assert.deepEqual([await world.count("sessions"), await world.count("pending")], [1, 1]);
  assert.equal(
    await store.login({ provider: "google", subject: "1001", newHash: "new" }, old, world.now),
    true,
  );
  assert.deepEqual([await world.count("sessions"), await world.count("pending")], [1, 0]);
});

test("削除の直前に別の端末が保存したら、その街を消さない", async () => {
  const { world, session } = await signedIn();
  const { accountId } = session;
  const put = (generation: number, body: string) =>
    world.store.put(
      accountId,
      generation,
      OUTLINE,
      new TextEncoder().encode(body),
      false,
      world.now,
    );
  await put(0, "first");
  let batches = 0;
  const racing = new Store({
    prepare: (sql) => world.db.prepare(sql),
    batch: async (statements) => {
      // 1回目は今の状態の確認、2回目が削除。
      if (++batches === 2) await put(1, "second");
      return world.db.batch(statements);
    },
  });
  const result = await racing.deleteSaves(accountId, 1, world.now);
  assert.equal(result.status, "conflict");
  assert.equal(result.generation, 2);
  assert.deepEqual(
    (await world.store.saves(accountId)).map(({ generation }) => generation),
    [2, 1],
  );
  assert.equal((await world.rows("SELECT * FROM journal WHERE kind = 'delete-save'")).length, 0);
});

test("途中の文が失敗したら、どれも反映しない", async () => {
  const { world, session } = await signedIn();
  await world.store.put(session.accountId, 0, OUTLINE, new Uint8Array([1]), false, world.now);
  // 次の世代の行がすでにあり、追加だけが失敗する状態を作る。
  await world.rows("UPDATE accounts SET generation = 0");
  const failing = world.store.put(
    session.accountId,
    0,
    OUTLINE,
    new Uint8Array([2]),
    true,
    world.now,
  );
  await assert.rejects(failing, /constraint failed/);
  const saves = await world.store.saves(session.accountId);
  assert.deepEqual(
    saves.map(({ generation, kept }) => [generation, kept]),
    [[1, false]],
  );
});

test("アカウントのないセーブやログイン先は作れない（外部キーが有効）", async () => {
  const { world } = await signedIn();
  await assert.rejects(
    world.rows("INSERT INTO identities VALUES ('github', '1', 'nobody', 0)"),
    /FOREIGN KEY/,
  );
});

import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import {
  down,
  hang,
  KEY,
  lost,
  MINUTE,
  NOTE,
  only,
  Page,
  PREVIOUS,
  refuse,
  stored,
  stubStorage,
  town,
  World,
} from "./cloud-testing";

const HOUR = 60 * MINUTE;
const yes = () => true;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  // 保護の状態はページごとに1つなので、前のテストの分を解く。
  stubStorage();
  City.mayWrite = yes;
  City.setAside();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  City.mayWrite = yes;
});

/** 登録して、最初の同期まで済ませた端末。 */
async function synced(money = 1000) {
  const world = new World();
  const storage = stubStorage();
  const line = world.device();
  town(money).save();
  await line.login("a");
  const page = new Page(world, line);
  await page.sync.refresh();
  expect(page.sync.status.kind).toBe("synced");
  line.take();
  return { world, storage, line, page, reopen: () => new Page(world, line) };
}
const moneys = async (world: World, name = "a") => (await world.saves(name)).map((s) => s.money);

describe("ログインしない人", () => {
  test("保存する値に、項目が増えない", () => {
    const storage = stubStorage();
    town(1000, true).save();
    expect(Object.keys(JSON.parse(storage.items.get(KEY) ?? "{}"))).toEqual([
      "size",
      "state",
      "report",
      "tax",
      "budget",
      "autoStreets",
      "streetBlocks",
      "rail",
      "inventory",
      "level",
      "achievements",
      "history",
    ]);
    expect([...storage.items.keys()]).toEqual([KEY]);
  });

  test("起動しても、遊んでも、離れても、1回も通信しない", async () => {
    const storage = stubStorage();
    const world = new World();
    const line = world.device();
    const page = new Page(world, line);
    await page.start();
    for (let i = 0; i < 20; i++) {
      page.play(i);
      expect(page.city.save()).toBe(true);
      world.wait(10 * MINUTE);
      await page.poll();
      page.sync.leave();
      page.sync.cityChanged();
      expect(await page.sync.prepareReplace()).toEqual({ kind: "local" });
    }
    expect(line.calls).toEqual([]);
    expect([...storage.items.keys()]).toEqual([KEY]);
  });

  test("アカウントの画面を開いて確かめても、ログインしていなければ、次の起動で通信しない", async () => {
    stubStorage();
    const world = new World();
    const line = world.device();
    const page = new Page(world, line);
    await page.sync.refresh();
    expect(page.sync.status).toEqual({ kind: "signed-out", expired: false });
    expect(line.take()).toEqual(["GET /me"]);
    await new Page(world, line).start();
    expect(line.take()).toEqual([]);
  });
});

describe("API が使えないとき", () => {
  test.each([
    ["つながらない", down],
    ["HTML を返す", async () => new Response("<!doctype html>", { status: 200 })],
    ["別の JSON を返す", async () => Response.json({ ok: true })],
    ["404", async () => new Response("Not Found", { status: 404 })],
    ["500", refuse(500, "internal")],
    ["使いすぎの制限", async () => new Response("error code: 1015", { status: 429 })],
  ])("%s とき、端末の街と保存は変わらず、間をあけて試し直す", async (_, reply) => {
    const { world, storage, line, reopen } = await synced();
    line.reply = reply;
    const page = reopen();
    await page.start();
    expect(page.sync.status).toMatchObject({ kind: "failed", reason: "unavailable" });
    expect([page.money, page.replaced, page.sync.prompt]).toEqual([1000, 0, null]);
    page.play(2000);
    expect(page.city.save()).toBe(true);
    expect(stored(storage.items)?.state.money).toBe(2000);
    // 1分後から試し直し、直れば続きを送る。
    line.take();
    await page.poll();
    expect(line.take()).toEqual([]);
    line.reply = null;
    world.wait(MINUTE);
    await page.poll();
    expect(line.take()).toEqual(["GET /me", "PUT /save"]);
    expect((await moneys(world))[0]).toBe(2000);
  });

  test("応答がなくても、起動と保存は待たされず、時間切れの後に続けられる", async () => {
    const { line, reopen } = await synced();
    vi.useFakeTimers();
    line.reply = hang;
    const page = reopen();
    let finished = false;
    void page.sync.start().then(() => (finished = true));
    page.play(2000);
    expect(page.city.save()).toBe(true);
    await vi.advanceTimersByTimeAsync(14_000);
    expect([finished, page.sync.status.kind]).toEqual([false, "checking"]);
    await vi.advanceTimersByTimeAsync(2000);
    expect([finished, page.sync.status.kind]).toEqual([true, "failed"]);
  });

  test("失敗が続くと、1分から1時間まで間隔を延ばす", async () => {
    const { world, line, page } = await synced();
    page.play(2000);
    line.reply = down;
    world.wait(5 * MINUTE);
    const waits: number[] = [];
    let last = world.now;
    for (let i = 0; i < 9 * 60 && waits.length < 9; i++) {
      await page.poll();
      if (line.take().length) {
        waits.push((world.now - last) / MINUTE);
        last = world.now;
      }
      world.wait(MINUTE);
    }
    expect(waits).toEqual([0, 1, 2, 4, 8, 16, 32, 60, 60]);
  });

  test.each([
    ["sync-limit", 429],
    ["daily-limit", 503],
  ])("1日の上限（%s）では、次の日まで、離れるときも手動でも送らない", async (reason, status) => {
    const { world, line, page } = await synced();
    page.play(2000);
    line.reply = only("PUT", refuse(status, reason, { "Retry-After": "7200" }));
    world.wait(5 * MINUTE);
    await page.poll();
    expect(line.take()).toEqual(["PUT /save"]);
    expect(page.sync.status).toEqual({ kind: "failed", reason, until: world.now + 2 * HOUR });
    line.reply = null;
    world.wait(2 * HOUR - 1000);
    await page.poll();
    page.sync.leave();
    await page.sync.syncNow();
    // 街を開き直しても、送らない。
    page.sync.cityChanged();
    await page.sync.settled();
    expect(line.take()).toEqual([]);
    world.wait(MINUTE);
    await page.poll();
    expect(line.take()).toEqual(["PUT /save"]);
    expect(page.sync.status.kind).toBe("synced");
  });

  test("期限が切れたら同期を止め、次の起動では通信しない。ログインし直すと続きから送る", async () => {
    const { world, line, page, reopen } = await synced();
    page.play(2000);
    line.reply = refuse(401, "signed-out");
    world.wait(5 * MINUTE);
    await page.poll();
    expect(page.sync.status).toEqual({ kind: "signed-out", expired: true });
    expect(page.city.save()).toBe(true);
    line.take();
    await reopen().start();
    expect(line.take()).toEqual([]);
    line.reply = null;
    const back = reopen();
    await back.sync.refresh();
    expect(back.sync.status.kind).toBe("synced");
    expect((await moneys(world))[0]).toBe(2000);
  });
});

describe("送る", () => {
  test("登録すると、端末の街を送る。ひも付けは街と同じ値に入り、書き出すファイルと前の街には入らない", async () => {
    const world = new World();
    const storage = stubStorage();
    const line = world.device();
    town(1000).save();
    const page = new Page(world, line);
    const made = await page.api.register(await line.visit("new"));
    if (!made.ok) throw new Error(made.reason);
    await page.sync.registered(made.value);
    expect(line.calls[line.calls.length - 1].headers.get("If-Match")).toBe('"0"');
    expect(line.calls[line.calls.length - 1].headers.has("X-Save-Keep")).toBe(false);
    expect(stored(storage.items)?.cloud).toMatchObject({ generation: 1, sending: [] });
    expect(await moneys(world, "new")).toEqual([1000]);
    expect(page.city.toFile(new Date())).not.toContain("tag-");
    expect(page.city.toFile(new Date())).not.toContain('"cloud"');
    expect(City.swap(page.city, town(5))).toEqual({ done: true });
    expect(storage.items.get(PREVIOUS)).not.toContain('"cloud"');
    // 開き直しても、同期が済んだ街だと分かる。
    page.city.save();
    const next = new Page(world, line);
    line.take();
    await next.start();
    expect(line.take()).toEqual(["GET /me"]);
    expect(next.sync.status.kind).toBe("synced");
  });

  test("変わっていて、5分以上たったときだけ送る。一時停止や道具の選択だけでは送らない", async () => {
    const { world, line, page } = await synced();
    page.play(2000);
    world.wait(5 * MINUTE - 1000);
    await page.poll();
    expect(line.take()).toEqual([]);
    world.wait(1000);
    await page.poll();
    expect(line.take()).toEqual(["PUT /save"]);
    const { state } = page.city.engine;
    state.paused = !state.paused;
    state.gameSpeed = 4;
    state.buildMode = "residential";
    state.selectedInfrastructure = "park";
    for (let i = 0; i < 3; i++) {
      world.wait(10 * MINUTE);
      await page.poll();
      page.sync.leave();
      await page.sync.settled();
    }
    // 世代を確かめるだけで、送らない。
    expect(line.take()).toEqual(["GET /me", "GET /me", "GET /me"]);
  });

  test("離れるときと「今すぐ同期」では、5分たっていなくても送る。離れるときは、閉じても送り続ける", async () => {
    const { line, page } = await synced();
    page.play(2000);
    page.sync.leave();
    await page.sync.settled();
    expect(line.calls.map(({ method, keepalive }) => [method, keepalive])).toEqual([["PUT", true]]);
    line.take();
    page.play(3000);
    await page.sync.syncNow();
    expect(line.calls.map(({ method, keepalive }) => [method, keepalive])).toEqual([
      ["GET", false],
      ["PUT", false],
    ]);
  });

  test.each(["small", "medium", "large"] as const)(
    "%s の育った街を保存して開き直しても、変わったことにならない",
    async (size) => {
      stubStorage();
      const city = new City(true, size);
      for (let i = 0; i < 4; i++) city.tick();
      const before = city.fingerprint();
      city.save();
      expect(City.load()?.fingerprint()).toBe(before);
      const file = City.fromFile(city.toFile(new Date()));
      expect("city" in file && file.city.fingerprint()).toBe(before);
      city.tick();
      expect(city.fingerprint()).not.toBe(before);
    },
  );

  test("送る前に端末へ保存できなければ、送らない", async () => {
    const { world, storage, line, page } = await synced();
    page.play(2000);
    storage.allow = (key) => key !== KEY;
    world.wait(5 * MINUTE);
    await page.poll();
    expect(line.take()).toEqual([]);
    expect(page.sync.status).toMatchObject({ kind: "failed", reason: "device" });
    storage.allow = yes;
    world.wait(MINUTE);
    await page.poll();
    expect((await moneys(world))[0]).toBe(2000);
  });

  test("保存の権利を持たないタブと、タブを絞れないブラウザは、送らない", async () => {
    const { world, line, page, reopen } = await synced();
    page.play(2000);
    page.holds = false;
    world.wait(HOUR);
    await page.poll();
    page.sync.leave();
    await page.sync.settled();
    expect(line.take()).toEqual([]);
    const old = reopen();
    old.available = false;
    old.play(3000);
    await old.start();
    world.wait(HOUR);
    await old.poll();
    expect(line.take().filter((call) => call !== "GET /me")).toEqual([]);
    expect(old.sync.status.kind).toBe("unsupported");
    expect(old.city.save()).toBe(true);
    // 確かめられないまま譲ったタブも、試し直さない。
    line.reply = down;
    const away = reopen();
    await away.start();
    away.holds = false;
    line.take();
    world.wait(HOUR);
    await away.poll();
    expect(line.take()).toEqual([]);
  });
});

describe("応答が失われたとき", () => {
  test("開いたまま遊び続けても、食い違いにならず、送った後の分は未同期として残る", async () => {
    const { world, line, page } = await synced();
    page.play(2000);
    line.reply = only("PUT", lost);
    world.wait(5 * MINUTE);
    await page.poll();
    expect(page.sync.status).toMatchObject({ kind: "failed" });
    page.play(3000);
    line.reply = null;
    world.wait(MINUTE);
    await page.poll();
    expect([page.sync.prompt, page.sync.dirty]).toEqual([null, true]);
    expect((await moneys(world))[0]).toBe(2000);
    world.wait(5 * MINUTE);
    await page.poll();
    expect(page.sync.status.kind).toBe("synced");
    expect((await moneys(world))[0]).toBe(3000);
  });

  test("閉じて開き直しても、食い違いにならない。その間に遊んだ分も失わない", async () => {
    const { world, line, page, reopen } = await synced();
    page.play(2000);
    line.reply = only("PUT", lost);
    page.sync.leave();
    await page.sync.settled();
    page.play(3000);
    page.city.save();
    line.reply = null;
    const next = reopen();
    await next.start();
    expect([next.sync.prompt, next.money]).toEqual([null, 3000]);
    expect(next.sync.status.kind).toBe("synced");
    expect((await moneys(world))[0]).toBe(3000);
  });

  test("何度も失敗し、途中の1回だけが届いていても、自分の街だと分かる", async () => {
    const { world, line, page, reopen } = await synced();
    for (const [i, reply] of [down, lost, down, down].entries()) {
      page.play(2000 + i);
      line.reply = only("PUT", reply);
      page.sync.leave();
      await page.sync.settled();
    }
    line.reply = null;
    const next = reopen();
    await next.start();
    expect(next.sync.prompt).toBeNull();
    expect((await moneys(world))[0]).toBe(2003);
  });

  test("送る直前に閉じて届いていなければ、次に開いたときに送る", async () => {
    const { world, storage, line, page, reopen } = await synced();
    page.play(2000);
    line.reply = only("PUT", hang);
    page.sync.leave();
    await vi.waitFor(() => expect(stored(storage.items)?.cloud?.sending).toHaveLength(1));
    line.reply = null;
    const next = reopen();
    await next.start();
    expect(next.sync.status.kind).toBe("synced");
    expect((await moneys(world))[0]).toBe(2000);
  });

  test("送っている間に別のタブへ譲ったら、応答を使わず、次のタブが続きから始める", async () => {
    const { world, storage, line, page, reopen } = await synced();
    page.play(2000);
    let answer = () => {};
    line.reply = only("PUT", async (_, send) => {
      const response = await send();
      await new Promise<void>((resolve) => (answer = resolve));
      return response;
    });
    page.sync.leave();
    await vi.waitFor(async () => expect((await moneys(world))[0]).toBe(2000));
    // 譲る前に保存する。
    page.play(2500);
    page.city.save();
    page.holds = false;
    line.reply = null;
    const next = reopen();
    await next.start();
    const before = new Map(storage.items);
    City.mayWrite = () => page.holds;
    answer();
    await page.sync.settled();
    expect(storage.items).toEqual(before);
    expect([next.sync.prompt, next.sync.status.kind]).toEqual([null, "synced"]);
    expect((await moneys(world))[0]).toBe(2500);
  });
});

describe("食い違い", () => {
  test("クラウドだけが進んでいれば、知らせるだけで、選ぶまで替えない", async () => {
    const { world, storage, line, reopen } = await synced();
    await world.elsewhere("a", town(9000));
    const page = reopen();
    await page.start();
    expect(page.sync.prompt).toMatchObject({ kind: "ahead", save: { money: 9000 } });
    expect([page.money, page.replaced]).toEqual([1000, 0]);
    line.take();
    // 選ぶまでは、端末だけに保存する。
    page.play(1500);
    expect(page.city.save()).toBe(true);
    world.wait(HOUR);
    await page.poll();
    page.sync.leave();
    await page.sync.settled();
    expect(line.take()).toEqual([]);
    expect(await page.sync.chooseCloud(yes)).toEqual({ done: true });
    await page.sync.settled();
    expect([page.money, page.sync.status.kind]).toEqual([9000, "synced"]);
    expect(stored(storage.items)?.state.money).toBe(9000);
    expect(City.previous()?.engine.state.money).toBe(1500);
    expect(await moneys(world)).toEqual([9000, 1000]);
  });

  test("両方が進んだとき、端末の街を選ぶと、クラウドの街を残して送る", async () => {
    const { world, line, page } = await synced();
    await world.elsewhere("a", town(9000));
    page.play(2000);
    world.wait(5 * MINUTE);
    await page.poll();
    expect(page.sync.prompt).toMatchObject({ kind: "diverged", save: { money: 9000 } });
    expect(page.money).toBe(2000);
    line.take();
    expect(await page.sync.chooseDevice()).toBe(true);
    expect(line.calls[line.calls.length - 1].headers.get("X-Save-Keep")).toBe("1");
    expect(page.sync.status.kind).toBe("synced");
    // 直後に何度同期しても、残した街は消えない。
    for (let i = 0; i < 80; i++) {
      page.play(3000 + i);
      world.wait(5 * MINUTE);
      await page.poll();
    }
    const saves = await world.saves("a");
    expect(saves.filter(({ kept }) => kept).map(({ money }) => money)).toEqual([9000]);
    expect(saves).toHaveLength(6);
  });

  test("同じ世代から2つの端末が送ると、片方だけが成功し、もう片方の街も失われない", async () => {
    const { world, line, page } = await synced();
    page.play(2000);
    // 送っている途中で、もう片方が先に届く。
    line.reply = only("PUT", async (_, answer) => {
      await world.elsewhere("a", town(9000));
      return answer();
    });
    await page.sync.syncNow();
    expect(await moneys(world)).toEqual([9000, 1000]);
    expect(page.sync.prompt).toMatchObject({ kind: "diverged", save: { money: 9000 } });
    expect([page.money, page.replaced]).toEqual([2000, 0]);
    expect(City.load()?.engine.state.money).toBe(2000);
  });

  test("端末の街を選んだ後に送れなくても、選んだことと、残す印は、開き直しても残る", async () => {
    const { world, line, page, reopen } = await synced();
    await world.elsewhere("a", town(9000));
    page.play(2000);
    await page.sync.syncNow();
    line.reply = down;
    expect(await page.sync.chooseDevice()).toBe(true);
    line.reply = null;
    const next = reopen();
    await next.start();
    expect([next.sync.prompt, next.sync.status.kind]).toEqual([null, "synced"]);
    expect((await world.saves("a")).map(({ money, kept }) => [money, kept])).toEqual([
      [2000, false],
      [9000, true],
      [1000, false],
    ]);
  });

  test("端末の街を選んでから送るまでに、また別の端末が進めたら、もう一度選んでもらう", async () => {
    const { world, line, page } = await synced();
    await world.elsewhere("a", town(9000));
    page.play(2000);
    await page.sync.syncNow();
    line.reply = down;
    await page.sync.chooseDevice();
    await world.elsewhere("a", town(9500));
    line.reply = null;
    await page.sync.syncNow();
    expect(page.sync.prompt).toMatchObject({ kind: "diverged", save: { money: 9500 } });
    expect(await moneys(world)).toContain(9500);
  });

  test("見比べている間にクラウドが変わったら、違う街には替えず、見比べ直す", async () => {
    const { world, page } = await synced();
    await world.elsewhere("a", town(9000));
    await page.sync.syncNow();
    await world.elsewhere("a", town(9500));
    expect(await page.sync.chooseCloud(yes)).toEqual({ done: false, fault: "changed" });
    expect([page.money, page.replaced]).toEqual([1000, 0]);
    expect(page.sync.prompt).toMatchObject({ save: { money: 9500 } });
  });

  test("受け取っている間に画面を閉じたら、替えない", async () => {
    const { world, storage, page } = await synced();
    await world.elsewhere("a", town(9000));
    await page.sync.syncNow();
    const before = new Map(storage.items);
    expect(await page.sync.chooseCloud(() => false)).toEqual({ done: false, fault: "closed" });
    expect([page.money, page.replaced]).toEqual([1000, 0]);
    expect(storage.items).toEqual(before);
  });

  test("ひも付いていない街は、クラウドに街があれば、選ぶまで送らない", async () => {
    const world = new World();
    stubStorage();
    await world.elsewhere("a", town(9000));
    const line = world.device();
    await line.login("a");
    town(1000).save();
    const page = new Page(world, line);
    await page.sync.refresh();
    expect(page.sync.prompt).toMatchObject({ kind: "untied", save: { money: 9000 } });
    expect(line.take()).toEqual(["GET /me"]);
    expect(await moneys(world)).toEqual([9000]);
  });

  test("破産した街でも、選ぶまで替えない", async () => {
    const { world, page } = await synced();
    Object.assign(page.city.engine.state, { money: -1, gameOver: true });
    await world.elsewhere("a", town(9000));
    await page.sync.syncNow();
    expect(page.sync.prompt).toMatchObject({ kind: "diverged" });
    expect([page.money, page.replaced]).toEqual([-1, 0]);
    expect(await page.sync.chooseCloud(yes)).toEqual({ done: true });
    expect(City.previous()?.engine.state.gameOver).toBe(true);
  });
});

describe("替えられないとき", () => {
  const ahead = async (edit?: (text: string) => string, hash?: string) => {
    const opened = await synced();
    await opened.world.elsewhere("a", town(9000), edit, hash);
    await opened.page.sync.syncNow();
    expect(opened.page.sync.prompt).toMatchObject({ kind: "ahead" });
    return opened;
  };

  test.each([
    ["壊れた街", () => "{", undefined, "broken"],
    ["途中で切れた街", (text: string) => text, "0".repeat(64), "broken"],
    [
      "展開後が5MBを超える街",
      (text: string) => text + " ".repeat(5 * 1024 * 1024),
      undefined,
      "broken",
    ],
    [
      "新しい版の街",
      (text: string) => JSON.stringify({ ...JSON.parse(text), version: 2 }),
      undefined,
      "newer",
    ],
  ] as [string, (text: string) => string, string | undefined, string][])(
    "%sでは、端末の街が変わらない",
    async (_, edit, hash, fault) => {
      const { storage, page } = await ahead(edit, hash);
      const before = new Map(storage.items);
      expect(await page.sync.chooseCloud(yes)).toEqual({ done: false, fault });
      expect([page.money, page.replaced]).toEqual([1000, 0]);
      expect(storage.items).toEqual(before);
      // 端末の街を選ぶことはできる。
      expect(await page.sync.chooseDevice()).toBe(true);
      expect(page.sync.status.kind).toBe("synced");
    },
  );

  test.each([
    ["今の街を残せない", PREVIOUS],
    ["クラウドの街を保存できない", KEY],
  ])("空き容量が足りず、%sときは、替えない", async (_, refused) => {
    const { storage, page } = await ahead();
    const before = new Map(storage.items);
    storage.allow = (key) => key !== refused;
    expect(await page.sync.chooseCloud(yes)).toEqual({ done: false, fault: "device" });
    expect([page.money, page.replaced]).toEqual([1000, 0]);
    expect(storage.items).toEqual(before);
    if (refused === KEY) {
      expect(await page.sync.chooseDevice()).toBe(false);
      expect(page.city.link?.generation).toBe(1);
      expect(page.sync.prompt).not.toBeNull();
    }
  });

  test("読めない街を守っている間は、送らず、選ばせず、替えない。退避した後で選んでもらう", async () => {
    const { world, storage, line, page } = await synced();
    await world.elsewhere("a", town(9000));
    const broken = JSON.stringify({ ...JSON.parse(storage.items.get(KEY) ?? ""), size: "未知" });
    storage.items.set(KEY, broken);
    const next = new Page(world, line, town(5));
    expect(City.unreadable).toBe(broken);
    // 元のデータを書き出すときも、ひも付けは入れない。
    expect(City.unreadableFile).not.toContain('"cloud"');
    expect(JSON.parse(City.unreadableFile ?? "")).toMatchObject({ size: "未知" });
    line.take();
    await next.start();
    world.wait(HOUR);
    await next.poll();
    next.sync.leave();
    await next.sync.settled();
    expect(line.take()).toEqual(["GET /me"]);
    expect([next.sync.status.kind, next.sync.prompt]).toEqual(["blocked", null]);
    expect(await next.sync.chooseCloud(yes)).toMatchObject({ done: false });
    expect(await next.sync.chooseDevice()).toBe(false);
    expect(storage.items.get(KEY)).toBe(broken);
    expect(City.setAside()).toBe(true);
    next.city.save();
    world.wait(HOUR);
    await next.poll();
    expect(next.sync.prompt).toMatchObject({ kind: "untied", save: { money: 9000 } });
    expect([next.money, page.money]).toEqual([5, 1000]);
  });

  test("512KBを超える街は送らず、端末には保存を続ける", async () => {
    const { world, line, page } = await synced();
    const random = () => Math.random().toString(36);
    page.city.achievements.push(Array.from({ length: 80_000 }, random).join(""));
    world.wait(5 * MINUTE);
    await page.poll();
    expect(line.take()).toEqual([]);
    expect(page.sync.status).toMatchObject({ kind: "failed", reason: "too-large" });
    expect(page.city.save()).toBe(true);
  });
});

describe("別のアカウント", () => {
  test("別の人がログインしたら、端末の街を自動では送らない", async () => {
    const { world, line, page, reopen } = await synced();
    page.sync.signedOut(false);
    await line.login("b");
    const next = reopen();
    await next.sync.refresh();
    expect(next.sync.prompt).toMatchObject({ kind: "send", why: "other-account" });
    expect(await moneys(world, "b")).toEqual([]);
    await world.elsewhere("b", town(7000));
    await next.sync.refresh();
    expect(next.sync.prompt).toMatchObject({ kind: "other-account", save: { money: 7000 } });
    line.take();
    world.wait(HOUR);
    await next.poll();
    expect(line.take()).toEqual([]);
    // 選ぶと、今のアカウントの街として続ける。
    expect(await next.sync.chooseDevice()).toBe(true);
    expect((await moneys(world, "b")).slice(0, 2)).toEqual([1000, 7000]);
    expect(await moneys(world, "a")).toEqual([1000]);
  });

  test("遊んでいる途中で、別のタブが別の人に替わっても、その人の街を読み書きしない", async () => {
    const { world, line, page } = await synced();
    await world.elsewhere("b", town(7000));
    await line.login("b");
    page.play(2000);
    world.wait(5 * MINUTE);
    await page.poll();
    expect(line.take()).toEqual(["PUT /save", "GET /me"]);
    expect(page.sync.prompt).toMatchObject({ kind: "other-account" });
    expect([page.money, page.replaced]).toEqual([2000, 0]);
    expect(await moneys(world, "b")).toEqual([7000]);
  });

  test("前の人が1日の上限に達していても、替わった人は待たずに送れる", async () => {
    const { world, line, page } = await synced();
    await world.elsewhere("b", town(7000));
    page.play(2000);
    line.reply = only("PUT", refuse(429, "sync-limit", { "Retry-After": "7200" }));
    await page.sync.syncNow();
    line.reply = null;
    await line.login("b");
    await page.sync.refresh();
    expect(await page.sync.chooseDevice()).toBe(true);
    expect((await moneys(world, "b"))[0]).toBe(2000);
  });

  test("別のアカウントの街を「新しい都市」に替えると、今のアカウントの街として始める", async () => {
    const { world, line, page } = await synced();
    await world.elsewhere("b", town(7000));
    await line.login("b");
    await page.sync.refresh();
    const plan = await page.sync.prepareReplace();
    expect([plan, page.sync.linkFor(plan, true)]).toEqual([{ kind: "local" }, null]);
    page.city = town(5);
    page.city.save();
    page.sync.cityChanged();
    await page.sync.settled();
    expect(page.sync.prompt).toMatchObject({ kind: "untied", save: { money: 7000 } });
    expect(await moneys(world, "b")).toEqual([7000]);
  });

  test("断られ続けても、送り直しを繰り返さない", async () => {
    const { world, line, page } = await synced();
    line.reply = only("PUT", refuse(409, "account-changed"));
    page.play(2000);
    world.wait(5 * MINUTE);
    await page.poll();
    expect(line.take()).toEqual(["PUT /save", "GET /me"]);
    expect(page.sync.status).toMatchObject({ kind: "failed", reason: "unavailable" });
  });

  test("ログアウトしても街は残り、同じ人なら続きから、選ばずに同期する", async () => {
    const { world, line, page, reopen } = await synced();
    page.play(2000);
    await page.api.logout();
    page.sync.signedOut(false);
    page.city.save();
    const next = reopen();
    line.take();
    await next.start();
    expect([next.money, line.take()]).toEqual([2000, []]);
    await line.login("a");
    await next.sync.refresh();
    expect([next.sync.prompt, next.sync.status.kind]).toEqual([null, "synced"]);
    expect((await moneys(world))[0]).toBe(2000);
  });

  test("ログアウトした後に、前の返事が届いても、ログインした状態に戻らない", async () => {
    const { line, page } = await synced();
    page.play(2000);
    for (const method of ["GET", "PUT"]) {
      let answer = () => {};
      line.reply = only(method, async (_, send) => {
        const response = await send();
        await new Promise<void>((resolve) => (answer = resolve));
        return response;
      });
      line.take();
      if (method === "GET") void page.sync.refresh();
      else page.sync.leave();
      await vi.waitFor(() => expect(line.calls).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 5));
      page.sync.signedOut(false);
      answer();
      await page.sync.settled();
      expect([page.sync.me, page.sync.status.kind]).toEqual([null, "signed-out"]);
      line.reply = only("PUT", down);
      await page.sync.refresh();
    }
  });

  test("退会すると、端末の街からひも付けが外れ、街は残る", async () => {
    const { storage, page } = await synced();
    expect(await page.api.leave(page.sync.me?.account ?? "")).toMatchObject({ ok: true });
    page.sync.forget();
    expect(stored(storage.items)).not.toHaveProperty("cloud");
    expect(stored(storage.items)?.state.money).toBe(1000);
    expect(JSON.parse(storage.items.get(NOTE) ?? "")).toMatchObject({ signedIn: false });
  });
});

describe("クラウドの街を消したとき", () => {
  test("消した端末は、選ぶまで送らない。開き直しても復活させず、何度も聞かない", async () => {
    const { world, line, page, reopen } = await synced();
    expect(await page.sync.deleteCloud()).toEqual({ done: true });
    expect([page.money, page.sync.status.kind]).toEqual([1000, "empty"]);
    page.play(2000);
    world.wait(HOUR);
    await page.poll();
    page.sync.leave();
    await page.sync.settled();
    page.city.save();
    const next = reopen();
    await next.start();
    world.wait(HOUR);
    await next.poll();
    expect(line.take().filter((call) => call.startsWith("PUT"))).toEqual([]);
    expect(next.sync.prompt).toBeNull();
    expect(await moneys(world)).toEqual([]);
    expect(await next.sync.sendAgain()).toBe(true);
    expect(await moneys(world)).toEqual([2000]);
  });

  test("ほかの端末は、古い世代の街を黙って送らず、送るかを聞く", async () => {
    const { world, line, page, reopen } = await synced();
    await world.deleteElsewhere("a");
    page.play(2000);
    world.wait(5 * MINUTE);
    await page.poll();
    expect(page.sync.prompt).toMatchObject({ kind: "send", why: "deleted", generation: 2 });
    expect(await moneys(world)).toEqual([]);
    // 送らないと決めたら、次からは聞かない。
    expect(page.sync.decline()).toBe(true);
    const next = reopen();
    line.take();
    await next.start();
    expect([next.sync.prompt, next.sync.status.kind]).toEqual([null, "empty"]);
    expect(line.take()).toEqual(["GET /me"]);
    expect(next.money).toBe(2000);
  });

  test("ひも付いていない街も、クラウドの街が消されていれば、黙って送らない", async () => {
    const { world, line } = await synced();
    await world.deleteElsewhere("a");
    stubStorage();
    const page = new Page(world, line, town(5));
    line.take();
    await page.sync.refresh();
    expect(page.sync.prompt).toMatchObject({ kind: "send", why: "deleted" });
    expect(line.take()).toEqual(["GET /me"]);
    expect(await moneys(world)).toEqual([]);
  });

  test("消す前に別の端末が進めたら、消さずに確かめ直す", async () => {
    const { world, page } = await synced();
    await world.elsewhere("a", town(9000));
    expect(await page.sync.deleteCloud()).toEqual({ done: false, fault: "changed" });
    expect(await moneys(world)).toContain(9000);
    expect(page.sync.prompt).toMatchObject({ kind: "ahead" });
  });
});

describe("履歴", () => {
  test("今の街を「前の街」に残し、選んだ街を新しい世代として送る", async () => {
    const { world, storage, page } = await synced(1000);
    for (const money of [2000, 3000]) {
      page.play(money);
      world.wait(2 * HOUR);
      await page.poll();
    }
    page.play(3500);
    const list = await page.sync.history();
    if (!list.ok) throw new Error(list.reason);
    expect(list.saves.map(({ money }) => money)).toEqual([3000, 2000, 1000]);
    const opened = await page.sync.openHistory(list.saves[1].generation);
    if (!opened.done) throw new Error(opened.fault);
    expect(page.money).toBe(3500);
    expect(await page.sync.restore(opened.city)).toEqual({ done: true });
    await page.sync.settled();
    expect([page.money, page.sync.status.kind]).toEqual([2000, "synced"]);
    expect(City.previous()?.engine.state.money).toBe(3500);
    expect(stored(storage.items)?.cloud?.generation).toBe(4);
    expect((await moneys(world))[0]).toBe(2000);
  });

  test("今の街を残せなければ戻さず、どちらの街で続けるかを選ぶ前にも戻さない", async () => {
    const { world, storage, page } = await synced();
    storage.allow = (key) => key !== PREVIOUS;
    expect(await page.sync.restore(town(5))).toEqual({ done: false, fault: "device" });
    storage.allow = yes;
    await world.elsewhere("a", town(9000));
    await page.sync.syncNow();
    expect(page.sync.canRestore).toBe(false);
    expect(await page.sync.restore(town(5))).toEqual({ done: false, fault: "changed" });
    expect(page.money).toBe(1000);
  });
});

describe("街の入れ替え", () => {
  /** 確認画面で決めて、新しい都市に替える。 */
  async function renew(page: Page, money: number, keepLatest = true) {
    const plan = await page.sync.prepareReplace();
    const next = town(money);
    next.link = page.sync.linkFor(plan, keepLatest);
    page.city = next;
    page.sync.cityChanged();
    next.save();
    await page.sync.settled();
    return plan;
  }
  const kept = async (world: World) =>
    (await world.saves("a")).filter((save) => save.kept).map(({ money }) => money);

  test("残した街がなければ、今の街に印を付けて残し、新しい街を送る", async () => {
    const { world, line, page } = await synced();
    // 替える前に、未同期の分を先に送る。
    page.play(2000);
    expect(await renew(page, 5)).toMatchObject({
      kind: "keep",
      stale: false,
      latest: { money: 2000 },
    });
    expect(line.calls.filter(({ method }) => method === "PUT")).toHaveLength(2);
    expect((await moneys(world))[0]).toBe(5);
    expect(await kept(world)).toEqual([2000]);
    expect(page.sync.status.kind).toBe("synced");
  });

  test.each([
    ["前に残した街をそのままにする", false, [1000]],
    ["今の街を残す", true, [6]],
  ])("続けて2回「新しい都市」を選んでも、選んだ街が残る（%s）", async (_, keepLatest, left) => {
    const { world, page } = await synced(1000);
    await renew(page, 5);
    page.play(6);
    expect(await renew(page, 7, keepLatest)).toMatchObject({
      kind: "choose",
      latest: { money: 6 },
      kept: { money: 1000 },
      stale: false,
    });
    expect([await kept(world), (await moneys(world))[0]]).toEqual([left, 7]);
    // その後に同期を続けても消えない。
    for (let i = 0; i < 80; i++) {
      page.play(100 + i);
      world.wait(5 * MINUTE);
      await page.poll();
    }
    expect(await kept(world)).toEqual(left);
  });

  test("先に同期できなくても替えられ、残るのが最後に同期した街だと分かる", async () => {
    const { world, line, page } = await synced(1000);
    page.play(2000);
    line.reply = only("PUT", refuse(429, "sync-limit", { "Retry-After": "3600" }));
    expect(await renew(page, 5)).toMatchObject({
      kind: "keep",
      stale: true,
      latest: { money: 1000 },
    });
    expect(page.money).toBe(5);
    line.reply = null;
    world.wait(HOUR);
    await page.poll();
    expect([(await moneys(world))[0], await kept(world)]).toEqual([5, [1000]]);
  });

  test("つながらないときは端末の街だけを替え、つながったら、送る前に同じ選択を出す", async () => {
    const { world, line, page, reopen } = await synced(1000);
    await renew(page, 5);
    line.reply = down;
    expect(await renew(page, 7)).toEqual({ kind: "later" });
    expect(await renew(page, 8)).toEqual({ kind: "later" });
    expect(page.money).toBe(8);
    line.reply = null;
    const next = reopen();
    await next.start();
    expect(next.sync.prompt).toMatchObject({
      kind: "keep",
      latest: { money: 5 },
      kept: { money: 1000 },
    });
    world.wait(HOUR);
    await next.poll();
    expect((await moneys(world))[0]).toBe(5);
    expect(await next.sync.chooseKeep(false)).toBe(true);
    expect([(await moneys(world))[0], await kept(world)]).toEqual([8, [1000]]);
  });

  test("つながらないうちに替え、残してある街がなければ、つながったときに印を付けて送る", async () => {
    const { world, line, page } = await synced(1000);
    line.reply = down;
    expect(await renew(page, 5)).toEqual({ kind: "later" });
    line.reply = null;
    await page.sync.syncNow();
    expect(page.sync.prompt).toBeNull();
    expect([(await moneys(world))[0], await kept(world)]).toEqual([5, [1000]]);
  });

  test("選択を待っている間に、もう一度替えても、クラウドの2つの街から選べる", async () => {
    const { world, line, page } = await synced(1000);
    await renew(page, 5);
    line.reply = down;
    await renew(page, 7);
    line.reply = null;
    await page.sync.syncNow();
    expect(await renew(page, 8, false)).toMatchObject({
      kind: "choose",
      latest: { money: 5 },
      kept: { money: 1000 },
      stale: true,
    });
    expect([(await moneys(world))[0], await kept(world)]).toEqual([8, [1000]]);
  });

  test("先に送った分の応答が失われても、届いた街を残す街として扱う", async () => {
    const { world, line, page } = await synced(1000);
    page.play(2000);
    line.reply = only("PUT", lost);
    expect(await renew(page, 5)).toMatchObject({
      kind: "keep",
      stale: false,
      latest: { money: 2000 },
    });
    line.reply = null;
    await page.sync.syncNow();
    expect(page.sync.prompt).toBeNull();
    expect([(await moneys(world))[0], await kept(world)]).toEqual([5, [2000]]);
  });

  test("替えた後で、前の街が届いていたと分かっても、その街に印を付けて残す", async () => {
    const { world, line, page } = await synced(1000);
    page.play(2000);
    // 送った分は、時間切れの後で遅れて届く。
    let arrive = () => Promise.resolve();
    line.reply = async ({ method }, answer) => {
      if (method !== "PUT") return answer();
      arrive = async () => void (await answer());
      line.reply = only("PUT", refuse(507, "storage-full"));
      throw new TypeError("Failed to fetch");
    };
    expect(await renew(page, 5)).toMatchObject({ kind: "keep", stale: true });
    await arrive();
    line.reply = null;
    await page.sync.syncNow();
    expect(page.sync.prompt).toBeNull();
    expect([(await moneys(world))[0], await kept(world)]).toEqual([5, [2000]]);
  });

  test("ログアウトしている端末でも、次にログインしたときに、黙って送らない", async () => {
    const { world, line, page } = await synced(1000);
    await renew(page, 5);
    page.sync.signedOut(false);
    line.take();
    expect(await renew(page, 7)).toEqual({ kind: "later" });
    expect(line.take()).toEqual([]);
    await page.sync.refresh();
    expect(page.sync.prompt).toMatchObject({ kind: "keep" });
    expect((await moneys(world))[0]).toBe(5);
  });

  test("食い違っている間に替えても、クラウドの街を黙って上書きしない", async () => {
    const { world, page } = await synced(1000);
    await world.elsewhere("a", town(9000));
    await page.sync.syncNow();
    expect(await renew(page, 5)).toEqual({ kind: "later" });
    expect(page.sync.prompt).toMatchObject({ kind: "diverged", save: { money: 9000 } });
    expect((await moneys(world))[0]).toBe(9000);
    await page.sync.chooseDevice();
    expect(await kept(world)).toEqual([9000]);
  });
});

describe("見せた後で変わったとき", () => {
  test("見せた選択とクラウドの街が違えば、どちらの街にも替えない", async () => {
    const { world, page } = await synced();
    page.play(2000);
    await world.elsewhere("a", town(9000));
    await page.sync.syncNow();
    const seen = page.sync.prompt;
    expect(seen).toMatchObject({ kind: "diverged", save: { money: 9000 } });
    await world.elsewhere("a", town(9500));
    await page.sync.refresh();
    expect(page.sync.shows(seen)).toBe(false);
    expect(await page.sync.chooseCloud(yes, seen)).toEqual({ done: false, fault: "changed" });
    expect(await page.sync.chooseDevice(seen)).toBe(false);
    expect([page.money, (await moneys(world))[0]]).toEqual([2000, 9500]);
    expect(await page.sync.chooseCloud(yes, page.sync.prompt)).toEqual({ done: true });
  });

  test("消すことを確かめた後で世代が変わったら、確かめ直していても消さない", async () => {
    const { world, page } = await synced();
    const seen = page.sync.me;
    await world.elsewhere("a", town(9000));
    await page.sync.refresh();
    expect(await page.sync.deleteCloud(seen)).toEqual({ done: false, fault: "changed" });
    expect((await moneys(world))[0]).toBe(9000);
  });

  test("変わっていない街でも、見えている間は5分ごとに、ほかの端末の続きを見つける", async () => {
    const { world, line, page } = await synced();
    await world.elsewhere("a", town(9000));
    page.visible = false;
    world.wait(HOUR);
    await page.poll();
    expect(line.take()).toEqual([]);
    page.visible = true;
    world.wait(MINUTE);
    await page.poll();
    expect(line.take()).toEqual(["GET /me"]);
    expect(page.sync.prompt).toMatchObject({ kind: "ahead", save: { money: 9000 } });
  });
});

describe("街を消した後で送ると選んだのに、送れなかったとき", () => {
  test.each([
    ["つながらない", down],
    ["届いたが応答が失われた", lost],
    ["無料枠を使い切った", refuse(503, "daily-limit", { "Retry-After": "3600" })],
  ])("%s なら、開き直した後でも自動で送る", async (_, reply) => {
    const { world, line, page } = await synced();
    expect(await page.sync.deleteCloud()).toEqual({ done: true });
    line.reply = only("PUT", reply);
    await page.sync.sendAgain();
    line.reply = null;
    const next = new Page(world, line);
    await next.start();
    world.wait(HOUR);
    await next.poll();
    expect(await moneys(world)).toEqual([1000]);
    expect([next.sync.prompt, next.sync.status.kind]).toEqual([null, "synced"]);
  });

  test("今日の上限で待っている間に選んでも、次の日に送る", async () => {
    const { world, line, page } = await synced();
    line.reply = only("PUT", refuse(429, "sync-limit", { "Retry-After": "7200" }));
    page.play(2000);
    await page.sync.syncNow();
    line.reply = null;
    await world.deleteElsewhere("a");
    await page.sync.refresh();
    expect(page.sync.prompt).toMatchObject({ kind: "send", why: "deleted" });
    line.reply = only("PUT", refuse(429, "sync-limit", { "Retry-After": "7200" }));
    expect(await page.sync.chooseDevice()).toBe(true);
    line.reply = null;
    // 待っている間に確かめ直しても、選んだことを忘れない。
    await page.sync.refresh();
    expect(await moneys(world)).toEqual([]);
    world.wait(3 * HOUR);
    await page.poll();
    await page.poll();
    expect(await moneys(world)).toEqual([2000]);
  });

  test("送れないうちに別の街に入れ替えたら、新しい街は、選ぶまで送らない", async () => {
    const { world, line, page } = await synced();
    await page.sync.deleteCloud();
    line.reply = only("PUT", down);
    await page.sync.sendAgain();
    const next = town(5000);
    line.reply = down;
    next.link = page.sync.linkFor(await page.sync.prepareReplace(), false);
    line.reply = null;
    page.city = next;
    next.save();
    page.sync.cityChanged();
    await page.sync.settled();
    world.wait(HOUR);
    await page.poll();
    await page.poll();
    expect(await moneys(world)).toEqual([]);
    expect(await page.sync.sendAgain()).toBe(true);
    expect(await moneys(world)).toEqual([5000]);
  });

  test("送らないと選んだら、時間がたっても送らない", async () => {
    const { world, page } = await synced();
    await page.sync.deleteCloud();
    page.play(2000);
    for (let i = 0; i < 3; i++) {
      world.wait(HOUR);
      await page.poll();
    }
    expect(await moneys(world)).toEqual([]);
  });
});

describe("ひも付けが壊れているとき", () => {
  test("街のない別のアカウントにも、選ぶまで送らない", async () => {
    const { storage, world, line } = await synced();
    const data = JSON.parse(storage.items.get(KEY) ?? "");
    storage.items.set(KEY, JSON.stringify({ ...data, cloud: { ...data.cloud, sending: 1 } }));
    await line.login("b");
    let next = new Page(world, line);
    await next.start();
    expect(next.sync.prompt).toMatchObject({ kind: "send", why: "other-account" });
    // 保存して開き直しても、忘れない。
    next.city.save();
    next = new Page(world, line);
    await next.start();
    expect(next.sync.prompt).toMatchObject({ kind: "send" });
    expect(await world.saves("b")).toEqual([]);
    expect(await next.sync.chooseDevice()).toBe(true);
    expect(await world.saves("b")).toHaveLength(1);
  });

  test("ひも付けのない読めない保存は、内側に同じ名前の項目があっても、そのまま書き出す", async () => {
    const { storage, world, line } = await synced();
    const raw = JSON.stringify({ size: "未知", rail: { cloud: { account: "x" } }, level: 1 });
    storage.items.set(KEY, raw);
    void new Page(world, line);
    expect(City.unreadableFile).toBe(raw);
  });

  test("途中で切れた保存を書き出すときも、ひも付けを入れない", async () => {
    const { storage, world, line } = await synced();
    const raw = storage.items.get(KEY) ?? "";
    for (const broken of [raw.slice(0, -1), raw.replace(',"cloud"', '"cloud"')]) {
      storage.items.set(KEY, broken);
      void new Page(world, line);
      expect(City.unreadable).toContain('"cloud"');
      expect(City.unreadableFile).not.toContain('"cloud"');
      expect(JSON.parse(City.unreadableFile ?? "")).toMatchObject({ state: { money: 1000 } });
    }
  });
});

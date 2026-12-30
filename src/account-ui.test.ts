import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { createAccountUi, PLAN_TIMEOUT } from "./account-ui";
import { City } from "./city";
import type { Landing } from "./cloud-api";
import {
  down,
  hang,
  KEY,
  type Line,
  NOTE,
  only,
  Page,
  PREVIOUS,
  refuse,
  stubStorage,
  town,
  World,
} from "./cloud-testing";

const DAY = 86_400_000;
type Part = {
  innerHTML: string;
  textContent: string;
  checked: boolean;
  disabled: boolean;
  onclick?: () => void;
  onchange?: () => void;
};

/** ブラウザの代わりに、書き込んだ HTML にある id だけを部品として返す画面。 */
function screen(world: World, line: Line, first?: City) {
  const page = new Page(world, line, first);
  let parts = new Map<string, Part>();
  let modal = { title: "", body: "", open: false };
  const html = () => modal.body + [...parts.values()].map((part) => part.innerHTML).join("");
  const get = (id: string) => {
    const tag = new RegExp(`<[a-z]+[^>]*\\bid="${id}"[^>]*>`).exec(html())?.[0];
    if (!tag) return null;
    const part = parts.get(id) ?? {
      innerHTML: "",
      textContent: "",
      checked: / checked/.test(tag),
      disabled: / disabled/.test(tag),
    };
    parts.set(id, part);
    return Object.assign(part, { focus: () => {} });
  };
  vi.stubGlobal("document", { getElementById: get });
  const session = new Map<string, string>();
  const toasts: string[] = [];
  const gone: string[] = [];
  const show = (title: string, body: string) => {
    parts = new Map();
    modal = { title, body, open: true };
  };
  const ui = createAccountUi({
    sync: page.sync,
    api: page.api,
    city: () => page.city,
    modal: show,
    isOpen: () => modal.open,
    closeModal: () => (modal.open = false),
    menu: () => {
      show("都市メニュー", ui.menuSection());
      ui.bindMenu();
    },
    toast: (text) => toasts.push(text),
    go: (url) => gone.push(url),
    now: () => world.now,
  });
  const press = (id: string) => {
    const part = get(id);
    if (!part?.onclick) throw new Error(`押せません ${id}`);
    if (part.disabled) throw new Error(`無効です ${id}`);
    part.onclick();
  };
  const settle = async () => {
    // 画面の続きは、通信と同期が済んだ後の、数回の処理で進む。
    for (let quiet = 0; quiet < 5; quiet++) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      await page.sync.settled();
      if (line.waiting) quiet = 0;
    }
  };
  return {
    page,
    ui,
    toasts,
    gone,
    session,
    get,
    show,
    title: () => (modal.open ? modal.title : null),
    text: () => (modal.open ? html() : ""),
    error: () => get("account-error")?.textContent ?? "",
    close: () => (modal.open = false),
    check(id: string, on = true) {
      const part = get(id);
      if (!part) throw new Error(`ありません ${id}`);
      part.checked = on;
      part.onchange?.();
    },
    press,
    settle,
    async click(id: string) {
      press(id);
      await settle();
    },
    async start(landing: Landing | null) {
      vi.stubGlobal("sessionStorage", {
        getItem: (key: string) => session.get(key) ?? null,
        setItem: (key: string, value: string) => session.set(key, value),
        removeItem: (key: string) => session.delete(key),
      });
      await ui.start(landing);
      await settle();
    },
  };
}
type Screen = ReturnType<typeof screen>;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  stubStorage();
  City.mayWrite = () => true;
  City.setAside();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  City.mayWrite = () => true;
});

/** ログインして、同期まで済ませた画面。 */
async function signedIn(providers = 1) {
  const world = new World();
  const storage = stubStorage();
  const line = world.device();
  await line.login("a");
  if (providers > 1) await world.server.addProvider("a");
  town(1000).save();
  const view = screen(world, line);
  await view.start({ outcome: "logged-in", provider: "google" });
  expect(view.page.sync.status.kind).toBe("synced");
  line.take();
  return { world, storage, line, view };
}
async function account(view: Screen) {
  view.show("都市メニュー", view.ui.menuSection());
  view.ui.bindMenu();
  await view.click("account");
}

describe("ログインと登録", () => {
  test("ログインしない人の都市メニューは、案内とログインのボタンだけで、通信しない", () => {
    const world = new World();
    const line = world.device();
    const view = screen(world, line);
    const menu = view.ui.menuSection();
    expect(menu).toContain("ログインしなくても、今と同じように遊べます");
    expect(menu).not.toContain("今すぐ同期");
    expect(line.calls).toEqual([]);
  });

  test("クラウドにつながらなければ、各サービスへ移るボタンを出さず、試し直せる", async () => {
    const world = new World();
    const line = world.device();
    line.reply = async () => new Response("<!doctype html>");
    const view = screen(world, line);
    await account(view);
    expect(view.text()).toContain("クラウドにつながりません。ログインしなくても");
    expect(view.get("go-google")).toBeNull();
    line.reply = null;
    await view.click("retry");
    expect(view.title()).toBe("ログイン");
    await view.click("go-discord");
    expect(view.gone).toEqual(["/api/login/discord?purpose=login"]);
  });

  test("端末に保存できなければ、街を失うので、各サービスへ移らない", async () => {
    const world = new World();
    const storage = stubStorage();
    const view = screen(world, world.device());
    await account(view);
    storage.allow = (key) => key !== KEY;
    await view.click("go-google");
    expect(view.gone).toEqual([]);
    expect(view.error()).toContain("ファイルに保存");
    storage.allow = () => true;
    storage.items.set(KEY, "壊れた街");
    City.load();
    await view.click("go-google");
    expect(view.gone).toEqual([]);
    expect(view.error()).toContain("前の街を守るため");
  });

  test("復旧できないことを確かめ、規約に同意するまで登録できず、開いただけでは何も送らない", async () => {
    const world = new World();
    const line = world.device();
    const pending = await line.visit("new");
    const view = screen(world, line);
    await view.start({ outcome: "register", provider: "google", pending });
    expect(view.text()).toContain("クラウドの街を取り戻せません。運営も復旧できません。");
    expect(view.text()).toContain("前に使ったログイン先で入ると");
    expect([view.get("go-discord"), view.get("go-github")]).not.toContain(null);
    expect(view.get("go-google")).toBeNull();
    expect(() => view.press("register")).toThrow("無効");
    expect(line.calls).toEqual([]);
    view.check("agree");
    // 規約への同意と、両方が要る。
    expect(() => view.press("register")).toThrow("無効");
    view.check("terms");
    view.check("agree", false);
    expect(() => view.press("register")).toThrow("無効");
    view.check("agree");
    await view.click("register");
    expect(line.take()).toEqual(["POST /account", "PUT /save"]);
    // 直後に、2つ目のログイン先を勧める。「あとで」で閉じられる。
    expect(view.title()).toBe("登録しました");
    expect(view.text()).toContain("2つ目のログイン先を追加しませんか？");
    await view.click("later");
    expect(view.title()).toBeNull();
  });

  test.each([
    ["pending-invalid", 409, "ログイン", "やり直してください"],
    ["registration-closed", 503, "新しく登録しますか？", "ただいま新しい登録を止めています"],
    ["daily-limit", 503, "新しく登録しますか？", "今日の無料枠を使い切りました"],
    ["internal", 500, "新しく登録しますか？", "登録できたかを確かめられませんでした"],
  ])("登録に失敗したら（%s）、理由を示す", async (reason, status, title, text) => {
    const world = new World();
    const line = world.device();
    line.reply = refuse(status, reason);
    const view = screen(world, line);
    await view.start({ outcome: "register", provider: "google", pending: "0".repeat(64) });
    view.check("terms");
    view.check("agree");
    await view.click("register");
    expect(view.title()).toBe(title);
    expect(view.text() + view.error()).toContain(text);
    expect(view.page.sync.me).toBeNull();
  });

  test.each([
    ["cancelled", "Google での確認をやめました"],
    ["expired", "確認の期限が切れました"],
    ["failed", "Google で確認できませんでした"],
    ["signed-out", "ログインしていないか、期限が切れています"],
    ["suspended-account", "理由：他人のアカウントや街を使った"],
    ["suspended-load", "理由：サーバーに大きな負担をかけた"],
    ["suspended-exploit", "理由：弱点を悪用した"],
    ["suspended-law", "理由：法律に反する使い方をした"],
  ] as const)("ログインできずに戻ったら（%s）、理由を示し、やり直せる", async (outcome, text) => {
    const world = new World();
    const line = world.device();
    const view = screen(world, line);
    await view.start({ outcome, provider: "google" });
    expect(view.title()).toBe("ログイン");
    expect(view.text()).toContain(text);
    expect(view.get("go-google")).not.toBeNull();
    expect(line.calls).toEqual([]);
  });
});

describe("アカウント", () => {
  test("登録に失敗したとき、送っている間に同意を外していたら、押せないままにする", async () => {
    const world = new World();
    const line = world.device();
    line.reply = refuse(500, "internal");
    const view = screen(world, line);
    await view.start({ outcome: "register", provider: "google", pending: "0".repeat(64) });
    view.check("agree");
    view.check("terms");
    const sent = view.click("register");
    view.check("terms", false);
    await sent;
    expect(view.error()).toContain("登録できたかを確かめられませんでした");
    expect(() => view.press("register")).toThrow("無効");
    view.check("terms");
    line.take();
    await view.click("register");
    expect(line.take()).toEqual(["POST /account"]);
  });

  test("端末への保存と、クラウドとの同期を分けて出し、進むと書き替わる", async () => {
    const { world, view } = await signedIn();
    await account(view);
    expect(view.text()).toContain("この端末に保存しました（");
    expect(view.text()).toContain("クラウドと同期しました（");
    view.page.play(2000);
    view.ui.refreshStatus();
    expect(view.get("cloud-status")?.innerHTML).toContain("未同期の分があります。最後の同期は");
    world.wait(60_000);
    await view.click("cloud-sync");
    view.ui.refreshStatus();
    expect(view.get("cloud-status")?.innerHTML).toContain("クラウドと同期しました（");
  });

  test("無料枠を使い切ったら、クラウドに保存できず、端末には保存していることを示す", async () => {
    const { line, view } = await signedIn();
    await account(view);
    view.page.play(2000);
    line.reply = only("PUT", refuse(503, "daily-limit", { "Retry-After": "3600" }));
    await view.click("cloud-sync");
    view.ui.refreshStatus();
    expect(view.get("cloud-status")?.innerHTML).toContain(
      "クラウドに保存できません。端末には保存しています",
    );
  });

  test("ログイン先が1つの間は、アカウントの画面で常に、都市メニューで30日に1回知らせる", async () => {
    const { world, view } = await signedIn();
    const warned = () => view.ui.menuSection().includes("ログイン先が1つだけです");
    expect(warned()).toBe(true);
    world.wait(2 * 60_000);
    expect(warned()).toBe(false);
    await account(view);
    expect(view.text()).toContain("ログイン先が1つだけです");
    expect(view.get("unlink-google")?.disabled).toBe(true);
    world.wait(29 * DAY);
    expect(warned()).toBe(false);
    world.wait(DAY);
    expect(warned()).toBe(true);
    await world.server.addProvider("a");
    await account(view);
    expect(view.text()).not.toContain("ログイン先が1つだけです");
    world.wait(31 * DAY);
    expect(warned()).toBe(false);
  });

  test("追加は、確認画面で押すまで送らない", async () => {
    const { line, view } = await signedIn();
    const pending = "a".repeat(64);
    await view.start({ outcome: "link", provider: "github", pending });
    expect(view.title()).toBe("GitHub を追加しますか？");
    expect(line.take()).toEqual(["GET /me"]);
    line.reply = async ({ method }, answer) =>
      method === "POST" ? new Response(null, { status: 204 }) : answer();
    await view.click("link");
    expect(line.take()[0]).toBe("POST /links");
    expect(view.text()).toContain("GitHub を追加しました。");
  });

  test("解除の画面では「ほかの端末もログアウトする」を最初から選び、1つに減るなら確かめてもらう", async () => {
    const { line, view } = await signedIn(2);
    const deleted = async (off: boolean) => {
      await account(view);
      await view.click("unlink-google");
      expect(view.get("others")?.checked).toBe(true);
      expect(view.text()).toContain("運営も復旧できません");
      expect(() => view.press("unlink")).toThrow("無効");
      view.check("agree");
      if (off) view.check("others", false);
      line.take();
      line.reply = only("DELETE", refuse(503, "daily-limit"));
      await view.click("unlink");
      line.reply = null;
      return line.take();
    };
    expect(await deleted(false)).toEqual(["DELETE /links/google"]);
    expect(await deleted(true)).toEqual(["DELETE /links/google?others=keep"]);
    expect(view.error()).toContain("今日の無料枠を使い切りました");
  });

  test("本人確認が要ると言われたら、登録済みのログイン先で確認し、戻った画面で押すまで進めない", async () => {
    const { world, line, view } = await signedIn(2);
    await account(view);
    await view.click("leave");
    view.check("agree");
    line.reply = only("DELETE", refuse(403, "verify-required"));
    await view.click("leave");
    expect(view.title()).toBe("本人確認");
    expect(view.get("go-discord")).toBeNull();
    await view.click("go-google");
    expect(view.gone).toEqual(["/api/login/google?purpose=verify"]);
    line.reply = null;

    const back = screen(world, line);
    for (const [key, value] of view.session) back.session.set(key, value);
    line.take();
    await back.start({ outcome: "verified", provider: "google" });
    expect(back.title()).toBe("退会しますか？");
    expect(line.take()).toEqual(["GET /me"]);
    expect(back.session.size).toBe(0);
  });

  test.each([
    ["verify-required", "本人確認", "GitHub を追加する前に"],
    ["not-linked", "本人確認", "今のアカウントのログイン先ではありません"],
    ["in-use", "アカウント", "別のアカウントで使われている"],
    ["already-linked", "アカウント", "登録済みです"],
  ] as const)("追加や確認を断られて戻ったら（%s）、理由を示す", async (outcome, title, text) => {
    const { view } = await signedIn();
    await view.start({ outcome, provider: "github" });
    expect(view.title()).toBe(title);
    expect(view.text()).toContain(text);
  });

  test("ログアウトは、この端末だけか、すべてかを選べる。失敗したら、済んだことにしない", async () => {
    const { line, storage, view } = await signedIn();
    await account(view);
    await view.click("logout");
    line.reply = only("POST", down);
    line.take();
    await view.click("logout-here");
    expect(view.error()).toContain("まだログアウトしていません");
    expect(view.page.sync.ready).toBe(true);
    line.reply = null;
    await view.click("logout-all");
    expect(line.take()).toEqual(["POST /logout", "DELETE /sessions"]);
    expect(view.title()).toBe("ログアウトしました");
    expect(view.text()).toContain("サイトからもログアウトしてください");
    expect(JSON.parse(storage.items.get(NOTE) ?? "")).toMatchObject({ signedIn: false });
    expect(view.page.money).toBe(1000);
  });

  test("街を消せなかったら、消えたように見せない", async () => {
    const { world, line, view } = await signedIn();
    await account(view);
    await view.click("delete-cloud");
    line.reply = only("DELETE", refuse(503, "daily-limit"));
    await view.click("delete");
    expect(view.title()).toBe("クラウドの街を消しますか？");
    expect(view.error()).toContain("まだ消していません");
    expect(view.error()).toContain("contact@poteto.eat");
    line.reply = null;
    await view.click("delete");
    expect(view.text()).toContain("クラウドの街と履歴を消しました。");
    expect(await world.saves("a")).toEqual([]);
    expect(view.page.money).toBe(1000);
  });
});

describe("街を選ぶ画面", () => {
  async function conflict() {
    const opened = await signedIn();
    await opened.world.elsewhere("a", town(9000, true));
    opened.view.page.play(2000);
    await opened.view.page.sync.syncNow();
    opened.view.ui.offer();
    return opened;
  }

  test("人口、資金、年月、地図、保存日時を並べ、後にしたら、同じことを自動では開かない", async () => {
    const { view, storage } = await conflict();
    expect(view.title()).toBe("端末とクラウドの街が食い違っています");
    for (const text of ["人口", "¥2,000", "¥9,000", "年月", "小 64 × 64", "保存日時"])
      expect(view.text()).toContain(text);
    const before = new Map(storage.items);
    await view.click("later");
    await view.page.sync.refresh();
    view.ui.offer();
    expect(view.title()).toBeNull();
    expect(storage.items).toEqual(before);
    // 都市メニューから、いつでも開ける。
    view.show("都市メニュー", view.ui.menuSection());
    view.ui.bindMenu();
    await view.click("cloud-choose");
    expect(view.title()).toBe("端末とクラウドの街が食い違っています");
    await view.click("use-cloud");
    expect([view.title(), view.page.money]).toEqual([null, 9000]);
  });

  test("今の街を残せなければ替えず、残さずに替えるボタンも出さない", async () => {
    const { view, storage } = await conflict();
    storage.allow = (key) => key !== PREVIOUS;
    await view.click("use-cloud");
    expect(view.error()).toContain("この端末の街を残せないため、替えませんでした");
    expect(view.text()).not.toContain("残さずに替える");
    expect(view.page.money).toBe(2000);
  });

  test("消えた「前の街」があれば、ファイルに残せる", async () => {
    const { view, storage } = await conflict();
    storage.items.set(PREVIOUS, "以前に残した街");
    let writes = 0;
    storage.allow = () => ++writes === 1;
    await view.click("use-cloud");
    expect(view.get("account-error")?.innerHTML).toContain("以前の街をファイルに保存");
    expect(view.page.money).toBe(2000);
  });

  test("ほかの端末で消されていたら、送るかを聞き、送らなければ端末に残す", async () => {
    const { world, view } = await signedIn();
    await world.deleteElsewhere("a");
    await view.page.sync.syncNow();
    view.ui.offer();
    expect(view.title()).toBe("クラウドの街が消されています");
    await view.click("later");
    expect([view.title(), view.page.sync.status.kind]).toEqual([null, "empty"]);
    await account(view);
    await view.click("cloud-send");
    expect(await world.saves("a")).toHaveLength(1);
  });

  test("履歴の街は、見比べてから戻す", async () => {
    const { world, view } = await signedIn();
    world.wait(2 * 3_600_000);
    view.page.play(2000);
    await view.page.sync.syncNow();
    await account(view);
    await view.click("history");
    expect(view.text()).toContain("今のクラウドの街");
    await view.click("history-1");
    expect(view.title()).toBe("この街に戻しますか？");
    expect(view.page.money).toBe(2000);
    await view.click("restore");
    expect([view.title(), view.page.money]).toEqual([null, 1000]);
    expect(City.previous()?.engine.state.money).toBe(2000);
  });
});

describe("街を入れ替える確認画面", () => {
  /** 新しい都市などの確認画面の代わり。 */
  function confirm(view: Screen) {
    view.show("新しい都市を開始しますか？", '<div id="cloud-plan"></div><button id="ok">');
    return view.ui.plan("cloud-plan", "ok");
  }
  const box = (view: Screen) => view.get("cloud-plan")?.innerHTML;

  test("ひも付いていない街では、何も出さず、待たせない", async () => {
    const world = new World();
    const line = world.device();
    const view = screen(world, line);
    const link = confirm(view);
    expect([box(view), view.get("ok")?.disabled, link()]).toEqual(["", false, null]);
    await view.settle();
    expect(line.calls).toEqual([]);
  });

  test("残した街がなければ、選ばせずに、残すことだけを伝える", async () => {
    const { view } = await signedIn();
    const link = confirm(view);
    expect(view.get("ok")?.disabled).toBe(true);
    await view.settle();
    expect(view.get("ok")?.disabled).toBe(false);
    expect(box(view)).toContain("今のクラウドの街は、印を付けて残します");
    expect(box(view)).not.toContain("radio");
    expect(link()).toMatchObject({ keep: true, replaced: false });
  });

  test.each([
    ["今の街の方が多い", false, true, "keep-latest"],
    ["前に残した街の方が多い", true, false, "keep-kept"],
  ])("残した街があれば2つを並べ、人口の多い方を選んでおく（%s）", async (_, a, b, id) => {
    const world = new World();
    stubStorage();
    const line = world.device();
    await line.login("a");
    town(1000, a).save();
    const view = screen(world, line);
    await view.start({ outcome: "logged-in", provider: "google" });
    const next = town(2000, b);
    next.link = { ...(view.page.city.link ?? raise()), keep: true };
    view.page.city = next;
    await view.page.sync.syncNow();
    const link = confirm(view);
    await view.settle();
    for (const text of ["人口", "年月", "保存日時", "前に残した街は消えます", "間引きで消えること"])
      expect(box(view)).toContain(text);
    expect(view.get(id)?.checked).toBe(true);
    expect(link()).toMatchObject({ keep: id === "keep-latest", replaced: false });
  });

  test("先に同期できなければ、残るのが最後に同期した時点の街だと知らせる", async () => {
    const { line, view } = await signedIn();
    view.page.play(2000);
    line.reply = only("PUT", refuse(507, "storage-full"));
    const link = confirm(view);
    await view.settle();
    expect(box(view)).toContain("最後に同期した時点（");
    expect(view.get("ok")?.disabled).toBe(false);
    expect(link()).toMatchObject({ keep: true });
  });

  test("返事がなければ10秒で進み、後で選んでもらうことを伝える", async () => {
    const { line, view } = await signedIn();
    vi.useFakeTimers();
    line.reply = hang;
    const link = confirm(view);
    await vi.advanceTimersByTimeAsync(PLAN_TIMEOUT - 1);
    expect(view.get("ok")?.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(view.get("ok")?.disabled).toBe(false);
    expect(box(view)).toContain("この端末の街だけを替えます");
    expect(link()).toMatchObject({ keep: false, replaced: true });
  });
});

function raise(): never {
  throw new Error("ひも付けがありません");
}

describe("見せた後で変わったとき", () => {
  test("見比べた街と違えば、替えずに、新しい街で見比べ直す", async () => {
    const { world, view } = await signedIn();
    await world.elsewhere("a", town(9000));
    await view.page.sync.refresh();
    view.ui.offer();
    expect(view.title()).toContain("クラウドの街が先に");
    await world.elsewhere("a", town(9500));
    await view.page.sync.refresh();
    await view.click("use-device");
    expect(view.text()).toContain("見比べている間に");
    expect(view.text()).toContain("¥9,500");
    expect((await world.saves("a"))[0].money).toBe(9500);
  });

  test("消す画面を開いた後で街が進んだら、消さない", async () => {
    const { world, view } = await signedIn();
    await account(view);
    await view.click("delete-cloud");
    await world.elsewhere("a", town(9000));
    await view.page.sync.refresh();
    await view.click("delete");
    expect(view.text()).toContain("まだ消していません");
    expect((await world.saves("a"))[0].money).toBe(9000);
  });

  test("アカウントの画面を開いた直後の確認で別の人に替わっていたら、知らせて描き直す", async () => {
    const { line, view } = await signedIn();
    await line.login("b");
    await account(view);
    expect(view.text()).toContain("別のアカウントに替わりました");
  });

  test("アカウントの画面を開いている間に別の人に替わったら、その人の街を操作させない", async () => {
    const { world, line, view } = await signedIn(2);
    await world.elsewhere("b", town(7000));
    for (const id of [
      "delete-cloud",
      "leave",
      "logout",
      "history",
      "unlink-google",
      "go-discord",
    ]) {
      await line.login("a");
      await view.page.sync.refresh();
      await account(view);
      await line.login("b");
      await view.page.sync.refresh();
      line.take();
      await view.click(id);
      expect(view.title()).toBe("アカウント");
      expect(view.text()).toContain("別のアカウントに替わりました");
      expect(line.take()).toEqual(["GET /me"]);
      expect(view.gone).toEqual([]);
    }
    expect((await world.saves("b"))[0].money).toBe(7000);
  });
});

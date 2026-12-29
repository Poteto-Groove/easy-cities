import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { TileType as T } from "./constants";
import { createInventory, writeInventory } from "./inventory";
import { createInventoryUi } from "./inventory-ui";
import type { World } from "./world";

const KEY = "easy-cities-3d-v2";
const UNKNOWN = { version: 99, secret: "新しい版の在庫" };
type Part = { innerHTML: string; textContent: string; hidden: boolean; onclick?: () => void };

/** 在庫を読めない街か、locked を false にすると在庫の動く街の画面。ブラウザの代わりに、書き込んだHTMLにある id だけを部品として返す。 */
function open(gameOver = false, locked = true) {
  const items = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
  });
  new City(true, "small").save();
  if (locked)
    items.set(KEY, JSON.stringify({ ...JSON.parse(items.get(KEY) ?? ""), inventory: UNKNOWN }));
  const city = City.load();
  if (!city) throw new Error("都市を読めません");
  city.engine.state.gameOver = gameOver;

  const parts = new Map<string, Part>();
  let focused = "";
  let modal = { title: "", body: "", open: false };
  const fixed = ["stock", "stock-title", "stock-body", "stock-close"];
  const html = () => (parts.get("stock-body")?.innerHTML ?? "") + (modal.open ? modal.body : "");
  const get = (id: string) => {
    if (!fixed.includes(id) && !html().includes(`id="${id}"`)) return null;
    const part = parts.get(id) ?? { innerHTML: "", textContent: "", hidden: true };
    parts.set(id, part);
    return Object.assign(part, { focus: () => (focused = id) });
  };
  vi.stubGlobal("document", { getElementById: get });
  const toasts: string[] = [];
  const ui = createInventoryUi({
    // 真上から見下ろすため、どの高さでも同じマスを指す。
    world: { point: (x: number, z: number) => ({ x, z }) } as unknown as World,
    city: () => city,
    toast: (text) => toasts.push(text),
    modal: (title, body) => (modal = { title, body, open: true }),
    closeModal: () => (modal.open = false),
  });
  const stats = () => {
    modal = { title: "都市統計・財政", body: ui.summary(), open: true };
    ui.bindSummary(stats);
  };
  const [shop] = [...createInventory(city.engine.state.map).businesses.values()].filter(
    ({ kind }) => kind === "shop",
  );
  return {
    city,
    ui,
    stats,
    toasts,
    has: (id: string) => get(id) !== null,
    panel: () => (get("stock")?.hidden ? null : (get("stock-body")?.innerHTML ?? "")),
    modal: () => (modal.open ? modal : null),
    focused: () => focused,
    clickShop: () => ui.click(shop.x, shop.z),
    press: (id: string) => {
      const action = get(id)?.onclick;
      if (!action) throw new Error(`押せません ${id}`);
      action();
    },
    saved: () => {
      expect(city.save()).toBe(true);
      return items.get(KEY);
    },
  };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("在庫の作り直しの画面", () => {
  test("確認欄から作り直すと、地図に戻り、確認欄に新しい在庫が出る", () => {
    const { city, clickShop, press, modal, panel, toasts } = open();
    clickShop();
    press("stock-rebuild");
    expect(modal()?.title).toBe("在庫を作り直しますか？");
    expect(city.inventoryLocked).toBe(true);
    press("ok");
    expect(city.inventoryLocked).toBe(false);
    expect(modal()).toBeNull();
    expect(panel()).toContain("次の月次更新後に表示");
    expect(toasts).toHaveLength(1);
  });

  test("都市統計から作り直すと、更新した統計に戻る", () => {
    const { city, stats, press, modal, has, focused } = open();
    stats();
    press("stock-rebuild-city");
    press("ok");
    expect(city.inventoryLocked).toBe(false);
    expect(modal()?.title).toBe("都市統計・財政");
    expect(modal()?.body).toContain("満庫の工場");
    expect(has("stock-rebuild-city")).toBe(false);
    expect(focused()).toBe("stock-summary");
  });

  test("戻るを押すと、何も変えずに元の画面へ戻る", () => {
    const { clickShop, stats, press, modal, saved } = open();
    clickShop();
    press("stock-rebuild");
    press("back");
    expect(modal()).toBeNull();
    stats();
    press("stock-rebuild-city");
    press("back");
    expect(modal()?.title).toBe("都市統計・財政");
    expect(saved()).toContain(UNKNOWN.secret);
  });

  test("破産後は、確認欄にも都市統計にも作り直すボタンを出さず、元のデータを守る", () => {
    const { city, clickShop, stats, has, panel, modal, saved } = open(true);
    clickShop();
    stats();
    for (const shown of [panel(), modal()?.body])
      expect(shown).toContain("破産した街では作り直せません");
    expect([has("stock-rebuild"), has("stock-rebuild-city")]).toEqual([false, false]);
    expect(city.rebuildInventory()).toBe(false);
    expect(city.inventoryLocked).toBe(true);
    expect(saved()).toContain(UNKNOWN.secret);
  });

  test("開いている間に破産すると、ボタンが消え、開いていた確認も作り直さない", () => {
    const { city, ui, clickShop, press, has, modal, saved, toasts } = open();
    clickShop();
    press("stock-rebuild");
    city.engine.state.gameOver = true;
    press("ok");
    expect(modal()).toBeNull();
    expect(toasts).toHaveLength(0);
    ui.refresh();
    expect(has("stock-rebuild")).toBe(false);
    expect(saved()).toContain(UNKNOWN.secret);
  });
});

describe("配送の表示", () => {
  /** 横に延びる幹線に、工場と商店が1つずつある街。商店の棚には60個の空きがある。 */
  function town() {
    const page = open(false, false);
    const { engine } = page.city;
    const { map, settings } = engine.state;
    settings.disastersEnabled = false;
    page.city.autoStreets = false;
    for (const row of map) row.fill(T.EMPTY);
    map[10].fill(T.ROAD, 2, 24);
    map[9][4] = T.INDUSTRIAL_L1;
    map[11][20] = T.COMMERCIAL_L1;
    map[9].fill(T.RESIDENTIAL_L1, 5, 9);
    const inventory = createInventory(map);
    engine.inventory = inventory;
    engine.calculatePopulation();
    vi.spyOn(engine, "grow").mockImplementation(() => {});
    const [factory, shop] = inventory.businesses.values();
    [factory.stock, shop.stock] = [500, 40];
    const ledger = () => JSON.stringify(writeInventory(inventory));
    return { ...page, map, ledger, click: ([x, z]: number[]) => page.ui.click(x, z) };
  }
  const FACTORY = [4, 9];
  const SHOP = [20, 11];
  /** タグを除いた文。 */
  const plain = (html: string | null | undefined) => (html ?? "").replace(/<[^>]*>/g, "");

  test("前月の実績がなくても、商店の次に届く数を示し、月が替わると前月の配送を示す", () => {
    const { city, ui, click, panel } = town();
    click(SHOP);
    expect(plain(panel())).toContain("次に届く見込み0個");
    expect(plain(panel())).toContain("次の月次更新後に表示");
    city.tick();
    ui.refresh();
    expect(plain(panel())).toContain("次に届く見込み60個");
    expect(plain(panel())).toMatch(/前月の結果.*届いた商品0個.*注文60個/s);
    click(FACTORY);
    // 60個×16マス÷400＝2.4台
    expect(plain(panel())).toMatch(/前月の結果.*出荷60個.*配送先の商店1店.*トラック3台/s);
  });

  test("困りごとの理由は警告の色で示し、注文を満たした工場は警告にしない", () => {
    const { city, ui, map, click, panel } = town();
    city.tick();
    click(FACTORY);
    expect(panel()).toContain('<p class="stock-note">出荷しきれない理由<br>店の注文を満たした</p>');
    expect(panel()).not.toContain("stock-alert");
    map[10][14] = T.EMPTY;
    // 道を切ったら、月が替わる前でも、届く数から外して戻る数に入れる。
    click(FACTORY);
    expect(plain(panel())).toContain("道が切れたため工場に戻る見込み60個");
    click(SHOP);
    expect(plain(panel())).toContain("次に届く見込み0個");
    expect(plain(panel())).toContain("道が切れたため工場に戻る見込み60個");
    city.tick();
    ui.refresh();
    expect(panel()).toContain(
      '<p class="stock-alert">注文に足りない理由<br>工場までの道がない</p>',
    );
    click(FACTORY);
    expect(panel()).toContain('<p class="stock-alert">出荷しきれない理由<br>店までの道がない</p>');
  });

  test("川の判定を、確認欄にも渡す", () => {
    const { city, map, click, panel } = town();
    city.tick();
    map[10].fill(T.EMPTY, 19, 22);
    map[9].fill(T.ROAD, 18, 22);
    click(SHOP);
    expect(plain(panel())).toContain("次に届く見込み60個");
    city.engine.canDevelop = (_, z) => z !== 10;
    click(SHOP);
    expect(plain(panel())).toContain("次に届く見込み0個");
  });

  test("都市統計に、今の輸送中と前月の配送を示す", () => {
    const { city, stats, modal } = town();
    stats();
    expect(plain(modal()?.body)).toContain("輸送中の商品0個");
    city.tick();
    stats();
    const text = plain(modal()?.body);
    expect(text).toContain("輸送中の商品60個");
    expect(text).toMatch(/前月の結果.*出荷60個.*トラック3台.*返送0個.*返送の廃棄0個/s);
  });

  test("商店の確認欄に税収の割合を示し、何も売れない0%でも理由を添える", () => {
    const { city, ui, map, click, panel } = town();
    map[9].fill(T.RESIDENTIAL_L1, 15, 19); // 商店の近くの40人
    const note = '<dd class="stock-hint">欠品した分だけ税が減り、店が育ちにくくなります</dd>';
    click(SHOP);
    expect(plain(panel())).not.toContain("税収");
    const stock = (amount: number) => {
      for (const business of city.engine.inventory?.businesses.values() ?? [])
        if (business.kind === "shop") business.stock = amount;
      if (city.engine.inventory) city.engine.inventory.transit = [];
      city.tick();
      ui.refresh();
      return panel();
    };
    // 月に40個を買いに来る。
    const full = stock(100);
    expect(plain(full)).toContain("税収（満額に対して）100%");
    expect(full).not.toContain(note);
    expect(plain(stock(10))).toContain("税収（満額に対して）25%欠品した分だけ");
    const none = stock(0);
    expect(plain(none)).toContain("税収（満額に対して）0%欠品した分だけ");
    expect(none).toContain(note);
    click(FACTORY);
    expect(plain(panel())).not.toContain("税収");
  });

  test("客の来ない商店には、育たないことと対策を示す", () => {
    // 住宅は、道路沿い8マスより遠い。
    const { city, click, panel } = town();
    city.tick();
    click(SHOP);
    expect(plain(panel())).toContain(
      "税収（満額に対して）100%客が来ないため、店は育ちません。近くに住宅を増やしましょう",
    );
  });

  test("都市統計に、欠品の影響の説明と、前月に減った税収を示す", () => {
    const { city, map, stats, modal } = town();
    map[9].fill(T.RESIDENTIAL_L1, 15, 19);
    stats();
    const before = plain(modal()?.body);
    expect(before).toContain(
      "欠品した商店は、その分だけ税が減り、育ちにくくなります。トラックは道路を混ませます",
    );
    expect(before).not.toContain("影響しません");
    expect(before).toContain("次の月次更新後に表示");
    expect(before).not.toContain("欠品で減った税収");
    for (const business of city.engine.inventory?.businesses.values() ?? []) business.stock = 0;
    city.tick();
    stats();
    expect(city.lostSalesTax).toBeGreaterThan(0);
    expect(plain(modal()?.body)).toContain(`欠品で減った税収${city.lostSalesTax}円`);
  });

  test("在庫データを読めない街の都市統計には、減った税収を出さない", () => {
    const { city, stats, modal } = open();
    city.tick();
    stats();
    expect(plain(modal()?.body)).toContain("在庫データを読めない");
    expect(plain(modal()?.body)).not.toContain("欠品で減った税収");
  });

  test("開く、描き直す、閉じるだけでは、在庫も輸送中の商品も変わらない", () => {
    const { city, ui, map, stats, click, ledger } = town();
    city.tick();
    for (const cut of [false, true]) {
      if (cut) map[10][14] = T.EMPTY;
      const before = ledger();
      expect(city.engine.inventory?.transit).toHaveLength(1);
      for (const place of [FACTORY, SHOP]) {
        click(place);
        ui.refresh();
        ui.close();
      }
      stats();
      expect(ledger()).toBe(before);
    }
  });
});

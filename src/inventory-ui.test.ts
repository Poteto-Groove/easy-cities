import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { City } from "./city";
import { createInventory } from "./inventory";
import { createInventoryUi } from "./inventory-ui";
import type { World } from "./world";

const KEY = "easy-cities-3d-v2";
const UNKNOWN = { version: 99, secret: "新しい版の在庫" };
type Part = { innerHTML: string; textContent: string; hidden: boolean; onclick?: () => void };

/** 在庫を読めない街の画面。ブラウザの代わりに、書き込んだHTMLにある id だけを部品として返す。 */
function open(gameOver = false) {
  const items = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
  });
  new City(true, "small").save();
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

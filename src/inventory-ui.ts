import type { City } from "./city";
import {
  NO_REPORT,
  SALES_EFFECT,
  targetAt,
  viewBusiness,
  viewCity,
  viewCityDelivery,
  viewDelivery,
  type DeliveryReason,
  type ShopTax,
  type StockRow,
  type StockSource,
  type StockTarget,
} from "./inventory-view";
import { PICK_HEIGHT, pickCell } from "./pick";
import type { World } from "./world";

type Host = {
  world: World;
  city: () => City;
  toast: (text: string) => void;
  modal: (title: string, body: string) => void;
  closeModal: () => void;
};
const el = (id: string) => document.getElementById(id) as HTMLElement;
const fmt = (n: number) => n.toLocaleString("ja-JP");
const list = (rows: readonly (readonly [string, string, string?])[]) =>
  `<dl class="stock-list">${rows
    .map(
      ([label, value, hint]) =>
        `<div><dt>${label}</dt><dd>${value}</dd>${hint ? `<dd class="stock-hint">${hint}</dd>` : ""}</div>`,
    )
    .join("")}</dl>`;
/** 理由と対策は、当てはまる個数があるときだけ添える。 */
const counts = (rows: readonly StockRow[]) =>
  rows.map(
    ({ label, amount, unit = "個", hint }) =>
      [label, `${fmt(amount)}${unit}`, amount ? hint : undefined] as const,
  );
/** 商店の税収の割合。0%でも説明を添えるため、個数の行と分ける。 */
const tax = (shop: ShopTax | null) =>
  shop ? [["税収（満額に対して）", `${shop.percent}%`, shop.note] as const] : [];
/** 配送の理由。困りごとでなければ、警告の色にしない。 */
const reasonNote = (reason: DeliveryReason | null | undefined) =>
  reason
    ? `<p class="${reason.alert ? "stock-alert" : "stock-note"}">${reason.title}<br>${reason.text}</p>`
    : "";

/** 工場と商店の確認欄、都市統計の在庫の欄、読めない在庫データの作り直し。 */
export function createInventoryUi({ world, city, toast, modal, closeModal }: Host) {
  const panel = el("stock");
  const body = el("stock-body");
  let target: StockTarget | null = null;
  let shown = "";

  const source = (): StockSource => {
    const { engine, stockReport, lostSalesTax } = city();
    const { state, canDevelop, inventory } = engine;
    return {
      map: state.map,
      allowed: canDevelop,
      inventory,
      report: stockReport,
      lostTax: lostSalesTax,
    };
  };
  /** 在庫データを読めない間の案内。破産後は見るだけにし、作り直すボタンを出さない。 */
  const locked = (button: string) =>
    city().canRebuildInventory
      ? `<p class="stock-alert">在庫データを読めないため、在庫の計算を止めています。街はそのまま遊べます。</p>
        <button id="${button}">在庫を作り直す</button>`
      : `<p class="stock-alert">在庫データを読めないため、在庫の計算を止めています。破産した街では作り直せません。元のデータは残しています。</p>`;
  function onRebuild(button: string, back: () => void, done: () => void) {
    const found = document.getElementById(button);
    if (found) found.onclick = () => rebuild(back, done);
  }
  function close() {
    target = null;
    panel.hidden = true;
  }
  /** 月が進んだか在庫を作り直したあとに、表示を更新する。なくなった事業所なら閉じる。 */
  function refresh() {
    if (!target) return;
    const view = viewBusiness(source(), target);
    if (!view) return close();
    const { name, stock, last } = view;
    const delivery = viewDelivery(source(), target);
    el("stock-title").textContent = name;
    const html = !stock
      ? locked("stock-rebuild")
      : `${list([
          ["在庫", `${fmt(stock.amount)} / ${fmt(stock.storage)}個`],
          ...counts(delivery?.next ?? []),
        ])}
        <h3>前月の結果${last ? `（${last.month}）` : ""}</h3>
        ${
          last
            ? list([
                ["稼働率", `${last.rate}%`, last.note],
                ...counts(last.rows),
                ...tax(last.tax),
                ...counts(delivery?.last?.rows ?? []),
              ]) + reasonNote(delivery?.last?.reason)
            : `<p>${NO_REPORT}</p>`
        }`;
    // 中のボタンのフォーカスを失わないよう、変わったときだけ書き直す。
    if (html !== shown || panel.hidden) body.innerHTML = shown = html;
    onRebuild("stock-rebuild", closeModal, () => {
      closeModal();
      toast("在庫を作り直しました。次の月次更新から動きます");
    });
    panel.hidden = false;
  }

  /** 都市統計に入れる在庫の欄。表示したら bindSummary を呼ぶ。 */
  function summary(): string {
    const view = viewCity(source());
    // 作り直しの確認から戻ったときに、この欄へ移る。
    const title = '<h3 id="stock-summary" tabindex="-1">日用品の在庫</h3>';
    if (!view) return `${title}${locked("stock-rebuild-city")}`;
    const { factories, fullFactories, shops, emptyShops, last } = view;
    const delivery = viewCityDelivery(source());
    return `${title}<p>${SALES_EFFECT}</p>
      ${list([
        ["満庫の工場", `${fmt(fullFactories)} / ${fmt(factories)}か所`],
        ["在庫が空の商店", `${fmt(emptyShops)} / ${fmt(shops)}か所`],
        ["輸送中の商品", `${fmt(delivery?.inTransit ?? 0)}個`],
      ])}
      <p>前月の結果${last ? `（${last.month}）` : ""}</p>
      ${last ? list(counts([...last.rows, ...(delivery?.last ?? [])])) : `<p>${NO_REPORT}</p>`}`;
  }
  function bindSummary(stats: () => void) {
    const back = () => {
      stats();
      el("stock-summary").focus();
    };
    onRebuild("stock-rebuild-city", back, back);
  }

  /** 失うデータを示し、確かめてから作り直す。それまでは何も変えない。終わったら元の画面に戻す。 */
  function rebuild(back: () => void, done: () => void) {
    modal(
      "在庫を作り直しますか？",
      `<p>今の街にある商店は開業時と同じ在庫、工場は空の倉庫から始めます。次の月次更新から在庫が動きます。建物、人口、資金は変わりません。</p>
      <p>読めなかった在庫データは、次の保存で消えます。自動保存と、ページを閉じるときの保存でも消えます。元には戻せません。</p>
      <button id="ok">作り直す</button> <button id="back">戻る</button>`,
    );
    el("back").onclick = back;
    el("back").focus();
    el("ok").onclick = () => {
      if (!city().rebuildInventory()) return back();
      // 番号が付いたので、開いていた確認欄は同じ場所を選び直す。
      if (target) target = targetAt(source(), target.x, target.z);
      if (target) refresh();
      else close();
      done();
    };
  }

  el("stock-close").onclick = close;
  return {
    close,
    refresh,
    summary,
    bindSummary,
    /** 工場か商店なら開き、ほかの場所なら閉じる。 */
    click(x: number, y: number) {
      const { map } = city().engine.state;
      const at = pickCell(map, world.point(x, y, PICK_HEIGHT), world.point(x, y));
      target = targetAt(source(), at.x, at.z);
      if (target) refresh();
      else close();
    },
  };
}

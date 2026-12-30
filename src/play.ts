import "./play.css";
import { City, LEVELS } from "./city";
import { commuteRate, CommuteState, trafficKey } from "./commute";
import { World, river } from "./world";
import {
  BUILDING_SIZES,
  BUILD_COSTS,
  COMMUTE_MODEL,
  isRoad,
  RAIL_MODEL,
  type MapSize,
} from "./constants";
import { icon, art, type IconName } from "./icons";
import { createBulletin } from "./updates";
import { showCredits, showUpdates } from "./about";
import { compareCities, download, FILE_FAULTS, fileName, MAX_FILE_BYTES } from "./save-file";
import {
  cutStation,
  draftOf,
  railSites,
  railUpkeep,
  samePoint,
  stationAt,
  trackLength,
  underRail,
} from "./rail";
import { deniedRiders } from "./rail-usage";
import { createRailUi } from "./rail-ui";
import { createInventoryUi } from "./inventory-ui";
import { monthText } from "./inventory-view";
import { type Pinch, trackFingers } from "./pinch";
import { nearPress } from "./press";
import { guardTab, type Away } from "./tab-guard";
import { ABOUT, PRIVACY, TERMS } from "./account-text";
import { createAccountUi } from "./account-ui";
import { createApi, takeLanding } from "./cloud-api";
import { canPack } from "./cloud-save";
import { CloudSync } from "./cloud-sync";

const el = (id: string) => document.getElementById(id) as HTMLElement;
/** ログインから戻ったときの結果。読んだらすぐ URL から消し、遊べるようになってから画面に出す。 */
let landing = takeLanding(location, history);
const canvas = el("gameCanvas") as HTMLCanvasElement;
const world = new World(canvas);
let city = City.load() ?? new City();
const state = () => city.engine.state;
world.reset(city.engine);
const fmt = (n: number) => Math.round(n).toLocaleString("ja-JP");
const signed = (n: number) => (n >= 0 ? "+" : "−") + fmt(Math.abs(n));
const names = ["道路", "住宅", "商業", "工業", "公共施設", "公園", "名所", "撤去", "業務"];
const types = [-1, 1, 11, 21, -2, -3, -50, 0, 31];
// 業務は商業の隣に置き、既存のショートカット 1〜8 を維持する。
const toolOrder = [0, 1, 2, 8, 3, 4, 5, 6, 7];
const facilities: Record<number, [string, string]> = {
  [-1]: ["道路", "road"],
  1: ["住宅区", "residential"],
  11: ["商業区", "commercial"],
  31: ["業務区", "office"],
  21: ["工業区", "industrial"],
  0: ["撤去", "demolish"],
  [-2]: ["駅", "station"],
  [-3]: ["公園", "park"],
  [-4]: ["警察署", "police"],
  [-5]: ["消防署", "fire_station"],
  [-6]: ["病院", "hospital"],
  [-7]: ["学校", "school"],
  [-8]: ["発電所", "power_plant"],
  [-9]: ["浄水場", "water_treatment"],
  [-50]: ["競技場", "landmark_stadium"],
  [-51]: ["空港", "landmark_airport"],
};
const cost = (t: number) => BUILD_COSTS[facilities[t][1]] ?? 0;
const btn = (glyph: IconName, label: string, id: string = glyph) =>
  `<button id="${id}" title="${label}" aria-label="${label}">${icon(glyph)}</button>`;
el("ui-container").innerHTML = `
<header>
<button id="town" class="panel" title="都市レベル・実績">${art(2)}<span>みなと市<small id="level"></small></span></button>
<button id="stats" class="panel" title="統計・財政">
${icon("coin")}<span>資金<strong id="money"></strong></span><b id="net"></b>
${icon("people")}<span>人口<strong id="pop"></strong></span>
${icon("smile")}<span>快適度<strong id="comfort"></strong></span></button>
<div class="panel" id="actions">${btn("layers", "マップ表示")}${btn("graph", "統計・財政")}${btn("help", "遊び方")}${btn("menu", "都市メニュー")}</div>
</header>
<div id="mapkey" class="panel" hidden></div>
<aside class="panel">${btn("home", "中心へ戻る")}${btn("rotate", "視点を回転")}${btn("plus", "拡大")}${btn("minus", "縮小")}</aside>
<div id="notice" role="status" hidden></div>
<div id="quote" hidden></div>
<footer>
<div id="time" class="panel"><button id="day" title="昼夜の切替"></button><strong id="date"></strong>
<div id="speeds">${[0, 1, 2, 4].map((v, i) => `<button data-speed="${v}" title="${v ? v + "倍速" : "一時停止"}">${i ? "▶".repeat(i) : "Ⅱ"}</button>`).join("")}</div></div>
<nav class="panel">${toolOrder.map((i) => `<button data-tool="${i}" title="${i + 1}　${names[i]}">${art(i)}${names[i]}</button>`).join("")}</nav>
<div id="demand" class="panel"><strong>都市の需要</strong><div>${["住宅", "商業", "業務", "工業"].map((a, i) => `<label>${a}<i><em id="bar${i}"></em></i></label>`).join("")}</div></div>
</footer>
<section id="palette" class="panel" hidden></section>
<section id="rail" class="panel" aria-label="鉄道路線" hidden></section>
<section id="stock" class="panel" aria-labelledby="stock-title" hidden><h2 id="stock-title"></h2>${btn("close", "閉じる", "stock-close")}<div id="stock-body"></div></section>
<dialog id="modal" aria-labelledby="dialog-title"><div id="content"></div>${btn("close", "閉じる")}</dialog>
<dialog id="away" aria-labelledby="away-title" aria-describedby="away-text"><h2 id="away-title">別のタブで遊んでいます</h2>
<p id="away-text" role="status"></p>
<p><button id="away-take">このタブで遊ぶ</button></p></dialog>`;
const dialog = el("modal") as HTMLDialogElement;
const awayDialog = el("away") as HTMLDialogElement;
let speed = 1,
  day = 0.44,
  lightMode = 0,
  elapsed = 0,
  active = -1,
  type: number | null = null;
let timer = 0;
function toast(text: string) {
  el("notice").textContent = text;
  el("notice").hidden = false;
  clearTimeout(timer);
  timer = window.setTimeout(() => (el("notice").hidden = true), 2800);
}
/** 読み込んだ鉄道データを直した場合と、鉄道か在庫のデータを使えない場合に知らせる。 */
function loadNotice() {
  const { tracks, lines, services } = city.railIssues;
  const notes: string[] = [];
  if (city.railLocked)
    notes.push("鉄道データは新しい版のため編集できません。元のデータは残しています");
  else if (services) notes.push(`運行規模を読み取れない${services}路線を、標準に戻しました`);
  else if (tracks || lines)
    notes.push(`鉄道の保存データを直しました。切断した区間 ${tracks}、除外した路線 ${lines}`);
  if (city.inventoryLocked)
    notes.push(
      `在庫データを読めず、在庫の計算を止めています。${
        city.canRebuildInventory ? "「統計・財政」で作り直せます" : "元のデータは残しています"
      }`,
    );
  if (notes.length) toast(notes.join("\n"));
}
const railUi = createRailUi({
  world,
  city: () => city,
  toast,
  modal,
  closeModal: () => dialog.close(),
  buildStation: () => {
    if (city.unlocked(-2)) select(4, -2);
    else toast(`駅は人口${fmt(city.unlockAt(-2))}人で建てられます`);
  },
  changed: () => {
    world.rebuild(city.engine);
    hud();
  },
});
const stockUi = createInventoryUi({
  world,
  city: () => city,
  toast,
  modal,
  closeModal: () => dialog.close(),
});
function hud() {
  const s = state();
  el("level").textContent =
    "Lv. " + city.level + "　" + ["集落", "町", "都市", "大都市"][city.level - 1];
  el("money").textContent = "¥" + fmt(s.money);
  el("net").textContent = signed(s.lastReport.net);
  el("net").classList.toggle("loss", s.lastReport.net < 0);
  el("pop").textContent = fmt(s.population);
  el("comfort").textContent = fmt(s.comfort) + "%";
  el("date").textContent = monthText(s.month);
  el("day").innerHTML = icon(day < 0.25 || day > 0.75 ? "moon" : "sun");
  document
    .querySelectorAll<HTMLElement>("[data-speed]")
    .forEach((b) => b.classList.toggle("on", Number(b.dataset.speed) === (s.paused ? 0 : speed)));
  [s.residentialDemand, s.commercialDemand, city.engine.officeDemand, s.industrialDemand].forEach(
    (v, i) => (el("bar" + i).style.width = v + "%"),
  );
  mapKey();
}
function mapKey() {
  const { layer, commute } = world;
  el("mapkey").hidden = layer === "通常";
  let text = layer + "　🟢 良好　🔴 要改善";
  if (commute && layer === "通勤") {
    const { counts, lineRiders, railRiders, transferRiders } = commute;
    const rail = lineRiders.size
      ? `\n鉄道で通う人 ${fmt(railRiders)}人（乗換 ${fmt(transferRiders)}人）　満員で乗れず ${fmt(deniedRiders(commute))}人`
      : "";
    const crowded = lineRiders.size ? `\n鉄道が満員 ${counts[CommuteState.CROWDED]} マス` : "";
    text = `通勤　🟢 通いやすい　🟡 遠い　🔴 通えない${rail}\n赤の内訳　職場が満員 ${counts[CommuteState.FULL]}　近くに職場なし ${counts[CommuteState.NO_JOBS]}　渋滞 ${counts[CommuteState.JAMMED]}　道路なし ${counts[CommuteState.NO_ROAD]} マス${crowded}`;
  } else if (commute && layer === "交通") text = trafficKey(commute);
  el("mapkey").textContent = text;
}
function modal(title: string, body: string) {
  el("content").innerHTML = `<h2 id="dialog-title">${title}</h2>${body}`;
  if (!dialog.open) dialog.showModal();
  // 開くときのフォーカスで動くので、開いた後に戻す。
  dialog.scrollTop = 0;
}
function stats() {
  const { workers, jobs, commercial, industrial, office } = city.engine.employment;
  const s = state(),
    r = s.lastReport,
    h = city.history;
  const commute = city.commute();
  const rate = commuteRate(commute);
  const { jams, riders, seats, railRiders, transferRiders } = commute;
  const wear = Math.round((jams.trunk * COMMUTE_MODEL.jamUpkeep * city.budget) / 100);
  const max = Math.max(1, ...h.map((p) => p.population));
  const pts = h
    .map((p, i) => `${(i * 320) / Math.max(1, h.length - 1)},${70 - (66 * p.population) / max}`)
    .join(" ");
  modal(
    "都市統計・財政",
    `<strong>人口推移　${fmt(s.population)}人</strong>　直近${h.length}か月
 <svg class="chart" viewBox="0 0 320 72"><polygon fill="#d3f5ed" points="0,72 ${pts} ${h.length > 1 ? 320 : 0},72"/><polyline fill="none" stroke="#009e87" stroke-width="2" points="${pts}"/></svg>
 <strong>働き手 ${fmt(workers)}人　求人 ${fmt(jobs)}人分</strong>
 <small>商業 ${fmt(commercial)}人分 ／ 業務 ${fmt(office)}人分 ／ 工業 ${fmt(industrial)}人分</small>
 <p>通勤圏内の働き手　${rate === null ? "—" : rate + "%"}<br>通勤のバス　${fmt(riders)} / 定員 ${fmt(seats)}人<br>混雑した道路　${fmt(jams.trunk + jams.local)} マス（維持費 +¥${fmt(wear)}／月）<br>通勤の鉄道　${fmt(railRiders)}人（乗換 ${fmt(transferRiders)}人・満員で乗れず ${fmt(deniedRiders(commute))}人）　${fmt(city.engine.rail.lines.length)} 路線（維持費 ¥${fmt((railUpkeep(city.engine.rail) * city.budget) / 100)}／月）</p>
 <p>税収 ¥${fmt(r.revenue)}　維持費 ¥${fmt(r.maintenance)}　被害 ¥${fmt(r.disaster)}<br>月間収支　${signed(r.net)} 円</p>
 <label>税率 <output id="taxVal">${city.tax}%</output><input type="range" id="tax" min="5" max="20" value="${city.tax}"></label>
 <label>公共予算 <output id="budgetVal">${city.budget}%</output><input type="range" id="budget" min="50" max="150" step="5" value="${city.budget}"></label>
 <small>増税すると税収が増え、発展が遅くなります。予算を増やすと発展が速まり、維持費が上がります。翌月から適用されます。</small>
 <p>翌月の快適度への影響　<output id="penalty">${-city.comfortPenalty}</output> ポイント</p>
 <small>税率10%を超える1ポイントごとに快適度が1低下。公共予算100%を下回る5ポイントごとにさらに1低下します。</small>
 <p>電力 ${Math.floor(s.powerSupplyRate)}%　給水 ${Math.floor(s.waterSupplyRate)}%　公害 ${fmt(s.pollutionLevel)}%<br>治安 ${fmt(s.securityLevel)}　教育 ${fmt(s.educationLevel)}　医療 ${fmt(s.medicalLevel)}　バス ${world.traffic.busLines} 路線</p>
 ${stockUi.summary()}`,
  );
  stockUi.bindSummary(stats);
  for (const key of ["tax", "budget"] as const) {
    const input = el(key) as HTMLInputElement;
    input.oninput = () => {
      city[key] = input.valueAsNumber;
      el(key + "Val").textContent = input.value + "%";
      el("penalty").textContent = String(-city.comfortPenalty);
    };
  }
}
el("stats").onclick = el("graph").onclick = stats;
el("town").onclick = () => {
  modal(
    "みなと市　Lv. " + city.level,
    `<p>人口 ${fmt(state().population)}人</p>` +
      LEVELS.map(
        (n, i) =>
          `<p>${city.level > i ? "✓" : "○"}　${fmt(n)}人　${["基本施設", "駅・病院", "競技場", "空港"][i]}</p>`,
      ).join("") +
      "<h3>成長目標</h3>" +
      city.goals.map((goal) => {
        const done = city.achievements.includes(goal.name);
        return `<p><strong>${done ? "✓ 達成　" : ""}${goal.name}</strong>
          人口${fmt(goal.target)}人 ＋ ${goal.condition}
          ${done ? "" : `<small>人口 ${fmt(state().population)} / ${fmt(goal.target)}人　${goal.progress}</small>
          <progress aria-label="${goal.name}の人口目標" max="${goal.target}" value="${state().population}"></progress>`}</p>`;
      }).join("") +
      "<h3>獲得した実績</h3><p id='awards'></p>",
  );
  el("awards").textContent = city.achievements.join(" ／ ") || "人口1,200人を目指しましょう";
};
el("help").onclick = () =>
  modal(
    "街づくりガイド",
    `
<h3>1　道路を延ばす</h3>道路を選び、既存の道路からドラッグします。川を横切ると橋になります。住宅が増えると、幹線から細街路が自動で伸びます（建設無料、維持費は月3円／マス）。住宅需要が低い間と前月が赤字のときは止まります。撤去した場所には敷き直しません。道路を選ぶと自動生成を切り替えられます。
<h3>2　街区をつくる</h3>道路や建物の周囲に住宅が自然に建ちます。求人が働き手の約8割を下回ると住宅の新築と高層化は止まり、働き口を増やすと再開します。住宅の手動指定もできます。商業・業務・工業はドラッグで区域を指定すると自動で成長します。働き手が余ったら、求人の多い業務区を試しましょう。職場が遠い場所や、通える職場が満員の場所では住宅が育ちにくくなります。右上のマップ表示から「通勤」を選んで確かめ、近くに職場を作るか、幹線でつなぎましょう。通勤者が集まる道路は混み、通うのに時間がかかります。混んだ幹線は維持費も増えます。「交通」で混雑を確かめ、途中でもつながる平行な幹線を足しましょう。
<h3>3　暮らしを支える</h3>公共施設から発電所と浄水場を設置。道路沿いの駅を道路でつなぐとバスが走ります。住宅の近くと職場の近くに駅があると、駅ごとに200人までバスで通い、道路の混雑が減ります。あふれた人は車で通います。火災には消防署、病気には病院が役立ちます。駅が2つあれば、道路か公共施設の「鉄道路線」で駅を順に選び、高架の線路を引けます。住宅と職場がそれぞれ駅から道路8マス以内にあれば、道路がつながっていなくても通えます。同じ駅に停まる路線どうしなら、2回まで乗り換えられます。駅と駅の間は片方向に月800人まで乗れ、あふれた人は別の経路か職場を探します。混む路線は「運行設定」で増発すると、維持費は上がりますが月1,600人まで乗れます。鉄道で通う人は道路を混ませません。利用者は「鉄道路線」の一覧と「通勤」で確かめられ、路線を選ぶと、混んでいる駅間と向きが分かります。
<h3>4　黒字を維持する</h3>上の資金欄から税率と予算を調整します。資金がマイナスになると破産です。人口15,000人で空港が解放されます。
<hr>左ドラッグで移動・建設、右ドラッグで回転、ホイールでズーム。建設中は中ドラッグで移動。スマートフォンやタブレットでは、2本の指で拡大・縮小、移動、回転ができ、建設中も使えます。Esc で解除、Space で一時停止。1〜8 で従来のツール、9 で業務区を選択。`,
  );
/** クラウドとの同期。ログインしたことのない端末では、アカウントの画面を開くまで通信しない。 */
const api = createApi();
const cloud = new CloudSync({
  api,
  available: () => tab.exclusive && canPack(),
  holds: () => tab.holds(),
  city: () => city,
  replace(next) {
    replace(next);
    toast("街を替えました");
    loadNotice();
  },
  now: Date.now,
  visible: () => !document.hidden,
  changed: cloudChanged,
});
const account = createAccountUi({
  sync: cloud,
  api,
  city: () => city,
  modal,
  isOpen: () => dialog.open,
  closeModal: () => dialog.close(),
  menu: () => menu(),
  toast,
  go: (url) => location.assign(url),
  now: Date.now,
});
let cloudState = "";
/** 同期の様子が変わった。止まったことだけを、1回ずつ知らせる。 */
function cloudChanged() {
  account.refreshStatus();
  menuMark();
  const { status } = cloud;
  const state = status.kind === "failed" ? status.reason : status.kind;
  if (state === cloudState) return;
  cloudState = state;
  if (status.kind === "signed-out" && status.expired)
    toast("ログインの期限が切れました。都市メニューから、もう一度ログインできます");
  else if (status.kind === "failed" && ["daily-limit", "storage-full"].includes(status.reason))
    toast("クラウドに保存できません。端末には保存しています");
}

const save = () => {
  if (City.unreadable !== null) rescue();
  else
    toast(
      city.save()
        ? city.link
          ? "この端末に保存しました"
          : "都市を保存しました"
        : (blockedText() ?? "保存できません。ブラウザの空き容量を確認してください"),
    );
  account.refreshStatus();
};
/** 保存を止めている理由と、再開のしかた。止めていなければ null。 */
function blockedText(): string | null {
  if (!City.saveBlocked) return null;
  return City.unreadable === null
    ? "ブラウザの保存領域を読めず、保存を止めています。「保存から再開」で読み直せます"
    : "前の街を守るため、自動保存を止めています。「今すぐ保存」から再開できます";
}
/** 都市メニューの、保存についての説明。 */
const saveNote = () =>
  `${blockedText() ?? "このブラウザに自動保存します。新しい都市を開始すると現行版の保存データを上書きします。旧3D版の都市は別枠に残ります"}。`;
/** 読めないセーブを上書きする前に、元のデータの扱いを選んでもらう。閉じても保護は続く。 */
function rescue() {
  modal(
    "前の街を読み込めませんでした",
    `<strong>元のデータを守るため、自動保存を止めています。</strong>
 <p>保存データが壊れているか、新しい版で作られています。</p>
 <p><button id="rescue-file">元のデータをファイルに保存</button></p>
 <p>いま表示している街で遊ぶ場合は、元のデータをこのブラウザの別の場所に1つ残してから、保存を再開します。${City.hasBackup ? "以前に残したデータは、今回のものに置き換わります。" : ""}</p>
 <p><button id="rescue-start">この街で始める</button></p>
 <p id="rescue-error" role="alert"></p>
 <small>この画面を閉じても、元のデータは消えません。都市メニューの「今すぐ保存」で、もう一度開けます。</small>`,
  );
  el("rescue-file").onclick = () => {
    const raw = City.unreadableFile;
    if (raw !== null) download(raw, "easy-cities-3d-unreadable.json");
  };
  el("rescue-start").onclick = () => {
    if (City.setAside()) {
      dialog.close();
      save();
    } else
      el("rescue-error").textContent =
        "空き容量が足りず、元のデータを残せませんでした。保存は止めたままです。";
  };
}
function replace(next: City) {
  city = next;
  elapsed = 0;
  speed = 1;
  select(-1);
  world.reset(city.engine);
  hud();
  dialog.close();
  cloud.cityChanged();
}
/** 今の街を別の街に替える前に、2つを見比べてもらう。今の街は1つだけ残す。 */
function offer(next: City, title: string, label: string, note: string) {
  const rows = compareCities(city, next)
    .map(([name, now, then]) => `<tr><th>${name}</th><td>${now}</td><td>${then}</td></tr>`)
    .join("");
  modal(
    title,
    `<table class="compare"><tr><td></td><th>今の街</th><th>${label}</th></tr>${rows}</table>
    ${note}<p>今の街は、このブラウザに1つだけ残します。都市メニューの「前の街に戻す」で戻せます。${City.hasPrevious ? "以前に残した街は、今の街に置き換わります。" : ""}</p>
    <div id="cloud-plan" role="status"></div>
    <p><button id="swap">この街に替える</button> <button id="back">やめる</button></p>
    <p id="swap-error" role="alert"></p>`,
  );
  const change = () => {
    replace(next);
    toast("街を替えました");
    loadNotice();
    if (City.saveBlocked) save();
  };
  const link = account.plan("cloud-plan", "swap");
  // もう一度試しても、最初に消えた街を書き出せるように持ち続ける。
  let lost: string | undefined;
  el("back").onclick = menu;
  el("swap").onclick = () => {
    next.link = link();
    const result = City.swap(city, next);
    if (result.done) return change();
    const kept = (lost ??= result.lost);
    el("swap-error").innerHTML =
      `空き容量が足りないなどの理由で、街を替えられませんでした。先に都市メニューの「ファイルに保存」で、今の街を残してください。
      ${kept === undefined ? "" : '<br>以前に残した街が、ブラウザから消えました。今ならファイルに残せます。<br><button id="lost">以前の街をファイルに保存</button>'}
      <br><button id="force">今の街を残さずに替える</button>`;
    if (kept !== undefined)
      el("lost").onclick = () => download(kept, "easy-cities-3d-previous.json");
    el("force").onclick = () => {
      // 失敗した後に、残す街を選び直していることがある。
      next.link = link();
      change();
      if (!City.saveBlocked) save();
    };
  };
}
/** 選ばれたセーブファイルを調べ、読めたときだけ見比べる画面を出す。 */
async function openFile(file: File) {
  const text = file.size > MAX_FILE_BYTES ? "" : await file.text().catch(() => "");
  // 読んでいる間に閉じたか、別のファイルを選び直した。
  const picker = document.getElementById("file") as HTMLInputElement | null;
  if (!dialog.open || picker?.files?.[0] !== file) return;
  const opened = City.fromFile(text);
  if ("fault" in opened) {
    el("file-error").textContent = FILE_FAULTS[opened.fault];
    // 同じファイルを選び直しても、もう一度調べる。
    picker.value = "";
    return;
  }
  const { savedAt } = opened;
  offer(
    opened.city,
    "この街に替えますか？",
    "ファイルの街",
    savedAt ? `<p>ファイルに保存した日時：${savedAt.toLocaleString("ja-JP")}</p>` : "",
  );
}

const bulletin = createBulletin();
/** 都市メニューの丸印。未読のお知らせか、選んでもらうことがあるとき。 */
function menuMark() {
  el("menu").classList.toggle("has-news", bulletin.unread || cloud.prompt !== null);
  const reason = cloud.prompt
    ? "・クラウドの街を選んでください"
    : bulletin.unread
      ? "・未読のアップデートあり"
      : "";
  el("menu").setAttribute("aria-label", `都市メニュー${reason}`);
}
function menu() {
  modal(
    state().gameOver ? "破産しました" : "都市メニュー",
    `
 <p id="save-note">${saveNote()}</p>
 <button id="save">今すぐ保存</button> <button id="load">保存から再開</button>
 ${account.menuSection()}
 <h3>セーブファイル</h3>
    <p>街をファイルに残し、別の端末やブラウザで続きから遊べます。</p>
    <p><button id="export">ファイルに保存</button> <button id="import">ファイルから読み込む</button>${City.hasPrevious ? ' <button id="previous">前の街に戻す</button>' : ""}</p>
    <input id="file" type="file" accept=".json,application/json" aria-label="セーブファイル" hidden>
    <p id="file-error" role="alert"></p>
    <h3>新しい都市</h3><select id="size"><option value="small">小 64 × 64</option><option value="medium" selected>中 128 × 128</option><option value="large">大 256 × 256</option></select>
 <p><button id="starter">初期都市から</button> <button id="empty">更地から</button></p>
 <div class="info-links">
 <button id="updates">アップデート情報${bulletin.unread ? '<span class="new-tag">NEW</span>' : ""}</button>
 <button id="credits">クレジット・ライセンス</button>
 </div>
 <p class="site-links">${ABOUT} ${TERMS} ${PRIVACY}</p>
 <small>Easy Cities 3D　·　Poteto-Groove Team</small>`,
  );
  account.bindMenu();
  const size = el("size") as HTMLSelectElement;
  const back = (id: string) => {
    menu();
    (el("size") as HTMLSelectElement).value = size.value;
    el(id).focus();
  };
  el("updates").onclick = () => {
    showUpdates(modal, bulletin.unread, () => back("updates"));
    bulletin.markRead();
    menuMark();
  };
  el("credits").onclick = () => showCredits(modal, () => back("credits"));
  el("save").onclick = save;
  el("load").onclick = () => {
    const next = City.load();
    if (next) {
      replace(next);
      loadNotice();
    }
    else if (City.unreadable !== null) rescue();
    else {
      el("save-note").textContent = saveNote();
      toast(blockedText() ?? "読み込めるデータがありません");
    }
  };
  el("export").onclick = () => {
    download(city.toFile(new Date()), fileName(state().month));
    toast("ファイルのダウンロードを始めました");
  };
  const picker = el("file") as HTMLInputElement;
  el("import").onclick = () => picker.click();
  picker.onchange = () => {
    el("file-error").textContent = "";
    const file = picker.files?.[0];
    if (file) void openFile(file);
  };
  if (City.hasPrevious)
    el("previous").onclick = () => {
      // 戻した街を保存できない間に、残してある街を置き換えない。
      if (City.saveBlocked) return save();
      const previous = City.previous();
      if (previous) offer(previous, "前の街に戻しますか？", "前の街", "");
      else el("file-error").textContent = "前の街を読めませんでした。データは残しています。";
    };
  for (const key of ["starter", "empty"])
    el(key).onclick = () => {
      const size = (el("size") as HTMLSelectElement).value as MapSize;
      modal(
        "新しい都市を開始しますか？",
        `<p>${City.saveBlocked ? "画面の都市が新しくなります。前の街の保存データは残ります。" : "現在の都市は上書きされます。"}</p><div id="cloud-plan" role="status"></div><button id='ok'>開始する</button> <button id='back'>戻る</button>`,
      );
      const link = account.plan("cloud-plan", "ok");
      el("back").onclick = menu;
      el("ok").onclick = () => {
        const next = new City(key === "starter", size);
        next.link = link();
        replace(next);
        save();
      };
    };
}
el("menu").onclick = menu;
el("close").onclick = () => dialog.close();
el("layers").onclick = () => {
  modal(
    "マップ表示",
    ["通常", "電力", "水道", "交通", "通勤", "公害"]
      .map(
        (k) => `<button data-layer="${k}" class="${world.layer === k ? "on" : ""}">${k}</button>`,
      )
      .join("") + "<p>赤は供給不足・混雑・公害の強い場所を示します。通勤では、住宅と道路近くの空き地を、新しい住民が通える職場までの近さで色分けします。交通では、車で通う人とトラックの多さで道路を色分けします。</p>",
  );
  document.querySelectorAll<HTMLElement>("[data-layer]").forEach(
    (b) =>
      (b.onclick = () => {
        world.layer = b.textContent ?? "通常";
        world.rebuild(city.engine);
        mapKey();
        dialog.close();
      }),
  );
};
function setSpeed(v: number) {
  if (state().gameOver) {
    menu();
    return;
  }
  state().paused = !v;
  if (v) speed = v;
  hud();
}
document
  .querySelectorAll<HTMLElement>("[data-speed]")
  .forEach((b) => (b.onclick = () => setSpeed(Number(b.dataset.speed))));
el("day").onclick = () => {
  lightMode = (lightMode + 1) % 3;
  day = lightMode === 1 ? 0.5 : lightMode === 2 ? 0 : 0.44;
  toast(["昼夜を自動切替", "昼に固定", "夜に固定"][lightMode]);
  hud();
};
function zoom(scale: number) {
  world.zoom = Math.max(4, Math.min(world.n * 1.4, world.zoom * scale));
  world.view();
}
el("plus").onclick = () => zoom(0.8);
el("minus").onclick = () => zoom(1.25);
el("home").onclick = () => world.reset(city.engine);
el("rotate").onclick = () => {
  world.angle += Math.PI / 4;
  world.view();
};

const palette = el("palette");
function select(index: number, chosen?: number) {
  railUi.close();
  stockUi.close();
  clearPreview();
  active = index;
  type = chosen ?? types[index] ?? null;
  world.preview.visible = false;
  world.grid.visible = index >= 0;
  document
    .querySelectorAll<HTMLElement>("[data-tool]")
    .forEach((b) => b.classList.toggle("on", Number(b.dataset.tool) === index));
  palette.hidden = index < 0;
  if (index < 0) return;
  const list =
    index === 4 ? [-8, -9, -2, -4, -5, -6, -7] : index === 6 ? [-50, -51] : [types[index]];
  if (chosen === undefined) type = list.find((t) => city.unlocked(t)) ?? null;
  palette.innerHTML =
    list
      .map(
        (t) =>
          `<button data-pick="${t}" ${city.unlocked(t) ? "" : "disabled"} class="${t === type ? "on" : ""}">${facilities[t][0]}<small>${city.unlocked(t) ? "¥" + fmt(cost(t)) : fmt(city.unlockAt(t)) + "人"}</small></button>`,
      )
      .join("") +
    (type === -1
      ? `<button id="streets" aria-pressed="${city.autoStreets}" class="${city.autoStreets ? "on" : ""}" title="住宅の成長に合わせて細街路を自動で敷く">細街路の自動生成<small>${city.autoStreets ? "ON" : "OFF"}</small></button>`
      : "") +
    (index === 0 || index === 4
      ? `<button id="rail-open">鉄道路線<small>¥${fmt(RAIL_MODEL.buildCost)}／マス</small></button>`
      : "") +
    btn("close", "解除", "cancel");
  if (index === 0 || index === 4)
    el("rail-open").onclick = () => {
      select(-1);
      railUi.show();
    };
  if (type === -1)
    el("streets").onclick = () => {
      city.autoStreets = !city.autoStreets;
      select(index);
    };
  el("cancel").onclick = () => select(-1);
  palette
    .querySelectorAll<HTMLElement>("[data-pick]")
    .forEach((b) => (b.onclick = () => select(index, Number(b.dataset.pick))));
}
document.querySelectorAll<HTMLElement>("[data-tool]").forEach(
  (b) =>
    (b.onclick = () => {
      const i = Number(b.dataset.tool);
      select(i === active ? -1 : i);
    }),
);
type Cell = { x: number; z: number };
function cell(e: MouseEvent) {
  const p = world.point(e.clientX, e.clientY);
  return { x: Math.round(p.x), z: Math.round(p.z) };
}
function points(a: Cell, b: Cell) {
  const cells: Cell[] = [];
  if (type === -1) {
    for (let x = a.x; x !== b.x; x += Math.sign(b.x - a.x)) cells.push({ x, z: a.z });
    for (let z = a.z; z !== b.z; z += Math.sign(b.z - a.z)) cells.push({ x: b.x, z });
  } else if (type !== null && type > 0) {
    for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++)
      for (let z = Math.min(a.z, b.z); z <= Math.max(a.z, b.z); z++) cells.push({ x, z });
    return cells;
  }
  cells.push(b);
  return cells;
}
function valid({ x, z }: Cell, t: number) {
  const s = state();
  if (!city.unlocked(t) || s.money < cost(t)) return false;
  if (t === 0) return !!s.map[z]?.[x];
  if (underRail(city.engine.rail, t, x, z)) return false;
  const size = BUILDING_SIZES[t] ?? { width: 1, height: 1 };
  for (let j = z; j < z + size.height; j++)
    for (let i = x; i < x + size.width; i++)
      if (s.map[j]?.[i] !== 0 || (t !== -1 && river(i, j, s.gridSize))) return false;
  return true;
}
/** 路線の駅を撤去する前に、一緒に失う区間を示す。 */
function confirmStation(b: Cell, proceed: () => void): boolean {
  const { rail } = city.engine;
  const station = stationAt(railSites(state().map), b.x, b.z);
  if (!station) return false;
  const lines = rail.lines.filter((l) => l.stops.some((p) => samePoint(p, station)));
  if (!lines.length) return false;
  const after = cutStation(rail, station);
  const left = after.lines.filter((l) => !rail.lines.includes(l));
  modal(
    "駅を撤去しますか？",
    "<p>この駅につながる線路も撤去します。建設費は戻りません。</p><div id='rail-effect'></div><button id='ok'>撤去する</button> <button id='back'>戻る</button>",
  );
  for (const line of lines) {
    const cut = draftOf(rail, line).tracks.filter((t) => !after.tracks.some((u) => u.id === t.id));
    const row = document.createElement("p");
    row.textContent = `${line.name}　${cut.length}区間・${cut.reduce((sum, t) => sum + trackLength(t), 0)}マスを撤去`;
    el("rail-effect").append(row);
  }
  const rest = document.createElement("p");
  rest.textContent = left.length
    ? `残る路線：${left.map((l) => `${l.name}（${l.stops.length}駅）`).join("、")}`
    : "残る区間がないため、路線もなくなります。";
  el("rail-effect").append(rest);
  el("back").onclick = () => dialog.close();
  el("ok").onclick = () => {
    dialog.close();
    proceed();
  };
  return true;
}
function build(a: Cell, b: Cell, t: number, confirmed = false) {
  if (t === 0 && !confirmed && confirmStation(b, () => build(a, b, t, true))) return;
  const s = state(),
    key = facilities[t][1];
  s.buildMode =
    t === 0
      ? "demolish"
      : t === -1
        ? "road"
        : t === 1
          ? "residential"
          : t === 11
            ? "commercial"
            : t === 21
              ? "industrial"
              : t === 31
                ? "office"
                : t <= -50
                  ? "landmark"
                  : "infrastructure";
  if (s.buildMode === "infrastructure") s.selectedInfrastructure = key;
  if (s.buildMode === "landmark") s.selectedLandmark = key.slice(9);
  let count = 0;
  for (const p of points(a, b)) if (valid(p, t) && city.engine.build(p.x, p.z)) count++;
  if (count) {
    city.engine.calculatePopulation();
    city.engine.updateInfrastructure();
    world.rebuild(city.engine);
    hud();
  } else
    toast(
      s.money < cost(t)
        ? "資金が不足しています"
        : t === 0
          ? "撤去する建物を選んでください"
          : underRail(city.engine.rail, t, b.x, b.z)
            ? "高架の下に駅と空港は建てられません"
          : "空いている土地を選んでください",
    );
}
let drag:
  | { id: number; x: number; y: number; a: Cell; mode: string; still: boolean }
  | undefined;
function clearPreview() {
  world.preview.visible = false;
  world.route.count = 0;
  el("quote").hidden = true;
}
canvas.oncontextmenu = (e) => e.preventDefault();
canvas.onwheel = (e) => {
  e.preventDefault();
  const p = world.point(e.clientX, e.clientY);
  zoom(Math.exp(e.deltaY * 0.001));
  world.center.add(p.sub(world.point(e.clientX, e.clientY)));
  world.view();
};
const fingers = trackFingers();
/** 2本の指の間の地面が、指に付いてくるように動かす。 */
function pinch({ from, to, spread, turn }: Pinch) {
  const p = world.point(from.x, from.y);
  world.angle += turn;
  zoom(1 / spread);
  world.center.add(p.sub(world.point(to.x, to.y)));
  world.view();
}
/** 1本目の指で始めた建設や移動を、確定させずにやめる。 */
function stopDrag() {
  drag = undefined;
  clearPreview();
  if (railUi.open) railUi.leave();
}
// 片方の指が、地図の上のボタンに載ることがある。
window.addEventListener(
  "pointerdown",
  (e) => {
    if (e.pointerType !== "touch" || e.target === canvas) return;
    fingers.outside();
    if (fingers.active) stopDrag();
  },
  true,
);
canvas.onpointerdown = (e) => {
  canvas.setPointerCapture(e.pointerId);
  if (e.pointerType === "touch")
    fingers.down(e.pointerId, { x: e.clientX, y: e.clientY }, e.isPrimary);
  if (fingers.active) return stopDrag();
  drag = {
    id: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    a: cell(e),
    mode: e.button === 2 ? "rotate" : e.button === 0 && type !== null ? "build" : "pan",
    still: true,
  };
};
canvas.onpointermove = (e) => {
  const moved = fingers.move(e.pointerId, { x: e.clientX, y: e.clientY });
  if (moved) pinch(moved);
  if (fingers.active || (drag && drag.id !== e.pointerId)) return;
  const b = cell(e);
  if (drag && drag.mode !== "build") {
    // 駅や建物を押すときの小さな手ぶれでは、地図を動かさない。
    const pressing = railUi.open || drag.mode === "pan";
    if (pressing && drag.still && nearPress(drag, { x: e.clientX, y: e.clientY })) return;
    drag.still = false;
    if (drag.mode === "rotate") {
      world.angle -= (e.clientX - drag.x) * 0.007;
      world.tilt = Math.max(0.28, Math.min(1.53, world.tilt + (e.clientY - drag.y) * 0.006));
    } else world.center.add(world.point(drag.x, drag.y).sub(world.point(e.clientX, e.clientY)));
    drag.x = e.clientX;
    drag.y = e.clientY;
    world.view();
    world.preview.visible = false;
    return;
  }
  if (railUi.open) railUi.hover(e.clientX, e.clientY);
  if (type === null) return;
  if (type === -1 && drag) {
    let total = 0;
    world.preview.visible = false;
    const road = points(drag.a, b)
      .filter((p) => !isRoad(state().map[p.z]?.[p.x] ?? 0))
      .map((p) => {
        const ok = valid(p, -1) && total + cost(-1) <= state().money;
        if (ok) total += cost(-1);
        return { ...p, ok };
      });
    world.showRoute(road);
    el("quote").hidden = false;
    el("quote").textContent = "道路 " + total / cost(-1) + " マス　¥" + fmt(total);
    return;
  }
  const p = world.preview,
    a = drag && type > 0 ? drag.a : b;
  const size = BUILDING_SIZES[type] ?? { width: 1, height: 1 };
  p.visible = true;
  p.scale.set(Math.abs(a.x - b.x) + size.width, 0.12, Math.abs(a.z - b.z) + size.height);
  p.position.set((a.x + b.x + size.width - 1) / 2, 0.09, (a.z + b.z + size.height - 1) / 2);
  p.material.color.set(valid(b, type) && type !== 0 ? 0x00ffa4 : 0xff473e);
};
canvas.onpointerup = (e) => {
  const pinching = fingers.active;
  fingers.up(e.pointerId);
  if (pinching || (drag && drag.id !== e.pointerId)) return;
  if (drag?.mode === "build" && type !== null && !state().gameOver) build(drag.a, cell(e), type);
  // 途中の移動が届かないこともあるため、離した位置も確かめる。
  const clicked = drag?.still && nearPress(drag, { x: e.clientX, y: e.clientY });
  if (drag?.mode === "pan" && clicked && e.button === 0) {
    // 路線パネルを開いている間は、路線の操作を優先する。
    if (!railUi.open) {
      if (active < 0) stockUi.click(e.clientX, e.clientY);
    } else if (!state().gameOver) railUi.click(e.clientX, e.clientY);
  }
  drag = undefined;
  clearPreview();
};
// 離れた知らせの代わりに届くことがある。
canvas.onlostpointercapture = (e) => {
  fingers.up(e.pointerId);
  if (drag?.id === e.pointerId) stopDrag();
};
canvas.onpointercancel = (e) => {
  fingers.up(e.pointerId);
  if (drag && drag.id !== e.pointerId) return;
  drag = undefined;
  if (!railUi.open) clearPreview();
};
canvas.onpointerleave = () => {
  if (railUi.open) railUi.leave();
  else clearPreview();
};
window.onkeydown = (e) => {
  if (dialog.open || awayDialog.open || e.repeat || e.isComposing) return;
  if (e.key === "Escape") {
    drag = undefined;
    select(-1);
  }
  // 路線名の入力中は、数字と空白をショートカットにしない。
  if (e.target instanceof HTMLInputElement) return;
  if (e.code === "Space") {
    e.preventDefault();
    setSpeed(state().paused ? speed : 0);
  }
  if (/^[1-9]$/.test(e.key)) select(Number(e.key) - 1);
};
window.onresize = () => world.resize();
const AWAY: Record<Away, string> = {
  busy: "街が消えないように、同時に遊べるタブは1つだけです。このタブに切り替えると、もう一方のタブの続きから遊べます。",
  refused:
    "もう一方のタブが街を保存できないため、切り替えられません。そのタブの都市メニューで「ファイルに保存」してから閉じ、もう一度お試しください。",
  slow: "もう一方のタブから返事がありません。そのタブを一度開くか、閉じてください。自動で切り替わります。",
  failed: "このタブで遊べるかを確かめられませんでした。もう一度お試しください。",
};
/** このタブで遊んでいるか。確かめている間と、別のタブで遊んでいる間は、時間を止める。 */
let playing = false;
const tab = guardTab({
  handOver: () => city.save(),
  onOwn() {
    playing = true;
    if (awayDialog.open) awayDialog.close();
    if (City.changedElsewhere) {
      const next = City.load();
      if (next) {
        replace(next);
        loadNotice();
        if (state().gameOver) menu();
      } else if (City.saveBlocked) save();
    }
    const arrived = landing;
    landing = null;
    void account.start(arrived);
  },
  onAway(reason) {
    playing = false;
    el("away-text").textContent = AWAY[reason];
    if (!awayDialog.open) awayDialog.showModal();
  },
});
City.mayWrite = tab.holds;
el("away-take").onclick = () => {
  el("away-text").textContent = "切り替えています…";
  tab.take();
};
awayDialog.oncancel = (e) => e.preventDefault();
// Esc を続けて押すと、ブラウザが断りなく閉じることがある。
awayDialog.onclose = () => {
  if (!playing) awayDialog.showModal();
};
window.addEventListener("pagehide", () => {
  if (tab.leave()) playing = false;
});
// 「戻る」で開き直したときは、続きができるかを確かめ直す。
window.addEventListener("pageshow", (e) => {
  if (e.persisted) tab.start();
});
// 隠れたタブは止められることがあるので、その前に保存する。
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) return;
  city.save();
  cloud.leave();
});
// 開いたままのページで、ログインの結果の URL に移ったとき。
window.addEventListener("hashchange", () => {
  const next = takeLanding(location, history);
  if (!next) return;
  if (playing) void account.start(next);
  else landing = next;
});
window.setInterval(() => cloud.poll(), 10_000);
let last = performance.now();
function frame(now: number) {
  const dt = Math.min((now - last) / 1000, 0.25);
  last = now;
  const delta = !playing || dialog.open || state().paused || state().gameOver ? 0 : dt * speed;
  elapsed += delta;
  if (!lightMode) day = (day + delta / 180) % 1;
  if (elapsed >= 8 && !drag) {
    elapsed -= 8;
    const level = city.level;
    const previous = city.achievements.length;
    const { rail } = city.engine;
    city.tick();
    const earned = city.achievements.slice(previous);
    // 路線の下書きと、開いている確認欄は残す。解放条件は、次に選択欄を開いたときに反映される。
    if (level !== city.level && active >= 0) {
      select(active);
    }
    if (earned.length) toast("実績達成　" + earned.join(" ／ "));
    if (rail !== city.engine.rail) toast("駅の焼失で、つながる線路がなくなりました");
    world.rebuild(city.engine);
    hud();
    railUi.refresh();
    stockUi.refresh();
    if (state().month % 3 === 0 && !city.save())
      toast(blockedText() ?? "自動保存に失敗しました");
    if (state().gameOver) menu();
  }
  // 建設や入力の途中では開かない。
  if (
    playing &&
    !dialog.open &&
    !awayDialog.open &&
    !drag &&
    !fingers.active &&
    !(document.activeElement instanceof HTMLInputElement)
  )
    account.offer();
  world.draw(delta, day);
  requestAnimationFrame(frame);
}
hud();
menuMark();
if (bulletin.unread && !state().gameOver && bulletin.announce())
  toast("都市メニューに新しいお知らせがあります");
loadNotice();
// 保存を止めていれば、理由を知らせる。
if (City.saveBlocked) save();
if (state().gameOver) menu();
tab.start();
requestAnimationFrame(frame);

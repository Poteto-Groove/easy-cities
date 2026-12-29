import {
  BUILDING_SIZES,
  COMMUTE_MODEL,
  DEMAND_MODEL,
  GROWTH_BALANCE,
  MAP_SIZES,
  RAIL_MODEL,
  TileType as T,
  type MapSize,
} from "./constants";
import { digest, isObject, readLink, tie, type CloudLink } from "./cloud-link";
import { planCommute, type Commute } from "./commute";
import { runDelivery, truckLoad } from "./delivery";
import { GameEngine, type GameState } from "./engine";
import {
  closeMonth,
  createInventory,
  INVENTORY_VERSION,
  readInventory,
  salesFactors,
  writeInventory,
  type MonthReport,
} from "./inventory";
import {
  applyDraft,
  draftFaults,
  quoteDraft,
  railSites,
  railUpkeep,
  RAIL_VERSION,
  readRail,
  setService,
  writeRail,
  type RailDraft,
  type Rail,
  type RailFault,
  type RailLine,
  type RailLoad,
} from "./rail";
import { mulberry32 } from "./rng";
import { deserializeState, SAVE_FORMAT_VERSION, serializeState } from "./storage";
import { planStreets } from "./streets";

// v1 は求人を含む人口履歴を持つため、読み替えず別枠で保持する。
const SAVE_KEY = "easy-cities-3d-v2";
/** 読めなかったデータの退避先。1つだけ残す。 */
const BACKUP_KEY = "easy-cities-3d-v2-unreadable";
/** セーブファイルなどから別の街に替えたときの、直前の街。1つだけ残す。 */
const PREVIOUS_KEY = "easy-cities-3d-v2-previous";
/** セーブファイルの目印と版。中の街のデータは、ブラウザに保存する形と同じ。 */
const FILE_FORMAT = "easy-cities-3d";
const FILE_VERSION = 1;
/** 保存先にある、読めなかったデータ。退避するまで、どの都市も上書きしない。 */
let unreadable: string | null = null;
/** 保存領域そのものを読めなかったか。都市があるかもしれないため、読み直せるまで保存を止める。 */
let accessFailed = false;
/** このタブが最後に読み書きした、保存先の内容。 */
let seen: string | null = null;
export const LEVELS = [0, 1200, 5000, 15000] as const;
/** 路線を確定できない理由。cost は見積もりの変化、money は資金不足。 */
export type RailRefusal =
  | { reason: "incomplete" | "name" | "locked" | "gone" | "cost" | "money" }
  | { reason: "fault"; index: number; fault: RailFault };
/** 運行規模を変えた場合の試算と、その前提。前提が変われば確定できない。 */
export type ServiceTrial = {
  rail: Rail;
  line: RailLine;
  service: number;
  month: number;
  map: string;
  budget: number;
  commute: Commute;
};
type Sample = Pick<GameState, "population" | "money"> & { net: number };

// 座標は街の中央を原点とする。施設の指定位置は敷地の左上。
function seedTown({ map, gridSize }: GameState) {
  const c = gridSize / 2;
  const place = (x: number, z: number, type: T) => {
    const { width, height } = BUILDING_SIZES[type] ?? { width: 1, height: 1 };
    for (let dz = 0; dz < height; dz++) {
      map[c + z + dz].fill(type, c + x, c + x + width);
    }
  };
  for (let i = -6; i <= 6; i++) {
    for (const avenue of [-6, -2, 2, 6]) {
      place(i, avenue, T.ROAD);
      place(avenue, i, T.ROAD);
    }
  }
  place(-7, 2, T.ROAD);
  place(-2, 7, T.ROAD);
  place(2, -7, T.ROAD);
  place(7, -2, T.ROAD);
  place(0, 0, T.STATION);
  place(-5, 3, T.STATION);
  place(3, 0, T.PARK);
  place(-5, -5, T.PARK);
  place(0, 4, T.PARK);
  place(-5, 0, T.SCHOOL);
  place(3, -5, T.FIRE_STATION);
  place(5, -7, T.POWER_PLANT);
  place(7, 1, T.WATER_TREATMENT);

  // 3×3 街区。低層住宅を外周に残し駅前に商業施設を集中させる。
  const plots: Record<string, T> = {
    h: T.RESIDENTIAL_L1,
    H: T.RESIDENTIAL_L2,
    A: T.RESIDENTIAL_L3,
    R: T.RESIDENTIAL_L4,
    s: T.COMMERCIAL_L1,
    S: T.COMMERCIAL_L2,
    B: T.COMMERCIAL_L3,
    T: T.COMMERCIAL_L4,
    i: T.INDUSTRIAL_L1,
    I: T.INDUSTRIAL_L2,
  };
  const blocks = [
    ["..h h.H ..i", "... .h. ..I", "hHs RsA i.I"],
    ["h.H BTH Sh.", "..s S.. ..h", "..A s.. ..H"],
    ["..s HsS hHh", "... h.. s.h", "hhH h.. H.h"],
  ];
  blocks.forEach((block, row) => {
    block.forEach((line, dz) => {
      [...line].forEach((ch, dx) => {
        if (plots[ch]) place(dx - 5, row * 4 + dz - 5, plots[ch]);
      });
    });
  });
}

function isSample(value: unknown): value is Sample {
  return (
    typeof value === "object" &&
    value !== null &&
    "population" in value &&
    Number.isFinite(value.population) &&
    "money" in value &&
    Number.isFinite(value.money) &&
    "net" in value &&
    Number.isFinite(value.net)
  );
}

const TILES = new Set<unknown>(Object.values(T));
/** 街の中身ではなく、画面の操作で変わる値。同期する分があるかを調べるときは、同じ値にそろえる。 */
const VIEW_STATE = {
  paused: false,
  gameSpeed: 1,
  buildMode: "road",
  selectedInfrastructure: "",
  selectedLandmark: "",
  showDemandMeters: false,
};
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
/** 項目の版が、この版のゲームで読めるものより新しいか。 */
const isNewer = (value: unknown, known: number) =>
  isObject(value) && isCount(value.version) && value.version > known;

/** セーブファイルを読んだ結果。savedAt は書き出した日時で、分からなければ null。 */
export type OpenedFile = { city: City; savedAt: Date | null } | { fault: "newer" | "broken" };
/** 街を替えた結果。lost は、元に戻せずに保存先から消えた「替える前の街」。 */
export type Swapped = { done: boolean; lost?: string };

export class City {
  readonly engine: GameEngine;
  tax = 10;
  budget = 100;
  autoStreets = true;
  level = 1;
  achievements: string[] = [];
  history: Sample[] = [];
  /** 読み込んだ鉄道データのうち、直せなかった部分。 */
  railIssues: RailLoad["dropped"] = { tracks: 0, lines: 0, services: 0 };
  /** この版では読めない鉄道データ。残したまま保存し、鉄道の編集を止める。 */
  private foreignRail: unknown = undefined;
  /** 直近の月の在庫の動き。保存しないため、読み込んだ直後は次の月次処理まで null。 */
  stockReport: MonthReport | null = null;
  /** 直近の月に欠品で減った税収（円、税率の補正後）。stockReport と同じく、分からない間は null。 */
  lostSalesTax: number | null = null;
  /** 読めない在庫データ。残したまま保存し、在庫の更新を止める。 */
  private foreignInventory: unknown = undefined;
  /** クラウドのどの街の続きか。ログインしたことがなければ null で、保存する値にも項目を作らない。 */
  link: CloudLink | null = null;
  /** 端末に最後に保存した時刻（ミリ秒）。ひも付いていない街では、開き直すと分からない。 */
  savedAt: number | null = null;

  constructor(starter = true, size: MapSize = "medium") {
    this.engine = new GameEngine({
      mapSize: size,
      difficulty: "normal",
      disastersEnabled: false,
      pollutionEnabled: true,
      slumEnabled: false,
    });
    const state = this.engine.state;
    // 既定の中央駅を含めて初期配置をこのモードで管理する。
    for (const row of state.map) row.fill(T.EMPTY);
    if (starter) {
      seedTown(state);
      this.engine.inventory = createInventory(state.map);
      this.engine.monthlyUpdate();
    } else {
      this.engine.calculatePopulation();
    }
    // 引き継ぎ前の初回決算では災害を抽選しない。
    state.settings.disastersEnabled = true;
    this.record();
  }

  unlockAt(type: number): number {
    if (type === T.HOSPITAL || type === T.STATION) return LEVELS[1];
    if (type === T.LANDMARK_STADIUM) return LEVELS[2];
    if (type === T.LANDMARK_AIRPORT) return LEVELS[3];
    return 0;
  }

  unlocked(type: number): boolean {
    return LEVELS[this.level - 1] >= this.unlockAt(type);
  }

  get comfortPenalty(): number {
    const tax = Math.max(0, this.tax - 10);
    const cuts = Math.max(0, (100 - this.budget) / 5);
    return Math.min(20, Math.round(tax + cuts));
  }

  get goals() {
    const { population, powerSupplyRate, waterSupplyRate } = this.engine.state;
    let streak = 0;
    for (let i = this.history.length - 1; i >= 0 && this.history[i].net > 0; i--) streak++;
    const supply = Math.min(powerSupplyRate, waterSupplyRate);
    return [
      {
        name: "安定財政",
        target: 3000,
        condition: "6か月連続黒字",
        progress: `連続黒字 ${Math.min(streak, 6)} / 6か月`,
        met: population >= 3000 && streak >= 6,
      },
      {
        name: "暮らしの基盤",
        target: 4000,
        condition: "電力・給水ともに95%以上",
        progress: `電力 ${Math.floor(powerSupplyRate)}% ／ 給水 ${Math.floor(waterSupplyRate)}%`,
        met: population >= 4000 && supply >= 95,
      },
    ];
  }

  tick(): void {
    const s = this.engine.state;
    if (s.paused || s.gameOver) return;
    const budgetFactor = this.budget / 100;
    const taxFactor = this.tax / 10;
    this.engine.setGrowthRate(GROWTH_BALANCE.baseRate * budgetFactor * (1.8 - 0.8 * taxFactor));
    this.engine.updateInfrastructure();
    // 沿道が住宅で埋まる前に、枝道の場所を確保する。
    this.growStreets();
    // 前月に出荷したトラックの負荷を含む。決まった混雑を、今月の出荷にも使う。
    const { factors, jams, flows, levels } = this.commute();
    // 成長後の能力は翌月から使う。
    const { inventory, canDevelop } = this.engine;
    const stocks =
      inventory &&
      runDelivery(inventory, {
        map: s.map,
        allowed: canDevelop,
        flows,
        levels,
        month: s.month,
      });
    this.engine.housingFactors = factors;
    // 売れ行きは、同じ月の店の成長と決算に使う。在庫を読めない月に、前の月の分を残さない。
    this.engine.salesFactors = inventory && stocks ? salesFactors(inventory, stocks) : undefined;
    this.engine.grow();
    const opening = s.money;
    this.engine.monthlyUpdate();
    // 今月の焼失と降格による廃棄まで入れて締める。
    if (inventory && stocks) this.stockReport = closeMonth(inventory, stocks);
    // 毎月計算し直した基礎値に一度だけ適用する。
    s.comfort = Math.max(0, s.comfort - this.comfortPenalty);
    // 基本税率・標準予算での月次決算を政策適用後の値に置き換える。
    const report = s.lastReport;
    report.revenue = Math.round(report.revenue * taxFactor);
    this.lostSalesTax = stocks ? Math.round(this.engine.lostSalesTax * taxFactor) : null;
    // 容量を超えた幹線は傷みが早く、維持費が余分にかかる。
    const wear = jams.trunk * COMMUTE_MODEL.jamUpkeep;
    // 今月焼失した駅の線路は、駅そのものと同じく含めない。
    const rail = railUpkeep(this.engine.rail);
    report.maintenance = Math.round((report.maintenance + wear + rail) * budgetFactor);
    report.net = report.revenue - report.maintenance - report.disaster;
    s.money = opening + report.net;
    s.gameOver = !s.settings.sandbox && s.money < 0;
    s.paused = s.gameOver;
    this.record();
  }

  get railLocked(): boolean {
    return this.foreignRail !== undefined;
  }

  /** 在庫データを読めず、在庫の更新と表示を止めているか。 */
  get inventoryLocked(): boolean {
    return this.engine.inventory === null;
  }

  /**
   * 読めなかった在庫データを捨て、今の地図から作り直して更新を再開する。
   * 元のデータは、次の保存で上書きされて消える。作り直したら true。
   */
  rebuildInventory(): boolean {
    if (!this.canRebuildInventory) return false;
    this.engine.inventory = createInventory(this.engine.state.map);
    this.foreignInventory = undefined;
    return true;
  }

  /** 破産後は月次更新が再開しないため、作り直しても元のデータを失うだけになる。 */
  get canRebuildInventory(): boolean {
    return this.inventoryLocked && !this.engine.state.gameOver;
  }

  /** 下書きを今の都市で検証し、成り立つときだけ建設費を払って反映する。 */
  buildRail(draft: RailDraft, quoted: number): RailRefusal | null {
    const { engine } = this;
    const { rail, state } = engine;
    if (this.railLocked || state.gameOver) return { reason: "locked" };
    const { stops, tracks } = draft;
    const name = draft.name.trim();
    if (stops.length < RAIL_MODEL.minStations || tracks.length !== stops.length - 1)
      return { reason: "incomplete" };
    if (draft.id !== null && !rail.lines.some((l) => l.id === draft.id)) return { reason: "gone" };
    if (!name || rail.lines.some((l) => l.id !== draft.id && l.name === name))
      return { reason: "name" };
    const [broken] = draftFaults(rail, railSites(state.map), draft);
    if (broken) return { reason: "fault", ...broken };
    const { cost } = quoteDraft(rail, draft);
    if (cost !== quoted) return { reason: "cost" };
    if (!state.settings.sandbox && state.money < cost) return { reason: "money" };
    engine.rail = applyDraft(rail, { ...draft, name });
    state.money -= cost;
    return null;
  }

  /** 運行規模を変えた場合の通勤状況。確定するまで都市は変えない。 */
  tryService(line: RailLine, service: number): ServiceTrial {
    const { rail, state } = this.engine;
    const { month } = state;
    const map = state.map.join();
    const commute = this.commute(setService(rail, line.id, service));
    return { rail, line, service, month, map, budget: this.budget, commute };
  }

  /** 試算したときから都市が変わっていなければ、運行規模を反映する。費用は次の決算から。 */
  setService({
    rail,
    line,
    service,
    month,
    map,
    budget,
  }: ServiceTrial): "locked" | "changed" | null {
    const { engine } = this;
    const { state } = engine;
    if (this.railLocked || state.gameOver) return "locked";
    // 路線の変更は必ず rail を差し替えるため、同じ物なら路線も元の設定も変わっていない。
    if (
      rail !== engine.rail ||
      !rail.lines.includes(line) ||
      month !== state.month ||
      budget !== this.budget ||
      map !== state.map.join()
    )
      return "changed";
    engine.rail = setService(rail, line.id, service);
    return null;
  }

  /** 現在の地図での通勤状況。都市の状態は変えない。 */
  commute(rail = this.engine.rail): Commute {
    const { state, canDevelop } = this.engine;
    const load = truckLoad(this.engine);
    return planCommute({ map: state.map, allowed: canDevelop, rail, load });
  }

  private growStreets(): void {
    const { state, canDevelop, streetBlocks } = this.engine;
    if (
      !this.autoStreets ||
      state.lastReport.net < 0 ||
      state.residentialDemand < DEMAND_MODEL.minHousingGrowthDemand
    )
      return;
    // 都市成長の乱数列を進めず、同じ地図と月なら同じ結果にする。
    const cells = planStreets(
      { map: state.map, allowed: canDevelop, blocked: streetBlocks },
      mulberry32(state.month),
    );
    const n = state.gridSize;
    for (const id of cells) state.map[Math.floor(id / n)][id % n] = T.LOCAL_ROAD;
  }

  private record(): void {
    const { population, money, lastReport, comfort } = this.engine.state;
    this.history.push({ population, money, net: lastReport.net });
    if (this.history.length > 60) this.history.shift();
    this.level = Math.max(this.level, LEVELS.filter((n) => population >= n).length);
    const award = (name: string) => {
      if (!this.achievements.includes(name)) this.achievements.push(name);
    };
    if (this.level >= 2) award("人口1,200人");
    if (this.level >= 3) award("人口5,000人");
    if (this.level >= 4) award("人口15,000人");
    if (population >= 1000 && comfort >= 90) award("快適度90の街");
    for (const goal of this.goals) if (goal.met) award(goal.name);
    if (this.history.length >= 12 && this.history.slice(-12).every((h) => h.net > 0)) {
      award("12か月連続黒字");
    }
  }

  /** 読めなかった元のデータ。null でない間は保存を止めている。 */
  static get unreadable(): string | null {
    return unreadable;
  }

  /** 元のデータを守るために保存を止めているか。 */
  static get saveBlocked(): boolean {
    return unreadable !== null || accessFailed;
  }

  /** このタブが保存してよいか。複数のタブが、互いの街を上書きしないようにする。 */
  static mayWrite: () => boolean = () => true;

  /** このタブが最後に読み書きした後に、別のタブが保存したか。確かめられなければ true とし、読み直させる。 */
  static get changedElsewhere(): boolean {
    try {
      return localStorage.getItem(SAVE_KEY) !== seen;
    } catch {
      return true;
    }
  }

  /** 以前に退避したデータがあるか。次の退避で置き換わる。確かめられなければ、あるとみなす。 */
  static get hasBackup(): boolean {
    try {
      return localStorage.getItem(BACKUP_KEY) !== null;
    } catch {
      return true;
    }
  }

  /** 読めなかったデータを退避して、保存を再開する。退避できなければ止めたままにする。 */
  static setAside(): boolean {
    if (!City.mayWrite()) return false;
    try {
      // 読み込んだ後に別のタブが書き換えていれば今の内容を、消えていれば手元の分を残す。
      const raw = localStorage.getItem(SAVE_KEY) ?? unreadable;
      if (raw !== null) localStorage.setItem(BACKUP_KEY, raw);
      unreadable = null;
      accessFailed = false;
      return true;
    } catch {
      return false;
    }
  }

  /** 保存する内容。都市の状態は変えない。 */
  private pack() {
    const { tax, budget, autoStreets, level, achievements, history } = this;
    const { state, inventory } = this.engine;
    return {
      size: state.settings.mapSize,
      state: serializeState(state),
      report: state.lastReport,
      tax,
      budget,
      autoStreets,
      streetBlocks: [...this.engine.streetBlocks],
      rail: this.foreignRail ?? writeRail(this.engine.rail),
      inventory: inventory ? writeInventory(inventory) : this.foreignInventory,
      // 止めている間に地図が変わり、古い台帳と偶然一致しても使わない。
      inventoryLocked: this.inventoryLocked || undefined,
      level,
      achievements,
      history,
    };
  }

  /** 街の中身の指紋。画面の操作だけでは変わらず、保存して開き直しても同じになる。 */
  fingerprint(): string {
    const { state, report, ...rest } = this.pack();
    // 読み込んだ街では、設定と収支の項目の並びが変わる。
    const sorted = (value: object) =>
      Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return digest(
      JSON.stringify([
        { ...state, ...VIEW_STATE, settings: sorted(state.settings) },
        sorted(report),
        rest,
      ]),
    );
  }

  save(): boolean {
    if (City.saveBlocked || !City.mayWrite()) return false;
    try {
      const now = Date.now();
      // 街とひも付けを別々に書くと、途中で閉じたときに食い違う。
      const raw = JSON.stringify(
        this.link ? { ...this.pack(), cloud: { ...this.link, savedAt: now } } : this.pack(),
      );
      localStorage.setItem(SAVE_KEY, raw);
      seen = raw;
      this.savedAt = now;
      return true;
    } catch {
      return false;
    }
  }

  /** セーブファイルの内容。 */
  toFile(savedAt: Date): string {
    return JSON.stringify({
      format: FILE_FORMAT,
      version: FILE_VERSION,
      savedAt: savedAt.toISOString(),
      city: this.pack(),
    });
  }

  /**
   * セーブファイルを開く。保存先にも、今の街にも触れない。
   * 目印のないファイルは、読めなかったデータをそのまま書き出したものとして調べる。
   */
  static fromFile(text: string): OpenedFile {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return { fault: "broken" };
    }
    let savedAt: Date | null = null;
    if (isObject(data) && data.format === FILE_FORMAT) {
      if (isNewer(data, FILE_VERSION)) return { fault: "newer" };
      if (data.version !== FILE_VERSION) return { fault: "broken" };
      const time = new Date(typeof data.savedAt === "string" ? data.savedAt : Number.NaN);
      if (!Number.isNaN(time.getTime())) savedAt = time;
      data = data.city;
    }
    if (!isObject(data) || !isObject(data.state)) return { fault: "broken" };
    // 一部だけ読めずに機能が止まった街へ替えないよう、先に新しい版を断る。
    if (
      isNewer(data.state, SAVE_FORMAT_VERSION) ||
      isNewer(data.rail, RAIL_VERSION) ||
      isNewer(data.inventory, INVENTORY_VERSION)
    )
      return { fault: "newer" };
    // 鉄道と在庫の版が壊れている街は、ブラウザの保存と同じく、その機能だけを止めて開く。
    const { version, month } = data.state;
    if (!isCount(version) || !version || !isCount(month)) return { fault: "broken" };
    const city = City.restore(data);
    if (!city?.engine.state.map.every((row) => row.every((tile) => TILES.has(tile))))
      return { fault: "broken" };
    return { city, savedAt };
  }

  /** 替える前の街が残っているか。 */
  static get hasPrevious(): boolean {
    try {
      return localStorage.getItem(PREVIOUS_KEY) !== null;
    } catch {
      return false;
    }
  }

  /** 替える前の街。ないか読めなければ null で、データは消さない。 */
  static previous(): City | null {
    try {
      const raw = localStorage.getItem(PREVIOUS_KEY);
      return raw === null ? null : City.parse(raw);
    } catch {
      return null;
    }
  }

  /**
   * 今の街を「替える前の街」として残し、next を保存する。
   * どちらかを書けなければ、保存先を元に戻す。戻せなかった街は、書き出せるように返す。
   * 読めないデータを守って保存を止めている間は、今の街を残すだけで、next は保存しない。
   */
  static swap(current: City, next: City): Swapped {
    if (!City.mayWrite()) return { done: false };
    let before: string | null = null;
    try {
      before = localStorage.getItem(PREVIOUS_KEY);
      localStorage.setItem(PREVIOUS_KEY, JSON.stringify(current.pack()));
    } catch {
      return { done: false };
    }
    if (City.saveBlocked || next.save()) return { done: true };
    try {
      if (before === null) localStorage.removeItem(PREVIOUS_KEY);
      else localStorage.setItem(PREVIOUS_KEY, before);
    } catch {
      if (before !== null) return { done: false, lost: before };
    }
    return { done: false };
  }

  /** 保存した都市を開く。null のとき、データがないのか読めないのかは saveBlocked で分かる。 */
  static load(): City | null {
    let raw: string | null;
    try {
      raw = localStorage.getItem(SAVE_KEY);
      seen = raw;
      accessFailed = false;
    } catch {
      accessFailed = true;
      return null;
    }
    // 読めなかったデータが保存先から消えていても、手元の分を退避するまで保護を続ける。
    if (raw === null) return null;
    const city = City.parse(raw);
    unreadable = city ? null : raw;
    if (city) city.restoreLink(raw);
    return city;
  }

  /** 端末に保存した街だけに、ひも付けがある。セーブファイルと「前の街」からは読まない。 */
  private restoreLink(raw: string): void {
    const { cloud }: Record<string, unknown> = JSON.parse(raw);
    // 読めなければ、どのアカウントとも一致しない目印を付け、選ばれるまで送らない。
    this.link = cloud === undefined ? null : (readLink(cloud) ?? tie("", 0));
    if (this.link && isObject(cloud) && isCount(cloud.savedAt)) this.savedAt = cloud.savedAt;
  }

  /** 読めなかったデータを、ファイルに書き出す形。クラウドとのひも付けだけを除く。 */
  static get unreadableFile(): string | null {
    if (unreadable === null) return null;
    try {
      const data: unknown = JSON.parse(unreadable);
      return isObject(data) && "cloud" in data
        ? JSON.stringify({ ...data, cloud: undefined })
        : unreadable;
    } catch {
      // 壊れたデータは、下で文字列のまま扱う。
    }
    // ひも付けは、いつも最後に書く。見分けられなければ、街を残すことを優先して、そのまま渡す。
    const at = unreadable.lastIndexOf('"cloud":{"account":');
    return at < 0 ? unreadable : `${unreadable.slice(0, at).replace(/,$/, "")}}`;
  }

  private static parse(raw: string): City | null {
    try {
      return City.restore(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  private static restore(data: Record<string, unknown>): City | null {
    try {
      const { size, tax, budget, level, achievements, history, report } = data;
      if (size !== "small" && size !== "medium" && size !== "large") return null;
      const state = deserializeState(data.state, MAP_SIZES[size].gridSize);
      if (
        !state ||
        state.settings.mapSize !== size ||
        typeof tax !== "number" ||
        tax < 5 ||
        tax > 20 ||
        typeof budget !== "number" ||
        budget < 50 ||
        budget > 150 ||
        typeof level !== "number" ||
        !Number.isInteger(level) ||
        level < 1 ||
        level > LEVELS.length ||
        !Array.isArray(achievements) ||
        !achievements.every((a) => typeof a === "string") ||
        !Array.isArray(history) ||
        !history.every(isSample)
      )
        return null;
      const city = new City(false, size);
      city.engine.state = state;
      city.engine.trimFires();
      city.engine.updateInfrastructure();
      if (report && typeof report === "object") {
        const numbers = report as Record<string, unknown>;
        for (const k of Object.keys(state.lastReport) as Array<keyof GameState["lastReport"]>) {
          const value = numbers[k];
          if (typeof value === "number" && Number.isFinite(value)) state.lastReport[k] = value;
        }
      }
      city.tax = tax;
      city.budget = budget;
      // 項目のない旧データと不正値はOFF。既存の街を読み込んだだけで作り替えない。
      city.autoStreets = data.autoStreets === true;
      if (Array.isArray(data.streetBlocks)) {
        const area = state.gridSize ** 2;
        for (const id of data.streetBlocks)
          if (Number.isInteger(id) && id >= 0 && id < area) city.engine.streetBlocks.add(id);
      }
      const { rail, foreign, dropped } = readRail(data.rail, state.map);
      city.engine.rail = rail;
      city.foreignRail = foreign;
      city.railIssues = dropped;
      // 項目のない旧データだけを地図から初期化する。読めないデータは補充せず、元のまま残す。
      const { inventory: stocks, inventoryLocked } = data;
      if (inventoryLocked) city.engine.inventory = null;
      else
        city.engine.inventory =
          stocks === undefined ? createInventory(state.map) : readInventory(stocks, state.map);
      if (city.inventoryLocked) city.foreignInventory = stocks;
      city.level = level;
      city.achievements = achievements;
      city.history = history.slice(-60);
      return city;
    } catch {
      return null;
    }
  }
}

import {
  MapSize,
  MAP_SIZES,
  TileType,
  POPULATION_TABLE,
  JOB_CAPACITY,
  isRoad,
  isZone,
  TAX_REVENUE,
  MAINTENANCE_COSTS,
  BUILD_COSTS,
  BuildingCategory,
  BUILDING_SIZES,
  INITIAL_PARAMETERS,
  INFRASTRUCTURE_REQUIREMENTS,
  INFRASTRUCTURE_EFFECTS,
  DISASTER_BALANCE,
  LANDMARK_EFFECTS,
  SYNERGY_EFFECTS,
  CITY_LEVEL_MODEL,
  DEMAND_MODEL,
  GROWTH_BALANCE,
  COMFORT_MODEL,
} from "./constants";
import type { RNG } from "./rng";
import { defaultRng } from "./rng";
import { closeBusiness, createInventory, openBusiness, type Inventory } from "./inventory";
import { cutStation, emptyRail, underRail, type Rail } from "./rail";

// ゲーム設定インターフェース
export interface GameSettings {
  difficulty: "easy" | "normal" | "hard";
  mapSize: MapSize;
  disastersEnabled: boolean;
  pollutionEnabled: boolean;
  slumEnabled: boolean;
  sandbox?: boolean; // サンドボックスモード（資金∞）
}

export interface GameState {
  map: number[][];
  population: number;
  money: number;
  comfort: number;
  month: number;
  paused: boolean;
  buildMode: BuildingCategory;
  settings: GameSettings;
  gridSize: number;
  selectedInfrastructure: string;
  selectedLandmark: string;
  gameSpeed: number;
  // インフラシステム
  powerGrid: boolean[][];
  waterGrid: boolean[][];
  fireMap: number[][]; // 火災レベル（0=なし、1-10=火の強さ）
  diseaseMap: number[][]; // 病気レベル（0=なし、1-10=病気の強さ）
  pollutionMap: number[][]; // 汚染度（0-100）
  slumMap: number[][]; // スラム化レベル（0=なし、1-10=スラム化の強さ）
  // 詳細パラメータ
  securityLevel: number; // 治安度（0-100）
  safetyLevel: number; // 安全度（0-100）
  educationLevel: number; // 教育度（0-100）
  medicalLevel: number; // 医療度（0-100）
  tourismLevel: number; // 観光度（0-100）
  internationalLevel: number; // 国際化度（0-100）
  powerSupplyRate: number; // 電力供給率（％）
  waterSupplyRate: number; // 給水率（％）
  pollutionLevel: number; // 全体汚染度（0-100）
  slumRate: number; // スラム化率（0-100）
  // 需要メータ
  residentialDemand: number; // 住宅地需要（0-100）
  commercialDemand: number; // 商業地需要（0-100）
  industrialDemand: number; // 工業地需要（0-100）
  showDemandMeters: boolean; // 需要メータ表示フラグ
  // ペナルティシステム
  growthPenalty: number; // 成長速度補正係数（1.0 = 通常、0.5 = 50%低下）
  revenuePenalty: number; // 税収補正係数（1.0 = 通常）
  // Step7 UI: 月次収支パネル表示用の派生値（表示専用・money計算には影響しない）
  lastReport: { revenue: number; maintenance: number; disaster: number; net: number };
  // Step7 UI: 破産の穏当化（alert+即reset をやめ、フラグ＋一時停止に。救済はUIが行う）
  gameOver: boolean;
}

/**
 * 商店の売れ行きによる倍率。マス（y * gridSize + x）ごとに、tax は税、growth はレベルが上がる確率に掛ける。
 * 商店のほかのマスは1。
 */
export type SalesFactors = { tax: ArrayLike<number>; growth: ArrayLike<number> };

export class GameEngine {
  // 地図から再集計できる値。セーブデータに重複して持たせない。
  employment = { workers: 0, jobs: 0, commercial: 0, industrial: 0, office: 0 };
  officeDemand = DEMAND_MODEL.bootstrapDemand;
  canDevelop?: (x: number, y: number) => boolean;
  // 住宅の新築と高層化に掛ける倍率（y * gridSize + x）。未設定なら掛けない。
  housingFactors?: ArrayLike<number>;
  // その月の商店の売れ行き。未設定なら掛けない。
  salesFactors?: SalesFactors;
  // 直近の決算で、欠品のために減った税収（政策の補正前）。表示専用で、lastReport と違い保存しない。
  lostSalesTax = 0;
  // 撤去した細街路のマス（y * gridSize + x）。同じ場所に自動生成しない。
  readonly streetBlocks = new Set<number>();
  private _state: GameState;
  // Step4リバランス: 初期値を GROWTH_BALANCE.baseRate から取る（値自体は旧 0.02 のまま不変）。
  private growthRate: number = GROWTH_BALANCE.baseRate;
  private gridSize: number;
  private maintenanceMultiplier: number = 1.0;
  private disasterRateMultiplier: number = 1.0;
  private initialMoney: number = 250000; // 難易度別の初期資金。快適度の fundScore の基準に使う。
  // Step2リバランス: 火災/病気による被害費を月次で台帳化するための集計フィールド。
  // monthlyUpdate() の冒頭（updateDisasters() 呼出前）でリセットし、収支適用時に一括反映する。
  // GameState には含めない（セーブデータを汚染しない派生値のため）。
  private disasterDamage = 0;

  // --- grow() 高速化用キャッシュ（GameStateには含めない: 派生値のため） ---
  private biasMap: Float64Array | null = null;
  private boostMap: Float32Array | null = null;

  // --- dev計測用（GameStateには含めない: セーブデータを汚染しないため） ---
  private static readonly PROFILE_SAMPLE_SIZE = 60;
  private growSamples: number[] = [];
  private monthlySamples: number[] = [];

  /** 線路と路線。更新時は差し替え、直接書き換えない。保存は City が扱う。 */
  rail: Rail = emptyRail();
  /**
   * 工場と商店の在庫。読めない保存データがある間は null で、更新を止める。保存は City が扱う。
   * 地図へ直接書き込んだら createInventory で作り直す。
   */
  inventory: Inventory | null;

  // state へのアクセスは getter/setter 経由（setter はキャッシュ無効化のフックを持つ）
  get state(): GameState {
    return this._state;
  }

  set state(value: GameState) {
    this._state = value;
    this.invalidateCaches();
    this.calculatePopulation();
  }

  // state 差し替え時に再構築が必要なキャッシュを無効化する
  private invalidateCaches(): void {
    this.biasMap = null;
    this.boostMap = null;
  }

  constructor(
    settings?: GameSettings,
    private rng: RNG = defaultRng,
  ) {
    const mapSize = settings?.mapSize || "medium";
    const difficulty = settings?.difficulty || "normal";
    this.gridSize = MAP_SIZES[mapSize].gridSize;

    // 難易度に応じた初期資金・維持費・災害率を設定
    const difficultyConfig = {
      easy: { initialMoney: 350000, maintenanceMultiplier: 0.8, disasterRateMultiplier: 0.5 },
      normal: { initialMoney: 250000, maintenanceMultiplier: 1.0, disasterRateMultiplier: 1.0 },
      hard: { initialMoney: 150000, maintenanceMultiplier: 1.2, disasterRateMultiplier: 1.5 },
    };

    const config = difficultyConfig[difficulty];
    this.maintenanceMultiplier = config.maintenanceMultiplier;
    this.disasterRateMultiplier = config.disasterRateMultiplier;
    this.initialMoney = config.initialMoney;

    this._state = {
      map: Array.from({ length: this.gridSize }, () => Array(this.gridSize).fill(TileType.EMPTY)),
      population: 0,
      money: config.initialMoney,
      comfort: 50,
      month: 0,
      paused: false,
      buildMode: "road",
      gridSize: this.gridSize,
      selectedInfrastructure: "station",
      selectedLandmark: "stadium",
      gameSpeed: 1,
      powerGrid: Array.from({ length: this.gridSize }, () => Array(this.gridSize).fill(false)),
      waterGrid: Array.from({ length: this.gridSize }, () => Array(this.gridSize).fill(false)),
      fireMap: Array.from({ length: this.gridSize }, () => Array(this.gridSize).fill(0)),
      diseaseMap: Array.from({ length: this.gridSize }, () => Array(this.gridSize).fill(0)),
      pollutionMap: Array.from({ length: this.gridSize }, () => Array(this.gridSize).fill(0)),
      slumMap: Array.from({ length: this.gridSize }, () => Array(this.gridSize).fill(0)),
      securityLevel: INITIAL_PARAMETERS.securityLevel,
      safetyLevel: INITIAL_PARAMETERS.safetyLevel,
      educationLevel: INITIAL_PARAMETERS.educationLevel,
      medicalLevel: INITIAL_PARAMETERS.medicalLevel,
      tourismLevel: INITIAL_PARAMETERS.tourismLevel,
      internationalLevel: INITIAL_PARAMETERS.internationalLevel,
      powerSupplyRate: INITIAL_PARAMETERS.powerSupplyRate,
      waterSupplyRate: INITIAL_PARAMETERS.waterSupplyRate,
      pollutionLevel: 0,
      slumRate: 0,
      residentialDemand: 50,
      commercialDemand: 50,
      industrialDemand: 50,
      showDemandMeters: false,
      growthPenalty: 1.0,
      revenuePenalty: 1.0,
      lastReport: { revenue: 0, maintenance: 0, disaster: 0, net: 0 },
      gameOver: false,
      settings: settings || {
        difficulty: "normal",
        mapSize: "medium",
        disastersEnabled: false,
        pollutionEnabled: false,
        slumEnabled: false,
        sandbox: false,
      },
    };
    // 初期に中央に駅を配置
    this.placeInitialStation();
    this.inventory = createInventory(this._state.map);

    console.log(
      `🎮 Game initialized - Difficulty: ${difficulty}, Initial Money: ${config.initialMoney}, Maintenance: ${config.maintenanceMultiplier}x, Disasters: ${config.disasterRateMultiplier}x`,
    );
  }

  // 建設処理
  // 描画と同じ行優先順で敷地を復元し、隣接する同種施設を区別する。
  // 跡地に火や病気を残すと、更地に被害費がかかり、次に建てた物にも及ぶため一緒に消す。
  private clearLot(x: number, y: number): void {
    const { map, fireMap, diseaseMap, gridSize } = this.state;
    const type = map[y][x];
    const size = BUILDING_SIZES[type];
    if (!size || (size.width === 1 && size.height === 1)) {
      map[y][x] = TileType.EMPTY;
      fireMap[y][x] = diseaseMap[y][x] = 0;
      if (this.inventory) closeBusiness(this.inventory, x, y);
      return;
    }
    const covered = new Set<number>();
    for (let z = 0; z <= y; z++) {
      for (let col = 0; col < gridSize; col++) {
        if (map[z][col] !== type || covered.has(z * gridSize + col)) continue;
        const hit = col <= x && x < col + size.width && y < z + size.height;
        for (let j = z; j < z + size.height; j++) {
          for (let i = col; i < col + size.width; i++) {
            if (map[j]?.[i] !== type) continue;
            if (hit) {
              map[j][i] = TileType.EMPTY;
              fireMap[j][i] = diseaseMap[j][i] = 0;
            } else covered.add(j * gridSize + i);
          }
        }
        if (hit) {
          // 撤去と焼失の両方がここを通る。駅がなくなれば、つながる線路も失う。
          if (type === TileType.STATION) this.rail = cutStation(this.rail, { x: col, z });
          return;
        }
      }
    }
  }

  build(x: number, y: number): boolean {
    if (x < 0 || y < 0 || x >= this.gridSize || y >= this.gridSize) return false;

    const cost = this.getCost(this.state.buildMode);
    console.log("💰 Cost for", this.state.buildMode, ":", cost, "Money:", this.state.money);

    // サンドボックスモードでない場合のみ資金チェック
    if (!this.state.settings.sandbox && this.state.money < cost) {
      console.log("❌ Not enough money");
      return false;
    }

    if (this.state.buildMode === "demolish") {
      if (this.state.map[y][x] !== TileType.EMPTY) {
        const tileType = this.state.map[y][x];

        if (tileType === TileType.STATION) {
          this.boostMap = null;
        }
        if (tileType === TileType.LOCAL_ROAD) this.streetBlocks.add(y * this.gridSize + x);

        // 複数マス占有建築物の場合、全体を削除
        this.clearLot(x, y);
      }
      return true;
    }

    if (this.state.map[y][x] !== TileType.EMPTY) {
      console.log("❌ Tile not empty:", this.state.map[y][x]);
      return false;
    }

    let tileType: TileType | null = null;

    switch (this.state.buildMode) {
      case "road":
        tileType = TileType.ROAD;
        break;
      case "residential":
        tileType = TileType.RESIDENTIAL_L1;
        break;
      case "commercial":
        tileType = TileType.COMMERCIAL_L1;
        break;
      case "industrial":
        tileType = TileType.INDUSTRIAL_L1;
        break;
      case "office":
        tileType = TileType.OFFICE_L1;
        break;
      case "infrastructure":
        // 選択されたインフラストラクチャータイプに応じて設置
        switch (this.state.selectedInfrastructure) {
          case "station":
            tileType = TileType.STATION;
            break;
          case "park":
            tileType = TileType.PARK;
            break;
          case "police":
            tileType = TileType.POLICE;
            break;
          case "fire_station":
            tileType = TileType.FIRE_STATION;
            break;
          case "hospital":
            tileType = TileType.HOSPITAL;
            break;
          case "school":
            tileType = TileType.SCHOOL;
            break;
          case "power_plant":
            tileType = TileType.POWER_PLANT;
            break;
          case "water_treatment":
            tileType = TileType.WATER_TREATMENT;
            break;
          default:
            tileType = TileType.STATION;
        }
        break;
      case "landmark":
        // 選択されたランドマークタイプに応じて設置
        switch (this.state.selectedLandmark) {
          case "stadium":
            tileType = TileType.LANDMARK_STADIUM;
            break;
          case "airport":
            tileType = TileType.LANDMARK_AIRPORT;
            break;
          default:
            tileType = TileType.LANDMARK_STADIUM;
        }
        break;
    }

    if (tileType !== null) {
      // 建物のサイズを取得
      const size = BUILDING_SIZES[tileType] || { width: 1, height: 1 };

      // 建物を配置可能か確認（複数マス占有対応）
      // 注: x, y は関数冒頭で 0 <= x,y < gridSize を確認済みで dx,dy は常に 0 以上のため
      // nx,ny が負になることは実際には無い（防御的にチェックのみ追加）。
      for (let dy = 0; dy < size.height; dy++) {
        for (let dx = 0; dx < size.width; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (
            nx < 0 ||
            ny < 0 ||
            nx >= this.gridSize ||
            ny >= this.gridSize ||
            this.state.map[ny][nx] !== TileType.EMPTY
          ) {
            console.log("❌ Not enough space for", tileType);
            return false;
          }
        }
      }

      if (underRail(this.rail, tileType, x, y)) return false;

      // 建物を配置（上の確認ループで全マスの範囲内・空き地を保証済み）
      for (let dy = 0; dy < size.height; dy++) {
        for (let dx = 0; dx < size.width; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < this.gridSize && ny < this.gridSize) {
            this.state.map[ny][nx] = tileType;
          }
        }
      }

      if (tileType === TileType.STATION) {
        this.boostMap = null;
      }
      if (this.inventory) openBusiness(this.inventory, x, y, tileType);

      console.log(
        "✅ Building placed, tileType:",
        tileType,
        "size:",
        size,
        "mode:",
        this.state.buildMode,
        "infrastructure:",
        this.state.selectedInfrastructure,
        "landmark:",
        this.state.selectedLandmark,
      );
      this.state.money -= cost;
      return true;
    }

    console.log("❌ tileType is null");
    return false;
  }

  // インフラ/ランドマークの個別コストは constants.ts の BUILD_COSTS に一元化されている
  // （station/park/police/... はそのままのキー、ランドマークは `landmark_${type}` キー）。
  // 値は変更前とすべて一致することを確認済み（station:5000, park:1000, police:8000,
  // fire_station:7000, hospital:10000, school:6000, power_plant:15000, water_treatment:12000,
  // landmark_stadium:50000, landmark_airport:80000）。
  private getCost(mode: BuildingCategory): number {
    if (mode === "infrastructure") {
      // 選択されたインフラのコストを返す
      return BUILD_COSTS[this.state.selectedInfrastructure] || 5000;
    } else if (mode === "landmark") {
      // 選択されたランドマークのコストを返す
      return BUILD_COSTS[`landmark_${this.state.selectedLandmark}`] || 50000;
    }
    return BUILD_COSTS[mode] || 0;
  }

  // 都心バイアスの lookup table を構築（未構築時のみ）。grow() から参照。
  private ensureBiasMap(): Float64Array {
    const cached = this.biasMap;
    if (cached !== null) return cached;

    const map = new Float64Array(this.gridSize * this.gridSize);
    const center = this.gridSize / 2;
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        const dx = x - center;
        const dy = y - center;
        const dist = Math.sqrt(dx * dx + dy * dy);
        map[y * this.gridSize + x] = Math.max(0.3, 1 - dist / center);
      }
    }
    this.biasMap = map;
    return map;
  }

  // 隣接判定
  private hasAdjacent(x: number, y: number, condition: (tile: number) => boolean): boolean {
    const dirs = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    return dirs.some(([dx, dy]) => {
      const nx = x + dx;
      const ny = y + dy;
      return (
        nx >= 0 &&
        ny >= 0 &&
        nx < this.gridSize &&
        ny < this.gridSize &&
        condition(this.state.map[ny][nx])
      );
    });
  }

  // 駅ブーストの lookup table を構築（未構築時のみ）。grow() から参照。
  // 各 STATION タイルの ±station.growthRadius チェビシェフ矩形を station.growthMultiplier
  // で塗る（個別判定と数学的に等価）。
  private ensureBoostMap(): Float32Array {
    const cached = this.boostMap;
    if (cached !== null) return cached;

    const { growthRadius, growthMultiplier } = INFRASTRUCTURE_EFFECTS.station;
    const map = new Float32Array(this.gridSize * this.gridSize).fill(1.0);
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        if (this.state.map[y][x] === TileType.STATION) {
          const yMin = Math.max(0, y - growthRadius);
          const yMax = Math.min(this.gridSize - 1, y + growthRadius);
          const xMin = Math.max(0, x - growthRadius);
          const xMax = Math.min(this.gridSize - 1, x + growthRadius);
          for (let ny = yMin; ny <= yMax; ny++) {
            for (let nx = xMin; nx <= xMax; nx++) {
              map[ny * this.gridSize + nx] = growthMultiplier;
            }
          }
        }
      }
    }
    this.boostMap = map;
    return map;
  }

  // 需要値(0-100)を成長倍率に線形変換する（DEMAND_MODEL.neutralDemandを基準に、
  // growthMultSlopeの傾きでgrowthMultMin~growthMultMaxへクランプ）。
  // Step4リバランス: 旧来の「demand>50でboost/demand<10で0.7固定」という不感帯付き
  // 分岐（10~50の間で成長倍率が1.0に張り付く）を、demand全域で連続な線形モデルに置換した。
  private demandMult(demand: number): number {
    const { neutralDemand, growthMultSlope, growthMultMin, growthMultMax } = DEMAND_MODEL;
    const mult = 1 + (demand - neutralDemand) * growthMultSlope;
    return Math.min(growthMultMax, Math.max(growthMultMin, mult));
  }

  // 成長処理
  grow(): void {
    if (this.state.paused || this.state.gameSpeed === 0) return;

    const __growStart = performance.now();

    // gameSpeed に応じた処理回数
    const iterations = this.state.gameSpeed >= 1 ? Math.floor(this.state.gameSpeed) : 1;
    const probability = this.state.gameSpeed < 1 ? this.state.gameSpeed : 1;

    const biasMap = this.ensureBiasMap();
    const boostMap = this.ensureBoostMap();
    const demandBonus = this.demandMult(this.state.residentialDemand);
    // 求人不足で住宅需要が低い間は、住宅の自動の新築と高層化を止める（手動指定は続ける）。
    const housingOpen = this.state.residentialDemand >= DEMAND_MODEL.minHousingGrowthDemand;
    // 駅+学校+警察の三者シナジー。保存しない値なので、読み込んだ直後も働くよう、使う前に地図から求める。
    const commercialGrowthMult = this.calculateSynergyBonuses().tripleSynergy
      ? SYNERGY_EFFECTS.station_school_police.commercialGrowthMult
      : 1;

    for (let iter = 0; iter < iterations; iter++) {
      if (this.state.gameSpeed < 1 && this.rng() > probability) continue;

      for (let y = 0; y < this.gridSize; y++) {
        for (let x = 0; x < this.gridSize; x++) {
          // EMPTY かつ道路・用途地区のいずれにも隣接していないタイルは、新規建設・波及建設の
          // hasAdjacent 判定が必ず false になり、高層化も EMPTY では発火しないため、
          // 以降の全分岐が不成立。this.rng() を一切消費せずスキップ可能。
          // 新築を止めている間の空き地も同様にスキップする。
          if (
            this.state.map[y][x] === TileType.EMPTY &&
            (!housingOpen || !this.hasAdjacent(x, y, (t) => t !== TileType.EMPTY && (isRoad(t) || isZone(t))))
          ) {
            continue;
          }

          const idx = y * this.gridSize + x;
          if (this.state.map[y][x] === TileType.EMPTY && this.canDevelop && !this.canDevelop(x, y)) continue;
          const bias = biasMap[idx] * boostMap[idx];

          // ローカルペナルティを計算（電力・給水供給があるか）
          let localPenalty = this.state.growthPenalty;
          if (!this.state.powerGrid[y][x]) localPenalty *= 0.6; // 電力なし：60%に低下
          if (!this.state.waterGrid[y][x]) localPenalty *= 0.3; // 給水なし：30%に低下

          // 需要に応じたボーナス/ペナルティを適用（Step4: 線形モデルに置換）
          const tile = this.state.map[y][x];
          if (tile >= TileType.RESIDENTIAL_L1 && tile <= TileType.RESIDENTIAL_L4) {
            localPenalty *= this.demandMult(this.state.residentialDemand);
          } else if (tile >= TileType.COMMERCIAL_L1 && tile <= TileType.COMMERCIAL_L4) {
            localPenalty *= this.demandMult(this.state.commercialDemand);
          } else if (tile >= TileType.INDUSTRIAL_L1 && tile <= TileType.INDUSTRIAL_L4) {
            localPenalty *= this.demandMult(this.state.industrialDemand);
          } else if (tile >= TileType.OFFICE_L1 && tile <= TileType.OFFICE_L4) {
            localPenalty *= this.demandMult(this.officeDemand);
          }
          if (this.housingFactors && tile >= TileType.EMPTY && tile <= TileType.RESIDENTIAL_L4) {
            localPenalty *= this.housingFactors[idx];
          }

          // 新規建設（道路隣接）
          if (
            this.state.map[y][x] === TileType.EMPTY &&
            this.hasAdjacent(x, y, isRoad)
          ) {
            if (this.rng() < this.growthRate * bias * localPenalty * demandBonus) {
              this.state.map[y][x] = TileType.RESIDENTIAL_L1;
            }
          }

          // 波及建設（spilloverFactor倍）- 他の建物に隣接していても成長
          if (
            this.state.map[y][x] === TileType.EMPTY &&
            this.hasAdjacent(x, y, isZone)
          ) {
            if (
              this.rng() <
              this.growthRate * GROWTH_BALANCE.spilloverFactor * bias * localPenalty * demandBonus
            ) {
              this.state.map[y][x] = TileType.RESIDENTIAL_L1;
            }
          }

          // 高層化（最大Lv4）- 住宅のみ
          if (
            housingOpen &&
            this.state.map[y][x] >= TileType.RESIDENTIAL_L1 &&
            this.state.map[y][x] < TileType.RESIDENTIAL_L4
          ) {
            if (this.rng() < this.growthRate * GROWTH_BALANCE.upgradeFactor * bias * localPenalty) {
              this.state.map[y][x]++;
            }
          }

          // 商業地の高層化
          // Step3リバランス: 駅+学校+警察の三者シナジー成立時、commercialGrowthMult(1.2)を
          // 乗算して商業高層化確率をブースト（住宅・工業には掛けない）。
          if (
            this.state.map[y][x] >= TileType.COMMERCIAL_L1 &&
            this.state.map[y][x] < TileType.COMMERCIAL_L4
          ) {
            if (
              this.rng() <
              this.growthRate *
                GROWTH_BALANCE.upgradeFactor *
                bias *
                localPenalty *
                commercialGrowthMult *
                (this.salesFactors?.growth[idx] ?? 1)
            ) {
              this.state.map[y][x]++;
            }
          }

          // 工業・業務は指定済みの地区だけが高層化する。
          if (
            (tile >= TileType.INDUSTRIAL_L1 && tile < TileType.INDUSTRIAL_L4) ||
            (tile >= TileType.OFFICE_L1 && tile < TileType.OFFICE_L4)
          ) {
            if (this.rng() < this.growthRate * GROWTH_BALANCE.upgradeFactor * bias * localPenalty) {
              this.state.map[y][x]++;
            }
          }
        }
      }
    }

    this.recordSample(this.growSamples, performance.now() - __growStart);
  }

  // 初期の中央駅を 2x2（STATION の建物サイズ）で配置する。
  // 1タイルだけ置くと countBuildings() で round(1/4)=0 棟と数えられ、
  // 維持費・駅系の効果/シナジー計算から漏れてしまうため、正規の 2x2 で配置する。
  private placeInitialStation(): void {
    const c = Math.floor(this.gridSize / 2);
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        this.state.map[c + dy][c + dx] = TileType.STATION;
      }
    }
  }

  // タイル種別ごとの「建物数」を数える。
  // 多マス建物（駅・公園・警察・消防・病院・学校・ランドマーク等）は
  // 占有タイル数を BUILDING_SIZES の面積（width×height、未定義は1x1）で割り、
  // Math.round で建物数に丸める。
  // 例: 2x2の病院が3棟建っていれば12タイル → round(12/4) = 3棟。
  // 火災等で一部タイルが焼失した多マス建物にも丸めで寛容に対応する
  // （火災ロジック自体はこのStepでは変更しない）。
  countBuildings(): Map<number, number> {
    const tileCounts = new Map<number, number>();
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        const tile = this.state.map[y][x];
        if (tile === TileType.EMPTY) continue;
        tileCounts.set(tile, (tileCounts.get(tile) || 0) + 1);
      }
    }

    const buildingCounts = new Map<number, number>();
    for (const [tile, tileCount] of tileCounts) {
      const size = BUILDING_SIZES[tile];
      const area = size ? size.width * size.height : 1;
      buildingCounts.set(tile, Math.round(tileCount / area));
    }
    return buildingCounts;
  }

  // 月次更新（税収・維持費）
  monthlyUpdate(): void {
    if (this.state.paused) return;

    const __monthlyStart = performance.now();

    // インフラシステム更新
    this.updateInfrastructure();

    // Step2リバランス: 災害被害費の台帳をリセット（updateDisasters() 呼出前）。
    // 月中の被害はここから収支適用までのあいだ this.disasterDamage に積算され、
    // 月末の収支反映時に一括で差し引かれる。
    this.disasterDamage = 0;

    // 災害処理
    this.updateDisasters();

    // 当月の建設や災害を反映した人口で公共施設の必要数を決める。
    this.calculatePopulation();

    // インフラ効果計算（詳細パラメータ更新）
    this.updateInfrastructureEffects();

    // インフラ不足ペナルティ計算
    this.calculatePenalties();

    // 快適度を計算
    this.calculateComfort();

    let baseTax = 0;
    let maintenance = 0;

    // Step1リバランス: タイル単位ではなく「建物単位」で税収・維持費を計上する
    // （多マス建物がタイル数倍で課金/課税されるのを防ぐ）。
    const buildingCounts = this.countBuildings();
    let commercialBaseTax = 0; // 商業タイルの基礎税収（観光/ランドマークボーナスの基準）
    for (const [tile, count] of buildingCounts) {
      const tax = (TAX_REVENUE[tile] || 0) * count;
      baseTax += tax;
      maintenance += (MAINTENANCE_COSTS[tile] || 0) * count;
      if (tile >= TileType.COMMERCIAL_L1 && tile <= TileType.COMMERCIAL_L4) {
        commercialBaseTax += tax;
      }
    }

    // Step7: 観光度/国際化度は「商業税収のみ」を押し上げる（合計で最大+100%）。
    // 旧実装は住宅・工業を含む全税収に最大+200%かかり強すぎた。
    const tourismMult = Math.min(
      1.0,
      (this.state.tourismLevel + this.state.internationalLevel) *
        LANDMARK_EFFECTS.tourismRevenueSlope,
    );
    // rates は店のマスごとの供給率。渡さなければ、すべての店の供給率を1とした税収になる。
    // 先に掛けず、減った分を後から引く。欠品がなければ引く額が0になり、端数まで同じ値になる。
    const settle = (rates?: ArrayLike<number>): number => {
      const unsold = rates ? this.calculateUnsoldTax(rates) : 0;
      // ペナルティを税収に適用
      let total = (baseTax - unsold) * this.state.revenuePenalty;
      // 教育度が高いと税収ボーナス（educationLevel >= 60 で +15%、さらに高いほどボーナス）
      if (this.state.educationLevel >= 60) {
        const educationBonus = 0.15 + (this.state.educationLevel - 60) * 0.0025; // 最大 +15% + (40 * 0.0025) = +16%
        total *= 1 + educationBonus;
      }
      total += (commercialBaseTax - unsold) * tourismMult;
      // Step7: ランドマーク近接ボーナス（圏内の商業タイル税収を倍率で押し上げた分）。
      return total + this.calculateLandmarkCommercialBonus(rates);
    };
    const revenue = settle(this.salesFactors?.tax);
    this.lostSalesTax = settle() - revenue;

    // サンドボックスモードでない場合のみ維持費を適用
    // Step2リバランス: 火災/病気による被害費（disasterDamage）も収支適用時に一括で
    // 差し引く（サンドボックスモードでも被害費を引く現行挙動は踏襲）。
    if (!this.state.settings.sandbox) {
      // 難易度に応じた維持費倍率を適用
      maintenance *= this.maintenanceMultiplier;
      this.state.money += revenue - maintenance - this.disasterDamage;
    } else {
      // サンドボックスモード：税収のみ加算、維持費なし（被害費は引く）
      this.state.money += revenue - this.disasterDamage;
    }

    // Step7 UI: 収支パネル表示用の派生値を書き出す（表示専用・money計算には影響しない）
    const appliedMaintenance = this.state.settings.sandbox ? 0 : maintenance; // 非sandboxでは *= multiplier 済み
    this.state.lastReport = {
      revenue,
      maintenance: appliedMaintenance,
      disaster: this.disasterDamage,
      net: revenue - appliedMaintenance - this.disasterDamage,
    };

    this.state.month++;

    // 破産判定（サンドボックスモードでは破産しない）。
    // Step7 UI: alert+即reset をやめ、フラグ＋一時停止に。救済（やり直す/ロード/サンドボックス続行）はUIが行う。
    if (!this.state.settings.sandbox && !this.state.gameOver && this.state.money < 0) {
      this.state.gameOver = true;
      this.state.paused = true;
    }

    this.recordSample(this.monthlySamples, performance.now() - __monthlyStart);
  }

  // dev計測用: サンプルをリングバッファ的に保持（直近 PROFILE_SAMPLE_SIZE 件）
  private recordSample(samples: number[], value: number): void {
    samples.push(value);
    if (samples.length > GameEngine.PROFILE_SAMPLE_SIZE) {
      samples.shift();
    }
  }

  // dev計測用: grow()/monthlyUpdate() の直近実行時間の平均(ms)を返す
  getProfile(): { growMs: number; monthlyMs: number } {
    const average = (samples: number[]): number =>
      samples.length === 0 ? 0 : samples.reduce((sum, v) => sum + v, 0) / samples.length;
    return {
      growMs: average(this.growSamples),
      monthlyMs: average(this.monthlySamples),
    };
  }

  // インフラ効果の計算・反映
  // Step3リバランス: 治安/安全/教育/医療/観光/国際化の各レベルを
  // 「カバー率(count/required)→目標値(target)→毎月 smoothing 割合だけ target に平滑追従」
  // というモデルに全面書き換えした（旧: 効果範囲内で加算し続けて100に張り付くモデル）。
  private updateInfrastructureEffects(): void {
    // 供給率計算（電力・給水の実カバー率。旧・人口スケーリング処理による deficit の
    // 二重掛けはStep3で当該処理を削除して解消したため、ここで計算した値をそのまま採用する）
    this.calculateSupplyRates();

    const buildingCounts = this.countBuildings();
    const policeCount = buildingCounts.get(TileType.POLICE) || 0;
    const fireCount = buildingCounts.get(TileType.FIRE_STATION) || 0;
    const schoolCount = buildingCounts.get(TileType.SCHOOL) || 0;
    const hospitalCount = buildingCounts.get(TileType.HOSPITAL) || 0;
    const stadiumCount = buildingCounts.get(TileType.LANDMARK_STADIUM) || 0;
    const airportCount = buildingCounts.get(TileType.LANDMARK_AIRPORT) || 0;

    const requiredPolice = this.requiredUnits("police");
    const requiredFire = this.requiredUnits("fire_station");
    const requiredSchool = this.requiredUnits("school");
    const requiredHospital = this.requiredUnits("hospital");

    // シナジー成立フラグ・加算量を先に算出してから target に反映する
    // （三者シナジーは grow() が商業高層化確率に使う）
    const synergy = this.calculateSynergyBonuses();

    const securityTarget = this.calculateLevelTarget(
      policeCount,
      requiredPolice,
      synergy.securityBonus,
    );
    const safetyTarget = this.calculateLevelTarget(fireCount, requiredFire, 0);
    const educationTarget = this.calculateLevelTarget(
      schoolCount,
      requiredSchool,
      synergy.educationBonus,
    );
    const medicalTarget = this.calculateLevelTarget(
      hospitalCount,
      requiredHospital,
      synergy.medicalBonus,
    );

    this.state.securityLevel = this.smoothToward(this.state.securityLevel, securityTarget);
    this.state.safetyLevel = this.smoothToward(this.state.safetyLevel, safetyTarget);
    this.state.educationLevel = this.smoothToward(this.state.educationLevel, educationTarget);
    this.state.medicalLevel = this.smoothToward(this.state.medicalLevel, medicalTarget);

    // 観光度/国際化度（必要数なし・施設数ベースの目標値に平滑追従）
    const tourismTarget = Math.min(
      100,
      LANDMARK_EFFECTS.stadium.tourismPerBuilding * stadiumCount +
        LANDMARK_EFFECTS.airport.tourismPerBuilding * airportCount,
    );
    const internationalTarget = Math.min(
      100,
      LANDMARK_EFFECTS.airport.internationalPerBuilding * airportCount,
    );
    this.state.tourismLevel = this.smoothToward(this.state.tourismLevel, tourismTarget);
    this.state.internationalLevel = this.smoothToward(
      this.state.internationalLevel,
      internationalTarget,
    );

  }

  // 人口に対する必要棟数（INFRASTRUCTURE_REQUIREMENTS より）
  private requiredUnits(kind: keyof typeof INFRASTRUCTURE_REQUIREMENTS): number {
    const req = INFRASTRUCTURE_REQUIREMENTS[kind];
    return Math.max(req.base, Math.ceil(this.state.population / req.populationPerUnit));
  }

  // カバー率(count/required)から目標レベルを算出する（CITY_LEVEL_MODEL参照）。
  // ratio=0→baseLevel, ratio=1→fullLevel, ratio>=overProvisionRatio→overProvisionMax
  // の3点をつなぐ区分線形。synergyBonus はシナジー加算分（synergyCapで上限）。
  private calculateLevelTarget(count: number, required: number, synergyBonus: number): number {
    const { baseLevel, fullLevel, overProvisionMax, overProvisionRatio, synergyCap } =
      CITY_LEVEL_MODEL;
    const ratio = required > 0 ? count / required : 0;

    let target = baseLevel + (fullLevel - baseLevel) * Math.min(1, ratio);
    const overRatio =
      Math.max(0, Math.min(ratio, overProvisionRatio) - 1) / (overProvisionRatio - 1);
    target += (overProvisionMax - fullLevel) * overRatio;

    return Math.min(synergyCap, target + synergyBonus);
  }

  // 現在値から目標値へ smoothing の割合だけ平滑追従させる（0-100にクランプ）
  private smoothToward(current: number, target: number): number {
    const next = current + (target - current) * CITY_LEVEL_MODEL.smoothing;
    return Math.min(100, Math.max(0, next));
  }

  // 供給率計算
  private calculateSupplyRates(): void {
    let powerSupplied = 0;
    let waterSupplied = 0;
    let totalBuildings = 0;

    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        const tile = this.state.map[y][x];

        // インフラ以外の建物をカウント
        if (tile !== TileType.EMPTY && tile < 0) continue;
        if (tile > 0) {
          totalBuildings++;

          // 電力供給チェック
          if (this.state.powerGrid[y][x]) powerSupplied++;
          // 給水チェック
          if (this.state.waterGrid[y][x]) waterSupplied++;
        }
      }
    }

    this.state.powerSupplyRate = totalBuildings > 0 ? (powerSupplied / totalBuildings) * 100 : 0;
    this.state.waterSupplyRate = totalBuildings > 0 ? (waterSupplied / totalBuildings) * 100 : 0;
  }

  // 人口と求人を一度の走査で集計し、共通の値から需要も更新する。
  calculatePopulation(): number {
    let resPop = 0;
    let comPop = 0;
    let indPop = 0;
    let office = 0;

    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        const tile = this.state.map[y][x];
        if (tile >= TileType.RESIDENTIAL_L1 && tile <= TileType.RESIDENTIAL_L4) {
          resPop += POPULATION_TABLE[tile] || 0;
        } else if (tile >= TileType.COMMERCIAL_L1 && tile <= TileType.COMMERCIAL_L4) {
          comPop += JOB_CAPACITY[tile] || 0;
        } else if (tile >= TileType.INDUSTRIAL_L1 && tile <= TileType.INDUSTRIAL_L4) {
          indPop += JOB_CAPACITY[tile] || 0;
        } else if (tile >= TileType.OFFICE_L1 && tile <= TileType.OFFICE_L4) {
          office += JOB_CAPACITY[tile] || 0;
        }
      }
    }

    this.state.population = resPop;
    const jobs = comPop + indPop + office;
    const workers = DEMAND_MODEL.employmentRate * resPop;
    this.employment = { workers, jobs, commercial: comPop, industrial: indPop, office };
    this.calculateDemands();
    return resPop;
  }

  private calculateDemands(): void {
    const { neutralDemand, bootstrapDemand } = DEMAND_MODEL;
    const { workers, jobs, commercial, industrial } = this.employment;

    // 住宅も雇用も0の起点状態: 何を建ててもよい高需要（bootstrapDemand）を全ゾーンに与える
    if (workers === 0 && jobs === 0) {
      this.state.residentialDemand = bootstrapDemand;
      this.state.commercialDemand = bootstrapDemand;
      this.state.industrialDemand = bootstrapDemand;
      this.officeDemand = bootstrapDemand;
      return;
    }

    const clamp = (v: number): number => Math.min(100, Math.max(0, v));

    const residentialDemand = clamp(Math.round((neutralDemand * jobs) / Math.max(1, workers)));
    const businessDemand = clamp(Math.round((neutralDemand * workers) / Math.max(1, jobs)));
    // 業務は市全体の求人不足に連動。商工の偏り補正には業務を混ぜない。
    this.officeDemand = businessDemand;
    const sectors = commercial + industrial;
    const comShare = sectors > 0 ? commercial / sectors : 0.5;
    const indShare = sectors > 0 ? industrial / sectors : 0.5;
    const commercialDemand = clamp(Math.round(businessDemand * 2 * (1 - comShare)));
    const industrialDemand = clamp(Math.round(businessDemand * 2 * (1 - indShare)));

    this.state.residentialDemand = residentialDemand;
    this.state.commercialDemand = commercialDemand;
    this.state.industrialDemand = industrialDemand;
  }

  // Step3リバランス: シナジー成立判定（ブール型・ペアごとの重複加算はしない）。
  // updateInfrastructureEffects() の target 計算に加算する量を先にまとめて返す。
  // station+school+police の三者シナジーは security/education/medical には加算せず、
  // tripleSynergy フラグとして返し、grow() で commercialGrowthMult に反映する。
  private calculateSynergyBonuses(): {
    securityBonus: number;
    educationBonus: number;
    medicalBonus: number;
    tripleSynergy: boolean;
  } {
    // 施設の位置を取得（存在判定のみに使うのでタイル単位の走査でよい）
    const facilities: {
      police: { x: number; y: number }[];
      school: { x: number; y: number }[];
      hospital: { x: number; y: number }[];
      station: { x: number; y: number }[];
    } = { police: [], school: [], hospital: [], station: [] };

    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        const tile = this.state.map[y][x];
        if (tile === TileType.POLICE) facilities.police.push({ x, y });
        if (tile === TileType.SCHOOL) facilities.school.push({ x, y });
        if (tile === TileType.HOSPITAL) facilities.hospital.push({ x, y });
        if (tile === TileType.STATION) facilities.station.push({ x, y });
      }
    }

    const manhattan = (a: { x: number; y: number }, b: { x: number; y: number }): number =>
      Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

    let securityBonus = 0;
    let educationBonus = 0;
    let medicalBonus = 0;

    // シナジー1: 警察+学校が距離threshold以内に1組でも存在
    const policeSchoolThreshold = SYNERGY_EFFECTS.police_school.distanceThreshold;
    const policeSchool = facilities.police.some((p) =>
      facilities.school.some((s) => manhattan(p, s) <= policeSchoolThreshold),
    );
    if (policeSchool) {
      securityBonus += SYNERGY_EFFECTS.police_school.securityBoost;
      educationBonus += SYNERGY_EFFECTS.police_school.educationBoost;
    }

    // シナジー2: 学校+病院が距離threshold以内に1組でも存在
    const schoolHospitalThreshold = SYNERGY_EFFECTS.school_hospital.distanceThreshold;
    const schoolHospital = facilities.school.some((s) =>
      facilities.hospital.some((h) => manhattan(s, h) <= schoolHospitalThreshold),
    );
    if (schoolHospital) {
      educationBonus += SYNERGY_EFFECTS.school_hospital.educationBoost;
      medicalBonus += SYNERGY_EFFECTS.school_hospital.medicalBoost;
    }

    // シナジー3: 駅+学校+警察の3種が距離threshold以内に揃って存在
    const tripleThreshold = SYNERGY_EFFECTS.station_school_police.distanceThreshold;
    const tripleSynergy = facilities.station.some(
      (st) =>
        facilities.school.some((s) => manhattan(st, s) <= tripleThreshold) &&
        facilities.police.some((p) => manhattan(st, p) <= tripleThreshold),
    );

    return { securityBonus, educationBonus, medicalBonus, tripleSynergy };
  }

  /** 決算のときに商業地であるマスの、欠品した割合の分の基礎税収。 */
  private calculateUnsoldTax(rates: ArrayLike<number>): number {
    let unsold = 0;
    this.state.map.forEach((row, y) =>
      row.forEach((tile, x) => {
        if (tile >= TileType.COMMERCIAL_L1 && tile <= TileType.COMMERCIAL_L4)
          unsold += TAX_REVENUE[tile] * (1 - rates[y * this.gridSize + x]);
      }),
    );
    return unsold;
  }

  // ランドマーク商業ボーナス計算
  // Step7: ランドマーク近接ボーナス。スタジアム/空港の効果半径内にある商業タイルの
  // 税収を倍率で押し上げた「増分」（(倍率-1)×タイル税収 の合計）を返す。
  // スタジアム圏内 ×1.5 / 空港圏内 ×1.8 / 両方圏内 ×2.0（上限）。
  // 旧実装はレベル別の絶対額（L4で+5000等＝基礎税収の十数倍）で壊れた収入源だった。
  // rates を渡すと、店ごとの供給率を掛けた税額から求める。
  private calculateLandmarkCommercialBonus(rates?: ArrayLike<number>): number {
    const stadiums: { x: number; y: number }[] = [];
    const airports: { x: number; y: number }[] = [];
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        const tile = this.state.map[y][x];
        if (tile === TileType.LANDMARK_STADIUM) stadiums.push({ x, y });
        if (tile === TileType.LANDMARK_AIRPORT) airports.push({ x, y });
      }
    }
    if (stadiums.length === 0 && airports.length === 0) return 0;

    const stadiumRadius = LANDMARK_EFFECTS.stadium.bonusRadius;
    const airportRadius = LANDMARK_EFFECTS.airport.bonusRadius;

    let bonus = 0;
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        const tile = this.state.map[y][x];
        if (tile < TileType.COMMERCIAL_L1 || tile > TileType.COMMERCIAL_L4) continue;

        const inStadium = stadiums.some(
          (s) => Math.abs(x - s.x) + Math.abs(y - s.y) <= stadiumRadius,
        );
        const inAirport = airports.some(
          (a) => Math.abs(x - a.x) + Math.abs(y - a.y) <= airportRadius,
        );

        let mult = 1;
        if (inStadium && inAirport) mult = LANDMARK_EFFECTS.bothMultiplier;
        else if (inAirport) mult = LANDMARK_EFFECTS.airport.bonusMultiplier;
        else if (inStadium) mult = LANDMARK_EFFECTS.stadium.bonusMultiplier;

        if (mult > 1) {
          bonus +=
            (TAX_REVENUE[tile] || 0) * (rates?.[y * this.gridSize + x] ?? 1) * (mult - 1);
        }
      }
    }
    return bonus;
  }

  // インフラ不足ペナルティ計算
  private calculatePenalties(): void {
    let growthPenalty = 1.0;
    let revenuePenalty = 1.0;

    // 電力供給不足ペナルティ
    if (this.state.powerSupplyRate < 50) {
      const shortage = (50 - this.state.powerSupplyRate) / 50; // 0～1
      growthPenalty *= Math.max(0.6, 1 - shortage * 0.4); // 最大40%低下
      revenuePenalty *= Math.max(0.8, 1 - shortage * 0.2); // 最大20%低下
    }

    // 給水不足ペナルティ
    if (this.state.waterSupplyRate < 50) {
      const shortage = (50 - this.state.waterSupplyRate) / 50;
      growthPenalty *= Math.max(0.3, 1 - shortage * 0.7); // 最大70%低下
      revenuePenalty *= Math.max(0.7, 1 - shortage * 0.3); // 最大30%低下
      // Step6: 「給水なしで病気3倍」は updateDiseases の発生確率 ×noWaterMultiplier に移設。
      // ここでの diseaseMap ×1.2 増幅（意味論が発生率でなくレベルで README と不一致）は廃止した。
    }

    // 治安度不足ペナルティ（住宅成長）
    if (this.state.securityLevel < 40) {
      const deficit = (40 - this.state.securityLevel) / 40;
      growthPenalty *= Math.max(0.5, 1 - deficit * 0.5); // 最大50%低下
    }

    // 安全度不足ペナルティ（火災増加）
    if (this.state.safetyLevel < 40) {
      const deficit = (40 - this.state.safetyLevel) / 40;
      // 火災発生確率をdeficitに応じて増加（最大2倍）
      for (let y = 0; y < this.gridSize; y++) {
        for (let x = 0; x < this.gridSize; x++) {
          if (this.state.fireMap[y][x] > 0) {
            this.state.fireMap[y][x] = Math.min(10, this.state.fireMap[y][x] * (1 + deficit));
          }
        }
      }
    }

    // 教育度不足ペナルティ（商業成長）
    if (this.state.educationLevel < 40) {
      const deficit = (40 - this.state.educationLevel) / 40;
      growthPenalty *= Math.max(0.6, 1 - deficit * 0.4); // 最大40%低下
      revenuePenalty *= Math.max(0.85, 1 - deficit * 0.15); // 最大15%低下
    }

    // 医療度不足ペナルティ（病気増加、人口流出）
    if (this.state.medicalLevel < 40) {
      const deficit = (40 - this.state.medicalLevel) / 40;
      // 病気発生倍率がdeficitに応じて増加（最大1.5倍）
      for (let y = 0; y < this.gridSize; y++) {
        for (let x = 0; x < this.gridSize; x++) {
          if (this.state.diseaseMap[y][x] > 0) {
            this.state.diseaseMap[y][x] = Math.min(
              10,
              this.state.diseaseMap[y][x] * (1 + deficit * 0.5),
            );
          }
        }
      }
      // （旧・快適度への直接減算は calculateComfort の service/汚染乗算に一本化したため削除）
    }

    // Step6: スラム化率に応じた成長ペナルティ（最大 -50%）。
    if (this.state.slumRate > 0) {
      growthPenalty *= Math.max(0.5, 1 - this.state.slumRate / 200);
    }

    this.state.growthPenalty = growthPenalty;
    this.state.revenuePenalty = revenuePenalty;
  }

  // 快適度計算
  // 快適度を純粋関数として算出する（唯一の算出元）。
  // monthlyUpdate 内で pollution/slum 計算の後に呼ばれ、緑地/交通/密度/資金/サービスの
  // 重み付き合成に、汚染・スラムの乗算ペナルティを掛けて求める。
  // （以前は updatePollution/updateSlums/calculatePenalties に comfort *= が散在していたが、
  //  それらは本メソッドの再計算で毎回上書きされ全て無効だった。Step5でここに一本化した。）
  calculateComfort(): number {
    const {
      weights,
      parkCoverRadius,
      stationCoverRadius,
      densityComfortCap,
      densitySlope,
      maxResidentsPerHouseTile,
      pollutionPenaltyMax,
      slumPenaltyMax,
    } = COMFORT_MODEL;

    // 公園・駅のカバー範囲（±radius チェビシェフ矩形）を bool グリッドにスタンプ
    const parkCovered = this.stampCoverage(TileType.PARK, parkCoverRadius);
    const stationCovered = this.stampCoverage(TileType.STATION, stationCoverRadius);

    let zoneTiles = 0;
    let houseTiles = 0;
    let parkCoveredZones = 0;
    let stationCoveredZones = 0;
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        const tile = this.state.map[y][x];
        if (isZone(tile)) {
          zoneTiles++;
          const idx = y * this.gridSize + x;
          if (parkCovered[idx]) parkCoveredZones++;
          if (stationCovered[idx]) stationCoveredZones++;
          if (tile >= TileType.RESIDENTIAL_L1 && tile <= TileType.RESIDENTIAL_L4) houseTiles++;
        }
      }
    }

    // 緑地（公園カバー率）・交通（駅カバー率）: ゾーンタイルが無ければ中立50
    const greenScore = zoneTiles > 0 ? (parkCoveredZones / zoneTiles) * 100 : 50;
    const transportScore = zoneTiles > 0 ? (stationCoveredZones / zoneTiles) * 100 : 50;

    // 密度: 住宅の平均充足率 u（最適帯 <=cap は満点、過密のみ減点）。住宅無しは中立50
    let densityScore = 50;
    if (houseTiles > 0) {
      const u = this.state.population / (maxResidentsPerHouseTile * houseTiles);
      densityScore =
        u <= densityComfortCap ? 100 : Math.max(0, 100 - (u - densityComfortCap) * densitySlope);
    }

    // 資金
    const fundScore = Math.min(100, Math.max(0, (this.state.money / this.initialMoney) * 50));

    // サービス（治安/安全/教育/医療の平均）
    const serviceScore =
      (this.state.securityLevel +
        this.state.safetyLevel +
        this.state.educationLevel +
        this.state.medicalLevel) /
      4;

    const base =
      greenScore * weights.green +
      transportScore * weights.transport +
      densityScore * weights.density +
      fundScore * weights.fund +
      serviceScore * weights.service;

    const pollutionMult = 1 - pollutionPenaltyMax * (this.state.pollutionLevel / 100);
    const slumMult = 1 - slumPenaltyMax * (this.state.slumRate / 100);

    this.state.comfort = Math.round(Math.max(0, Math.min(100, base * pollutionMult * slumMult)));
    return this.state.comfort;
  }

  // 指定タイル種別の各タイルを中心に ±radius（チェビシェフ）の矩形を被覆済みとして
  // マークした bool グリッド（フラット）を返す。快適度の公園/駅カバー率算出に使う。
  private stampCoverage(type: TileType, radius: number): Uint8Array {
    const covered = new Uint8Array(this.gridSize * this.gridSize);
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        if (this.state.map[y][x] !== type) continue;
        const yMin = Math.max(0, y - radius);
        const yMax = Math.min(this.gridSize - 1, y + radius);
        const xMin = Math.max(0, x - radius);
        const xMax = Math.min(this.gridSize - 1, x + radius);
        for (let ny = yMin; ny <= yMax; ny++) {
          for (let nx = xMin; nx <= xMax; nx++) {
            covered[ny * this.gridSize + nx] = 1;
          }
        }
      }
    }
    return covered;
  }

  // リセット
  reset(): void {
    const difficultyConfig = {
      easy: 350000,
      normal: 250000,
      hard: 150000,
    };
    const initialMoney = difficultyConfig[this.state.settings.difficulty] ?? 250000;
    this.initialMoney = initialMoney;
    this.state = {
      map: Array.from({ length: this.gridSize }, () => Array(this.gridSize).fill(TileType.EMPTY)),
      population: 0,
      money: initialMoney,
      comfort: 50,
      month: 0,
      paused: false,
      buildMode: "road",
      gridSize: this.gridSize,
      selectedInfrastructure: "station",
      selectedLandmark: "stadium",
      gameSpeed: 1,
      powerGrid: Array.from({ length: this.gridSize }, () => Array(this.gridSize).fill(false)),
      waterGrid: Array.from({ length: this.gridSize }, () => Array(this.gridSize).fill(false)),
      fireMap: Array.from({ length: this.gridSize }, () => Array(this.gridSize).fill(0)),
      diseaseMap: Array.from({ length: this.gridSize }, () => Array(this.gridSize).fill(0)),
      pollutionMap: Array.from({ length: this.gridSize }, () => Array(this.gridSize).fill(0)),
      slumMap: Array.from({ length: this.gridSize }, () => Array(this.gridSize).fill(0)),
      securityLevel: INITIAL_PARAMETERS.securityLevel,
      safetyLevel: INITIAL_PARAMETERS.safetyLevel,
      educationLevel: INITIAL_PARAMETERS.educationLevel,
      medicalLevel: INITIAL_PARAMETERS.medicalLevel,
      tourismLevel: INITIAL_PARAMETERS.tourismLevel,
      internationalLevel: INITIAL_PARAMETERS.internationalLevel,
      powerSupplyRate: INITIAL_PARAMETERS.powerSupplyRate,
      waterSupplyRate: INITIAL_PARAMETERS.waterSupplyRate,
      pollutionLevel: 0,
      slumRate: 0,
      residentialDemand: 50,
      commercialDemand: 50,
      industrialDemand: 50,
      showDemandMeters: false,
      growthPenalty: 1.0,
      revenuePenalty: 1.0,
      lastReport: { revenue: 0, maintenance: 0, disaster: 0, net: 0 },
      gameOver: false,
      settings: this.state.settings,
    };
    this.placeInitialStation();
    this.inventory = createInventory(this.state.map);
  }

  // 速度設定
  setGrowthRate(rate: number): void {
    this.growthRate = rate;
  }

  // インフラストラクチャシステム更新
  updateInfrastructure(): void {
    // 電力グリッド再計算
    this.updatePowerGrid();
    // 水道グリッド再計算
    this.updateWaterGrid();
  }

  private updatePowerGrid(): void {
    // 全ての電力グリッドをリセット
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        this.state.powerGrid[y][x] = false;
      }
    }

    // 発電所から半径20マス以内に電力供給
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        if (this.state.map[y][x] === TileType.POWER_PLANT) {
          this.spreadPower(x, y, 20);
        }
      }
    }
  }

  private spreadPower(cx: number, cy: number, radius: number): void {
    const yMin = Math.max(0, cy - radius);
    const yMax = Math.min(this.gridSize - 1, cy + radius);
    const xMin = Math.max(0, cx - radius);
    const xMax = Math.min(this.gridSize - 1, cx + radius);
    for (let y = yMin; y <= yMax; y++) {
      for (let x = xMin; x <= xMax; x++) {
        const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2);
        if (dist <= radius) {
          this.state.powerGrid[y][x] = true;
        }
      }
    }
  }

  private updateWaterGrid(): void {
    // 全ての水道グリッドをリセット
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        this.state.waterGrid[y][x] = false;
      }
    }

    // 水処理施設から半径15マス以内に供給
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        if (this.state.map[y][x] === TileType.WATER_TREATMENT) {
          this.spreadWater(x, y, 15);
        }
      }
    }
  }

  private spreadWater(cx: number, cy: number, radius: number): void {
    const yMin = Math.max(0, cy - radius);
    const yMax = Math.min(this.gridSize - 1, cy + radius);
    const xMin = Math.max(0, cx - radius);
    const xMax = Math.min(this.gridSize - 1, cx + radius);
    for (let y = yMin; y <= yMax; y++) {
      for (let x = xMin; x <= xMax; x++) {
        const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2);
        if (dist <= radius) {
          this.state.waterGrid[y][x] = true;
        }
      }
    }
  }

  // 災害処理（毎月実行）
  updateDisasters(): void {
    if (!this.state.settings.disastersEnabled) return;

    // 火災発生
    this.updateFires();
    // 病気発生
    this.updateDiseases();
    // 公害システム
    if (this.state.settings.pollutionEnabled) {
      this.updatePollution();
    }
    // スラム化システム
    if (this.state.settings.slumEnabled) {
      this.updateSlums();
    }
  }

  private updatePollution(): void {
    // 工業地から汚染が発生
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        const tile = this.state.map[y][x];
        // 工業地レベルに応じた汚染（工業地タイル内のみ）
        if (tile >= TileType.INDUSTRIAL_L1 && tile <= TileType.INDUSTRIAL_L4) {
          const level = tile - TileType.INDUSTRIAL_L1 + 1;
          // バランス調整：汚染度を段階的に設定（拡散なし）
          this.state.pollutionMap[y][x] = level * 20; // L1: 20, L2: 40, L3: 60, L4: 80
        } else {
          // 工業地以外は自然に汚染が減少
          this.state.pollutionMap[y][x] = Math.max(0, this.state.pollutionMap[y][x] - 2);
        }
      }
    }

    // 全体汚染度を計算
    const totalCells = this.gridSize * this.gridSize;
    const pollutedCells = this.state.pollutionMap.flat().filter((p) => p > 0).length;
    this.state.pollutionLevel = Math.round((pollutedCells / totalCells) * 100);

    // 快適度への汚染ペナルティは calculateComfort() の pollutionMult に一本化した
    // （pollutionLevel を算出するここでは comfort を直接いじらない）。
  }

  private updateSlums(): void {
    // 低快適度の住宅地がスラム化
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        const tile = this.state.map[y][x];
        if (tile >= TileType.RESIDENTIAL_L1 && tile <= TileType.RESIDENTIAL_L4) {
          // 周辺のスラム化度と汚染度を確認
          let localSlum = 0;
          let localPollution = 0;
          let localSecurity = this.state.securityLevel;

          for (let yy = -5; yy <= 5; yy++) {
            for (let xx = -5; xx <= 5; xx++) {
              const nx = x + xx;
              const ny = y + yy;
              if (nx >= 0 && ny >= 0 && nx < this.gridSize && ny < this.gridSize) {
                localSlum += this.state.slumMap[ny][nx];
                localPollution += this.state.pollutionMap[ny][nx];
              }
            }
          }
          localSlum /= 121;
          localPollution /= 121;

          // Step6再設計: スラム化条件（汚染と治安の悪さの平均 × 近隣スラム）。
          // 旧 baseChance 0.01 は毎月の減衰 -0.5 に負けスラムが実質発生しなかったため 0.15 に。
          // gameSpeed 乗算は Step2 で削除済み（固定タイムステップで月次頻度が速度比例のため）。
          const sb = DISASTER_BALANCE.slum;
          const slumChance =
            sb.baseChance *
            (0.5 * (localPollution / 100) + 0.5 * (1 - localSecurity / 100)) *
            (1 + localSlum / 10);
          if (this.rng() < slumChance) {
            this.state.slumMap[y][x] = Math.min(10, this.state.slumMap[y][x] + 1);
          }

          // スラム化が進むと住宅レベルを1段階低下（L1は維持）
          if (this.state.slumMap[y][x] > sb.downgradeThreshold) {
            if (tile > TileType.RESIDENTIAL_L1) {
              this.state.map[y][x] = tile - 1;
            }
            this.state.slumMap[y][x] = 0;
          }

          // Step6: 減衰（回復）は「局所汚染が十分低く、かつ治安が十分高い」月のみ適用。
          // 放置された荒廃地区は回復せず、環境を改善して初めて再生する（荒廃と再生のループ）。
          if (localPollution < sb.recoveryPollutionMax && localSecurity >= sb.recoverySecurityMin) {
            this.state.slumMap[y][x] = Math.max(0, this.state.slumMap[y][x] - sb.decayAmount);
          }
        }
      }
    }

    // 全体スラム化率を計算
    const slummedCells = this.state.slumMap.flat().filter((s) => s > 0).length;
    this.state.slumRate = Math.round((slummedCells / (this.gridSize * this.gridSize)) * 100);

    // Step6: 快適度ペナルティは calculateComfort() の slumMult、成長ペナルティは
    // calculatePenalties() の slumRate 参照に一本化。人口減は上のスラム降格（住宅レベル低下）で
    // 永続化されるため、ここでの population 直接操作（旧・calculatePopulation で上書きされる no-op）
    // は廃止した。
  }

  private burnable(x: number, y: number): boolean {
    const tile = this.state.map[y]?.[x] ?? TileType.EMPTY;
    return tile !== TileType.EMPTY && !isRoad(tile);
  }

  /**
   * 燃えているマスを上限まで集め、道路や空き地の火と、上限を超える火を消す。
   * 以前の版では対象と上限がなかったため、セーブを読み込んだときにも呼ぶ。
   */
  trimFires(): { x: number; y: number }[] {
    const { fireMap } = this.state;
    const burning: { x: number; y: number }[] = [];
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        if (fireMap[y][x] <= 0) continue;
        if (this.burnable(x, y) && burning.length < DISASTER_BALANCE.fire.maxBurning)
          burning.push({ x, y });
        else fireMap[y][x] = 0;
      }
    }
    return burning;
  }

  private updateFires(): void {
    const fb = DISASTER_BALANCE.fire;
    // 難易度に応じた火災発生率を調整
    // Step2リバランス: gameSpeed 乗算を削除（バグA）。固定タイムステップ化により
    // monthlyUpdate の呼出頻度が既に gameSpeed に比例しているため、確率にも
    // 掛けると速度2倍で発生率4倍になってしまっていた。
    const fireChance = fb.baseChance * this.disasterRateMultiplier;
    const sampleRate = Math.max(1, Math.floor(this.gridSize / 64));
    const { map, fireMap } = this.state;
    // 同時に燃える数を街全体で抑え、続けて燃え移っても大きな被害にしない。
    const burning = this.trimFires();
    const ignite = (x: number, y: number, level: number) => {
      if (burning.length >= fb.maxBurning || fireMap[y][x] > 0) return;
      fireMap[y][x] = level;
      burning.push({ x, y });
    };

    for (let y = 0; y < this.gridSize; y += sampleRate) {
      for (let x = 0; x < this.gridSize; x += sampleRate) {
        if (this.burnable(x, y) && this.rng() < fireChance) ignite(x, y, fb.igniteAmount);
      }
    }

    // 今月燃え移った火は、来月から強まる。
    const active = burning.slice();
    for (const { x, y } of active) {
      // 同じ施設の別のマスが先に焼け落ちた。
      if (fireMap[y][x] <= 0) continue;
      for (const [nx, ny] of [
        [x + 1, y],
        [x - 1, y],
        [x, y + 1],
        [x, y - 1],
      ]) {
        if (this.burnable(nx, ny) && this.rng() < fb.spreadChance) ignite(nx, ny, fb.spreadAmount);
      }

      if (this.nearFireStation(x, y) && this.rng() < fb.extinguishSuccessRate) {
        fireMap[y][x] = 0;
        continue;
      }
      fireMap[y][x] = Math.min(10, fireMap[y][x] + fb.growAmount);

      // 火災が蔓延したら建物を破壊
      if (fireMap[y][x] >= fb.destroyThreshold) {
        // 駅が焼失する場合は駅ブーストの lookup table を無効化する（build/demolish と
        // 同様。ここで invalidate しないと、消えた駅の成長ブーストが boostMap に
        // 残り続けてしまう）。
        if (map[y][x] === TileType.STATION) {
          this.boostMap = null;
        }
        this.clearLot(x, y);
        // Step2リバランス: その場での money 減算をやめ、月次台帳に積算する
        // （monthlyUpdate() の収支適用時に一括反映されるため決定論的・追跡可能になる）。
        this.disasterDamage += DISASTER_BALANCE.disasterDamageCost;
      }
    }
  }

  /** 消防署の範囲はチェビシェフ距離（±searchRadius の正方形）。 */
  private nearFireStation(x: number, y: number): boolean {
    const { searchRadius } = DISASTER_BALANCE.fire;
    return this.state.map
      .slice(Math.max(0, y - searchRadius), y + searchRadius + 1)
      .some((row) =>
        row
          .slice(Math.max(0, x - searchRadius), x + searchRadius + 1)
          .includes(TileType.FIRE_STATION),
      );
  }

  // ゾーンタイルを1段階降格する。各ゾーンのL1は EMPTY にする
  // （街から人が逃げる）。病気の蔓延・（必要に応じ）他の永続被害で使う共通ロジック。
  private downgradeZoneTile(x: number, y: number): void {
    const tile = this.state.map[y][x];
    if (
      tile === TileType.RESIDENTIAL_L1 ||
      tile === TileType.COMMERCIAL_L1 ||
      tile === TileType.INDUSTRIAL_L1 ||
      tile === TileType.OFFICE_L1
    ) {
      this.clearLot(x, y);
    } else if (isZone(tile)) {
      this.state.map[y][x] = tile - 1;
    }
  }

  private updateDiseases(): void {
    const db = DISASTER_BALANCE.disease;
    // 難易度に応じた病気発生率を調整
    const sampleRate = Math.max(1, Math.floor(this.gridSize / 64));

    for (let y = 0; y < this.gridSize; y += sampleRate) {
      for (let x = 0; x < this.gridSize; x += sampleRate) {
        // 病気の発生は用途地区に限定する。
        const tile = this.state.map[y][x];
        if (!isZone(tile)) continue;

        const density = this.getLocalDensity(x, y);
        // gameSpeed 乗算は Step2 で削除済み（固定タイムステップで月次頻度が既に速度比例のため）。
        let diseaseChance = db.baseChance * (1 + density / 10) * this.disasterRateMultiplier;
        // Step6: 給水されていないタイルは病気発生率を noWaterMultiplier 倍にする。
        if (!this.state.waterGrid[y][x]) diseaseChance *= db.noWaterMultiplier;
        if (this.rng() < diseaseChance) {
          this.state.diseaseMap[y][x] = Math.min(10, this.state.diseaseMap[y][x] + db.igniteAmount);
        }
      }
    }

    // 病気の波及（アクティブな病気のみ処理）
    const newDiseaseMap = this.state.diseaseMap.map((row) => [...row]);
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        if (this.state.diseaseMap[y][x] > 0) {
          // 隣接タイル（spreadRadius マス）に波及
          for (let dy = -db.spreadRadius; dy <= db.spreadRadius; dy++) {
            for (let dx = -db.spreadRadius; dx <= db.spreadRadius; dx++) {
              const nx = x + dx;
              const ny = y + dy;
              if (nx >= 0 && ny >= 0 && nx < this.gridSize && ny < this.gridSize) {
                const t = this.state.map[ny][nx];
                if (isZone(t) && this.rng() < db.spreadChance) {
                  newDiseaseMap[ny][nx] = Math.min(10, newDiseaseMap[ny][nx] + db.spreadAmount);
                }
              }
            }
          }

          // 病院による治癒（近い病院だけチェック、searchRadius はチェビシェフ距離）
          let diseaseHealed = false;
          for (let yy = -db.searchRadius; yy <= db.searchRadius; yy++) {
            if (diseaseHealed) break;
            for (let xx = -db.searchRadius; xx <= db.searchRadius; xx++) {
              const nx = x + xx;
              const ny = y + yy;
              if (nx >= 0 && ny >= 0 && nx < this.gridSize && ny < this.gridSize) {
                if (this.state.map[ny][nx] === TileType.HOSPITAL) {
                  if (this.rng() < db.healSuccessRate) diseaseHealed = true;
                  break;
                }
              }
            }
          }

          // Step6: 病気が最大(outbreakThreshold)まで蔓延したらゾーンを1段階降格して損失を
          // 永続化する。判定は減衰前の値で行う（減衰後は必ず閾値未満になり発火不能だった＝
          // 旧実装の人口減は no-op かつ到達不能の二重死だった）。降格ならマップ自体が変わるので
          // calculatePopulation() に正しく反映される。
          const outbreak = newDiseaseMap[y][x] >= db.outbreakThreshold;

          if (diseaseHealed) {
            newDiseaseMap[y][x] = Math.max(0, newDiseaseMap[y][x] - db.healAmount);
          } else {
            newDiseaseMap[y][x] = Math.max(0, newDiseaseMap[y][x] - db.decayAmount);
          }

          if (outbreak) {
            this.downgradeZoneTile(x, y);
            newDiseaseMap[y][x] = 0; // 降格に伴い病気をリセット
            this.disasterDamage += DISASTER_BALANCE.disasterDamageCost;
          }
        }
      }
    }
    this.state.diseaseMap = newDiseaseMap;
  }

  private getLocalDensity(x: number, y: number): number {
    let count = 0;
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < this.gridSize && ny < this.gridSize) {
          if (isZone(this.state.map[ny][nx])) {
            count++;
          }
        }
      }
    }
    return count;
  }
}

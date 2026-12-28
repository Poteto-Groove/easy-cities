// 描画なしの計測。1都市ずつ、別のプロセスで順番に呼ぶ。
import { City } from "../../src/city";
import { MAP_SIZES } from "../../src/constants";
import { readRail, writeRail } from "../../src/rail";
import { mulberry32, type RNG } from "../../src/rng";
import { deserializeState, serializeState } from "../../src/storage";
import {
  createFixture,
  crowdedLine,
  facts,
  FIXTURES,
  MONTH_SEED,
  openCity,
  outcome,
  saveCity,
  violations,
  withRandom,
  withStorage,
} from "./cities";

const WARMUPS = 3;
const SAMPLES = 20;
const MONTHS = 12;
const LAPS = 3;

export type Row = {
  operation: string;
  first: number | null;
  count: number;
  median: number;
  p95: number;
  max: number;
  note: string;
};

/** p95 は、件数×0.95 を切り上げた順位の値。 */
export function summarize(
  operation: string,
  samples: readonly number[],
  first: number | null = null,
  note = "",
): Row {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) throw new Error(`${operation}の計測値がありません`);
  const median = (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
  const p95 = sorted[Math.ceil(n * 0.95) - 1];
  return { operation, first, count: n, median, p95, max: sorted[n - 1], note };
}

function clock<R>(run: () => R): [number, R] {
  const start = performance.now();
  const result = run();
  return [performance.now() - start, result];
}

/** 毎回 prepare で同じ状態に戻す。戻す時間は含めない。最初の1回は別に残す。 */
function sample<S>(
  prepare: () => S,
  run: (state: S) => number[],
): { first: number[]; rest: number[][] } {
  const once = () => run(prepare());
  const first = once();
  for (let i = 0; i < WARMUPS; i++) once();
  return { first, rest: Array.from({ length: SAMPLES }, once) };
}
function rows<S>(
  operations: [name: string, note?: string][],
  prepare: () => S,
  run: (state: S) => number[],
): Row[] {
  const { first, rest } = sample(prepare, run);
  return operations.map(([name, note], i) =>
    summarize(
      name,
      rest.map((times) => times[i]),
      first[i],
      note,
    ),
  );
}

/** tick の中で通勤計算に掛かった時間を、外側から包んで測る。 */
function timedTick(city: City): { total: number; commute: number } {
  const plain = city.commute.bind(city);
  let commute = 0;
  city.commute = (rail) => {
    const [time, result] = clock(() => plain(rail));
    commute += time;
    return result;
  };
  try {
    const [total] = clock(() => city.tick());
    return { total, commute };
  } finally {
    city.commute = plain;
  }
}

/**
 * 保存月の1か月前まで進めた都市。resume は、そこまでに使った乱数の続きを毎回返す。
 * 先頭から使い直すと、連続して遊んだ場合と違う街になる。
 */
export function saveMonthEve(saved: string): { saved: string; resume: () => RNG } {
  const city = openCity(saved);
  const source = mulberry32(MONTH_SEED);
  let used = 0;
  withRandom(
    () => {
      used++;
      return source();
    },
    () => {
      while ((city.engine.state.month + 1) % 3 !== 0) city.tick();
    },
  );
  return {
    saved: saveCity(city),
    resume: () => {
      const random = mulberry32(MONTH_SEED);
      for (let i = 0; i < used; i++) random();
      return random;
    },
  };
}

/** 途中で開き直した保存月の都市が、開き直さずに進めた都市と同じか。 */
export function saveMonthMatches(saved: string, eve = saveMonthEve(saved)): boolean {
  const reopened = openCity(eve.saved);
  withRandom(eve.resume(), () => reopened.tick());
  const straight = openCity(saved);
  withRandom(mulberry32(MONTH_SEED), () => {
    while (straight.engine.state.month < reopened.engine.state.month) straight.tick();
  });
  return outcome(straight) === outcome(reopened);
}

/** 12か月進める。計測の有無で結果が変わらないことを確かめるため、両方で使う。 */
export function play(saved: string, step: (city: City) => void): City {
  const city = openCity(saved);
  const { month } = city.engine.state;
  withRandom(mulberry32(MONTH_SEED), () => {
    for (let i = 0; i < MONTHS; i++) step(city);
  });
  const { state } = city.engine;
  if (state.month !== month + MONTHS || state.gameOver) throw new Error("12か月進んでいません");
  return city;
}

export const digest = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

export async function measure(id: string) {
  const spec = FIXTURES.find((fixture) => fixture.id === id);
  if (!spec) throw new Error(`${id}という都市はありません`);
  const { saved } = createFixture(spec);
  const start = openCity(saved);
  const broken = violations(start);
  if (broken.length) throw new Error(broken.join("、"));

  const table: Row[] = [];

  // 月次処理。通常月は City.tick() だけを測る。
  table.push(
    ...rows(
      [["月次処理（通常月）"], ["　うち通勤計算"], ["　うち通勤計算以外", "同じ回の差"]],
      () => openCity(saved),
      (city) => {
        const { total, commute } = withRandom(mulberry32(MONTH_SEED), () => timedTick(city));
        return [total, commute, total - commute];
      },
    ),
  );

  // 自動保存は tick の外にあり、月が3の倍数になったときに続けて走る。
  const eve = saveMonthEve(saved);
  if (!saveMonthMatches(saved, eve)) throw new Error("保存月の都市が連続実行と違います");
  table.push(
    ...rows(
      [
        ["月次処理（保存月）", "保存を含まない"],
        ["　続く自動保存", "メモリへの保存"],
        ["　保存込みの合計", "直接計測"],
      ],
      () => ({ city: openCity(eve.saved), random: eve.resume() }),
      ({ city, random }) =>
        withStorage(null, () =>
          withRandom(random, () => {
            const from = performance.now();
            city.tick();
            const ticked = performance.now();
            const ok = city.save();
            const end = performance.now();
            if (!ok || city.engine.state.month % 3 !== 0) throw new Error("保存月ではありません");
            return [ticked - from, end - ticked, end - from];
          }),
        ),
    ),
  );

  // 連続12か月を3周。通常の実行と、最後の都市が同じになることを確かめる。
  const reference = outcome(play(saved, (city) => city.tick()));
  const months: number[] = [];
  for (let lap = 0; lap < LAPS; lap++) {
    const city = play(saved, (c) => months.push(timedTick(c).total));
    if (outcome(city) !== reference) throw new Error("計測すると12か月後の都市が変わります");
  }
  table.push(summarize("月次処理（連続12か月×3周）", months, null, "最初の都市から毎周やり直す"));

  table.push(
    ...rows(
      [["通勤計算"]],
      () => openCity(saved),
      (city) => [clock(() => city.commute())[0]],
    ),
  );

  // 増発の試算と確定。路線のない都市は対象外。
  const crowded = crowdedLine(start.engine.rail, (rail) => start.commute(rail));
  if (spec.kind === "dense" && !crowded) throw new Error("乗り残しの出る路線がありません");
  if (crowded)
    table.push(
      ...rows(
        [
          ["増発の試算", "tryService"],
          ["増発の確定", "setService。画面の更新を含まない"],
        ],
        () => openCity(saved),
        (city) => {
          const line = city.engine.rail.lines.find((l) => l.id === crowded.line);
          if (!line) throw new Error("対象の路線がありません");
          const [tried, trial] = clock(() => city.tryService(line, 1));
          const [settled, refusal] = clock(() => city.setService(trial));
          if (refusal) throw new Error("増発を確定できません");
          if (
            trial.commute.commuters !== crowded.commuters[1] ||
            city.commute().commuters !== trial.commute.commuters
          )
            throw new Error("試算と確定後の通勤者が違います");
          return [tried, settled];
        },
      ),
    );

  // 保存と復元。内訳は別々に測るため、足しても全体とは一致しない。
  const { gridSize } = MAP_SIZES[spec.size];
  table.push(
    ...rows(
      [
        ["保存", "City.save。メモリへの保存"],
        ["　状態の変換", "別に計測"],
        ["　JSON化", "別に計測"],
      ],
      () => ({ city: openCity(saved), data: JSON.parse(saved) as Record<string, unknown> }),
      ({ city, data }) => {
        const [all, ok] = withStorage(null, () => clock(() => city.save()));
        if (!ok) throw new Error("保存に失敗しました");
        const [convert] = clock(() => [
          serializeState(city.engine.state),
          writeRail(city.engine.rail),
        ]);
        const [text] = clock(() => JSON.stringify(data));
        return [all, convert, text];
      },
    ),
    ...rows(
      [
        ["復元", "City.load。メモリから"],
        ["　JSONの解析", "別に計測"],
        ["　状態の検証と復元", "別に計測"],
        ["　鉄道の検証と復元", "別に計測"],
      ],
      () => null,
      () => {
        const [all] = withStorage(saved, () =>
          clock(() => {
            if (!City.load()) throw new Error("復元に失敗しました");
          }),
        );
        const [parse, data] = clock(() => JSON.parse(saved) as Record<string, unknown>);
        const [restore, state] = clock(() => deserializeState(data.state, gridSize));
        if (!state) throw new Error("状態を復元できません");
        const [track, { dropped }] = clock(() => readRail(data.rail, state.map));
        if (dropped.lines || dropped.tracks || dropped.services)
          throw new Error("鉄道が修復されました");
        return [all, parse, restore, track];
      },
    ),
  );

  return {
    id,
    facts: facts(start),
    crowded,
    bytes: new TextEncoder().encode(saved).length,
    characters: saved.length,
    // ブラウザの計測で、同じ都市と同じ12か月後になったかを照合する。
    startHash: await digest(outcome(openCity(saved))),
    endHash: await digest(reference),
    end: facts(play(saved, (city) => city.tick())),
    saved,
    rows: table,
  };
}

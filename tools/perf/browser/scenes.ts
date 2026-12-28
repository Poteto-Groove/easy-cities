// ブラウザでの計測。1都市ごとにページを開き直し、順番に測る。
import * as T from "three";
import { City } from "../../../src/city";
import { isRoad } from "../../../src/constants";
import {
  createFixture,
  crowdedLine,
  facts,
  FIXTURES,
  openCity,
  outcome,
  roadStrip,
} from "../cities";
import { digest, play, saveMonthEve, summarize, type Row } from "../measure";
import type { Entry } from "./log";
import { monthStream, nextFrame, probe, record, times, total } from "./probe";

const SAVE_KEY = "easy-cities-3d-v2";
const MONTHS = 12;

export type Plan = {
  warmups: number;
  samples: number;
  /** 4倍速で12か月進める回数。等速は結果の照合が目的なので1回。 */
  laps: number;
  viewMs: number;
};
export type Frames = {
  view: string;
  count: number;
  median: number;
  p95: number;
  max: number;
  slow: number;
  calls: number;
  triangles: number;
};
export type Result = Awaited<ReturnType<typeof measureCity>>;

const find = (selector: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`${selector}がありません`);
  return found;
};
const need = <V>(value: V | null | undefined, name: string): V => {
  if (value === null || value === undefined) throw new Error(`${name}がありません`);
  return value;
};
const theCity = () => need(probe.city, "都市");
const theWorld = () => need(probe.world, "画面");
const last = <V>(list: readonly V[]) => list[list.length - 1];

export const seed = (saved: string) => localStorage.setItem(SAVE_KEY, saved);

/** 都市メニューの「保存から再開」で、同じ状態に戻す。 */
async function reopen(saved: string, paused = true): Promise<Entry[]> {
  seed(saved);
  find("#menu").click();
  const entries = await record(async () => {
    find("#load").click();
    await nextFrame();
    await nextFrame();
  });
  if (!times(entries, "reset")) throw new Error("都市を開き直せません");
  if (paused) find('[data-speed="0"]').click();
  await nextFrame();
  await nextFrame();
  return entries;
}

/** 操作の直前から、反映後の描画を終えた次のコマまで。 */
async function act(run: () => void) {
  let handler = 0;
  let shown = 0;
  const entries = await record(async () => {
    const start = performance.now();
    run();
    handler = performance.now() - start;
    await nextFrame();
    shown = (await nextFrame()) - start;
  });
  // 操作の中で走る処理は入れ子なので、draw だけが操作の後にある。
  return { entries, handler, shown, draw: total(entries, "draw") };
}
const press = (selector: string) => {
  const button = find(selector);
  return act(() => button.click());
};

type Sample = Record<string, number>;
async function collect(plan: Plan, once: () => Promise<Sample>): Promise<Sample[]> {
  const list: Sample[] = [];
  for (let i = 0; i < 1 + plan.warmups + plan.samples; i++) list.push(await once());
  return [list[0], ...list.slice(1 + plan.warmups)];
}
/** 最初の1件は「初回」。残りから中央値などを求める。 */
const table = ([first, ...rest]: Sample[], notes: Record<string, string> = {}): Row[] =>
  Object.keys(first).map((name) =>
    summarize(
      name,
      rest.map((sample) => sample[name]),
      first[name],
      notes[name.trim()],
    ),
  );

const REBUILD_NOTES = { "建物・地形の走査ほか": "上の4つを除いた残り" };
function rebuildParts(entries: readonly Entry[]): Sample {
  const all = total(entries, "rebuild");
  const parts = {
    "　　通勤計算（画面用）": total(entries, "commute@world"),
    "　　交通": total(entries, "traffic"),
    "　　線路": total(entries, "rails"),
    "　　描画データの作成": total(entries, "bake"),
  };
  // 測り方が壊れて0になったまま、結果を残さない。
  if (
    times(entries, "rebuild") !== 1 ||
    times(entries, "commute@world") !== 1 ||
    !times(entries, "bake")
  )
    throw new Error("rebuild の内訳を測れていません");
  const rest = all - Object.values(parts).reduce((a, b) => a + b, 0);
  return { "　World.rebuild()": all, ...parts, "　　建物・地形の走査ほか": rest };
}

/** 月替わりのあったコマの内訳。frame はゲームの1コマ全体。 */
function monthOf(entries: readonly Entry[], stopped: number): Sample {
  const tick = need(
    entries.find((e) => e.name === "tick"),
    "月次処理",
  );
  const frame = need(
    entries.find(
      (e) => e.name === "frame" && e.start <= tick.start && e.start + e.ms >= tick.start,
    ),
    "月替わりのコマ",
  );
  const inside = entries.filter((e) => e.start >= frame.start && e.start < frame.start + frame.ms);
  const saved = total(inside, "save");
  const parts = total(inside, "tick") + total(inside, "rebuild") + total(inside, "draw") + saved;
  return {
    月替わりの停止: stopped - frame.start,
    "　月次処理": total(inside, "tick"),
    "　　通勤計算（月次用）": total(inside, "commute@city"),
    ...rebuildParts(inside),
    ...(saved ? { "　自動保存": saved, "　　ブラウザへの書込": total(inside, "setItem") } : {}),
    "　描画命令": total(inside, "draw"),
    "　HUDほか": frame.ms - parts,
  };
}

async function month(saved: string, random: () => () => number, saves: boolean): Promise<Sample> {
  await reopen(saved, false);
  const { month: before } = theCity().engine.state;
  probe.random = random();
  let stopped = 0;
  const entries = await record(async () => {
    probe.skip = 240;
    while (theCity().engine.state.month === before) stopped = await nextFrame();
    probe.skip = 0;
    stopped = await nextFrame();
  });
  probe.random = null;
  if (theCity().engine.state.month !== before + 1 || times(entries, "tick") !== 1)
    throw new Error("1か月だけ進んでいません");
  if (times(entries, "save") !== Number(saves)) throw new Error("自動保存の月が違います");
  find('[data-speed="0"]').click();
  return monthOf(entries, stopped);
}

/** ゲームの時計のまま12か月進める。都市が⑤-1Aと同じになることも確かめる。 */
async function year(saved: string, speed: number, expected: string) {
  await reopen(saved, false);
  const start = theCity().engine.state.month;
  probe.random = monthStream();
  find(`[data-speed="${speed}"]`).click();
  const gaps: number[] = [];
  let at = await nextFrame();
  while (theCity().engine.state.month < start + MONTHS) {
    const next = await nextFrame();
    gaps.push(next - at);
    at = next;
  }
  // 最後の月替わりで止まった時間は、その次の間隔に出る。
  gaps.push((await nextFrame()) - at);
  probe.random = null;
  const { state } = theCity().engine;
  if (state.month !== start + MONTHS || state.gameOver) throw new Error("12か月進んでいません");
  if (outcome(theCity()) !== expected)
    throw new Error(`${speed}倍速の12か月後が、描画なしの結果と違います`);
  find('[data-speed="0"]').click();
  await nextFrame();
  return gaps;
}

const frames = (view: string, gaps: readonly number[]): Frames => {
  const { median, p95, max, count } = summarize(view, gaps);
  const { calls, triangles } = theWorld().render.info.render;
  return {
    view,
    count,
    median,
    p95,
    max,
    slow: gaps.filter((ms) => ms > 50).length,
    calls,
    triangles,
  };
};

async function watch(ms: number, move?: (progress: number) => void): Promise<number[]> {
  const gaps: number[] = [];
  const start = await nextFrame();
  let at = start;
  while (at - start < ms) {
    move?.((at - start) / ms);
    const next = await nextFrame();
    gaps.push(next - at);
    at = next;
  }
  return gaps;
}

/** 一時停止のまま、静止と、同じ軌道の移動・ズームを3回ずつ測る。 */
async function views(plan: Plan): Promise<Frames[]> {
  const world = theWorld();
  const { n } = world;
  const middle = new T.Vector3(n / 2, 0, n / 2);
  const place = (zoom: number, x = 0, z = 0) => {
    world.zoom = zoom;
    world.center.copy(middle).add(new T.Vector3(x, 0, z));
    world.view();
  };
  const near = 17;
  const far = n * 1.2;
  const circle = (zoom: number) => (p: number) =>
    place(zoom, Math.sin(p * 2 * Math.PI) * n * 0.2, (Math.cos(p * 2 * Math.PI) - 1) * n * 0.2);
  const scenes: [string, number, ((p: number) => void)?][] = [
    ["俯瞰・静止", far],
    ["俯瞰・移動", far, circle(far)],
    ["近景・静止", near],
    ["近景・移動", near, circle(near)],
    // 途中で鉄道の細部の表示が切り替わる。
    [
      "近景と俯瞰のズーム往復",
      near,
      (p) => place(near * (far / near) ** (1 - Math.abs(1 - 2 * p))),
    ],
  ];
  const list: Frames[] = [];
  for (const [name, zoom, move] of scenes) {
    const gaps: number[] = [];
    for (let i = 0; i < 3; i++) {
      place(zoom);
      await nextFrame();
      await nextFrame();
      gaps.push(...(await watch(plan.viewMs, move)));
    }
    list.push(frames(name, gaps));
  }
  world.reset(theCity().engine);
  return list;
}

/** 画面上の道路の端を、実際と同じポインター操作でなぞる。 */
async function road(saved: string): Promise<Sample> {
  await reopen(saved);
  const world = theWorld();
  const { state } = theCity().engine;
  const { from, to } = roadStrip(state.gridSize);
  world.center.set((from.x + to.x) / 2, 0, from.z);
  world.view();
  find('[data-tool="0"]').click();
  await nextFrame();
  await nextFrame();
  const canvas = find("#gameCanvas");
  const send = (type: string, { x, z }: { x: number; z: number }) => {
    const p = new T.Vector3(x, 0, z).project(world.camera);
    canvas.dispatchEvent(
      new PointerEvent(type, {
        clientX: ((p.x + 1) / 2) * innerWidth,
        clientY: ((1 - p.y) / 2) * innerHeight,
        bubbles: true,
      }),
    );
  };
  const roads = () => state.map.flat().filter(isRoad).length;
  const before = roads();
  send("pointerdown", from);
  send("pointermove", to);
  await nextFrame();
  await nextFrame();
  const { entries, handler, shown, draw } = await act(() => send("pointerup", to));
  if (roads() - before !== to.x - from.x + 1) throw new Error("道路を7マス引けていません");
  find('[data-tool="0"]').click();
  return {
    "道路を7マス建設→表示": shown,
    ...rebuildParts(entries),
    "　人口・電力・HUDほか": handler - total(entries, "rebuild"),
    "　描画命令": draw,
  };
}

/** 路線を選び、運行設定を開き、候補を替え、増発を確定する。 */
async function service(saved: string, index: number, commuters: number): Promise<Sample> {
  await reopen(saved);
  find('[data-tool="0"]').click();
  find("#rail-open").click();
  need(document.querySelectorAll<HTMLElement>("#rail-lines button")[index], "路線").click();
  await nextFrame();
  await nextFrame();
  const opened = await press("#rail-service");
  const most = await press('[data-service="2"]');
  await press('[data-service="1"]');
  for (const { entries } of [opened, most])
    if (times(entries, "commute@city") !== 1) throw new Error("試算の回数が違います");
  const done = await press("#service-ok");
  if (times(done.entries, "setService") !== 1 || theCity().commute().commuters !== commuters)
    throw new Error("増発の結果が、描画なしの結果と違います");
  find("#rail-close, #rail-cancel").click();
  return {
    "増発の確定→表示": done.shown,
    "　確定（setService）": total(done.entries, "setService"),
    ...rebuildParts(done.entries),
    "　HUD・路線パネルほか":
      done.handler - total(done.entries, "setService") - total(done.entries, "rebuild"),
    "　描画命令": done.draw,
    "運行設定を開く→表示": opened.shown,
    "　試算（tryService）": total(opened.entries, "tryService"),
    "別の候補を選ぶ→表示": most.shown,
    "　試算（候補の変更）": total(most.entries, "tryService"),
  };
}

async function layer(): Promise<Sample> {
  find("#layers").click();
  const { entries, shown, draw } = await press('[data-layer="通勤"]');
  find("#layers").click();
  await press('[data-layer="通常"]');
  return { "通勤レイヤーに切替→表示": shown, ...rebuildParts(entries), "　描画命令": draw };
}
async function statistics(): Promise<Sample> {
  const { entries, shown } = await press("#stats");
  find("#close").click();
  await nextFrame();
  return { "都市統計を開く→表示": shown, "　通勤計算（統計用）": total(entries, "commute@city") };
}

async function storage(saved: string): Promise<Sample> {
  // 一時停止も保存されるため、止めずに測る。数コマなので月は進まない。
  const loaded = await reopen(saved, false);
  const saving = await record(async () => {
    if (!theCity().save()) throw new Error("保存に失敗しました");
  });
  if (localStorage.getItem(SAVE_KEY) !== saved) throw new Error("保存すると内容が変わります");
  const reset = need(last(loaded.filter((e) => e.name === "reset")), "再描画");
  const load = need(
    loaded.find((e) => e.name === "load"),
    "復元",
  );
  const drawn = need(
    loaded.find((e) => e.name === "draw" && e.start >= reset.start + reset.ms),
    "描画",
  );
  return {
    保存: total(saving, "save"),
    "　ブラウザへの書込": total(saving, "setItem"),
    "　状態の変換とJSON化": total(saving, "save") - total(saving, "setItem"),
    "復元→最初の描画": drawn.start + drawn.ms - load.start,
    "　都市の復元": load.ms,
    "　　ブラウザからの読込": total(loaded, "getItem"),
    "　画面の作り直し": reset.ms,
  };
}

const memory = (moment: string) => {
  const usage: unknown = Reflect.get(performance, "memory");
  const used: unknown =
    typeof usage === "object" && usage ? Reflect.get(usage, "usedJSHeapSize") : null;
  const { geometries, textures } = theWorld().render.info.memory;
  return { moment, heap: typeof used === "number" ? used : null, geometries, textures };
};

/** 都市の準備。ゲーム本体を読み込む前に呼ぶ。 */
export function prepare(id: string) {
  const spec = need(
    FIXTURES.find((fixture) => fixture.id === id),
    id,
  );
  const { saved } = createFixture(spec);
  const start = openCity(saved);
  return {
    id,
    saved,
    eve: saveMonthEve(saved),
    expected: outcome(play(saved, (city: City) => city.tick())),
    start: outcome(start),
    facts: facts(start),
    crowded: crowdedLine(start.engine.rail, (rail) => start.commute(rail)),
    lines: start.engine.rail.lines.map((line) => line.id),
  };
}

export async function measureCity(
  city: ReturnType<typeof prepare>,
  plan: Plan,
  progress: (text: string) => void,
) {
  // 作った PointerEvent には実際のポインターがなく、捕捉に失敗するため何もしない。
  find("#gameCanvas").setPointerCapture = () => {};
  const { id, saved, eve, expected, crowded } = city;
  await nextFrame();
  await nextFrame();
  const heap = [memory("起動直後")];
  const sections: { title: string; rows: Row[] }[] = [];
  const add = async (
    title: string,
    once: () => Promise<Sample>,
    notes?: Record<string, string>,
  ) => {
    progress(title);
    sections.push({
      title,
      rows: table(await collect(plan, once), { ...REBUILD_NOTES, ...notes }),
    });
  };
  await add("月替わり（通常月）", () => month(saved, monthStream, false));
  await add("月替わり（保存月）", () => month(eve.saved, eve.resume, true));
  if (crowded)
    await add("運行設定", () =>
      service(saved, city.lines.indexOf(crowded.line), crowded.commuters[1]),
    );
  await add("道路の建設", () => road(saved));
  await reopen(saved);
  await add("通勤レイヤー", layer);
  await add("都市統計", statistics);
  await add("保存と復元", () => storage(saved));
  heap.push(memory(`同じ都市を${1 + plan.warmups + plan.samples}回開き直した後`));

  progress("俯瞰と近景");
  await reopen(saved);
  const drawing = await views(plan);
  const agents = theWorld().traffic.agents.length;

  progress("12か月（4倍速）");
  const fast: number[] = [];
  for (let i = 0; i < plan.laps; i++) fast.push(...(await year(saved, 4, expected)));
  drawing.push(frames(`4倍速で12か月×${plan.laps}周`, fast));
  progress("12か月（等速）");
  drawing.push(frames("等速で12か月×1周", await year(saved, 1, expected)));
  heap.push(memory("12か月後"));
  return {
    id,
    plan,
    facts: city.facts,
    sections,
    frames: drawing,
    agents,
    heap,
    startHash: await digest(city.start),
    endHash: await digest(expected),
  };
}

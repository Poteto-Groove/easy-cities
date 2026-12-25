import { describe, expect, test } from "vite-plus/test";
import { RAIL_MODEL, TileType as T } from "./constants";
import { emptyRail, quoteDraft, railSites, type RailPoint } from "./rail";
import { change, openEditor, press, undo, type Editor } from "./rail-editor";

const p = (x: number, z: number): RailPoint => ({ x, z });
const [a, b, c, d] = [p(12, 20), p(20, 20), p(28, 20), p(4, 20)];
const map = Array.from({ length: 64 }, () => Array<number>(64).fill(T.EMPTY));
for (const { x, z } of [a, b, c, d]) for (const j of [z, z + 1]) map[j].fill(T.STATION, x, x + 2);
const sites = railSites(map);
const rail = emptyRail();

const station = (e: Editor, at: RailPoint) => {
  expect(press(e, rail, sites, { ground: at, station: at })).toHaveProperty("draft");
};
const point = (e: Editor, at: RailPoint) => {
  expect(press(e, rail, sites, { ground: at, station: null })).toHaveProperty("draft");
};
/** a–b を選び、編集を続けられる状態にする。 */
function started() {
  const color = RAIL_MODEL.colors[0];
  const e = openEditor(null, { id: null, name: "1号線", color, stops: [], tracks: [] });
  station(e, a);
  station(e, b);
  return e;
}
const undoable = ({ draft, pending, head, placing, section }: Editor) => ({
  draft,
  pending,
  head,
  placing,
  section,
});

describe("ひとつ戻す", () => {
  test("始点側の延伸を戻すと、終点側に切り替えた後でも始点側の経由点に戻る", () => {
    const e = started();
    Object.assign(e, { head: true, placing: true });
    point(e, p(10, 12));
    point(e, p(5, 12));
    const before = undoable(e);
    station(e, d);
    const built = e.draft;
    const { cost } = quoteDraft(rail, built);
    e.head = false;
    expect(undo(e)).toBe(true);
    expect(undoable(e)).toEqual(before);
    station(e, d);
    expect(e.draft).toEqual(built);
    expect(quoteDraft(rail, e.draft).cost).toBe(cost);
  });

  test("終点側の延伸を戻すと、始点側に切り替えた後でも終点側の経由点に戻る", () => {
    const e = started();
    e.placing = true;
    point(e, p(24, 26));
    station(e, c);
    const built = e.draft;
    e.head = true;
    undo(e);
    expect(e).toMatchObject({ head: false, placing: true, pending: [p(24, 26)] });
    station(e, c);
    expect(e.draft).toEqual(built);
  });

  test("区間編集に入ってから延伸を戻すと、駅を選ぶ画面に戻る", () => {
    const e = started();
    Object.assign(e, { head: true, placing: true });
    point(e, p(8, 12));
    station(e, d);
    const built = e.draft;
    // 残る区間の番号（0）を開いても、その区間の編集には留まらない。
    Object.assign(e, { section: 0, placing: true, moving: null });
    undo(e);
    expect(e).toMatchObject({ section: null, head: true, placing: true, pending: [p(8, 12)] });
    station(e, d);
    expect(e.draft).toEqual(built);
  });

  test("区間の経由点を戻すと、一覧や反対側へ移った後でも同じ区間の編集に戻る", () => {
    const e = started();
    station(e, c);
    Object.assign(e, { section: 1, placing: true });
    const before = undoable(e);
    point(e, p(24, 26));
    Object.assign(e, { section: null, placing: false, head: true });
    undo(e);
    expect(undoable(e)).toEqual(before);
    // 移動を戻したときは、移動待ちを残さない。
    point(e, p(24, 26));
    Object.assign(e, { placing: false, moving: 0 });
    point(e, p(24, 28));
    expect(e.draft.tracks[1].via).toEqual([p(24, 28)]);
    undo(e);
    expect(e).toMatchObject({ section: 1, moving: null, placing: false });
    expect(e.draft.tracks[1].via).toEqual([p(24, 26)]);
  });

  test("色や名前の変更を挟んでも、すべての段階を順に戻せる", () => {
    const e = started();
    const seen = [undoable(e)];
    const step = (action: () => void) => {
      seen[seen.length - 1] = undoable(e);
      action();
      seen.push(undoable(e));
    };
    Object.assign(e, { head: true, placing: true });
    step(() => point(e, p(8, 12)));
    step(() => change(e, { draft: { ...e.draft, color: "#000000" } }));
    step(() => station(e, d));
    e.head = false;
    step(() => station(e, c));
    Object.assign(e, { section: 2, placing: true });
    step(() => point(e, p(24, 26)));
    for (const state of seen.slice(0, -1).reverse()) {
      expect(undo(e)).toBe(true);
      expect(undoable(e)).toEqual(state);
    }
    undo(e);
    undo(e);
    expect(undo(e)).toBe(false);
    expect(e).toMatchObject({ draft: { stops: [] }, head: false, section: null });
  });
});

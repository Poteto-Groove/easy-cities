import {
  draftTaken,
  extendDraft,
  planTrack,
  rerouteDraft,
  viaIndex,
  type Rail,
  type RailDraft,
  type RailLine,
  type RailPoint,
  type RailSites,
} from "./rail";

/** ひとつ戻す対象。経由点は置いた端や区間に属するため、編集していた場所も一緒に戻す。 */
type Step = {
  draft: RailDraft;
  pending: RailPoint[];
  /** 始点側へ延ばすか。 */
  head: boolean;
  /** 次のクリックで経由点を置くか。 */
  placing: boolean;
  /** 経由点を編集中の区間。 */
  section: number | null;
};
/** 路線の編集状態。画面には依存しない。 */
export type Editor = Step & {
  /** 編集を始めた時点の路線。途中で焼失などにより変わったら編集をやめる。 */
  base: RailLine | null;
  undo: Step[];
  /** 移動中の経由点。 */
  moving: number | null;
};
/** ポインターが指す格子点と、その位置の駅。 */
export type Cursor = { ground: RailPoint; station: RailPoint | null };

export const openEditor = (base: RailLine | null, draft: RailDraft): Editor => ({
  base,
  draft,
  pending: [],
  undo: [],
  head: false,
  placing: false,
  section: null,
  moving: null,
});

/** 下書きを差し替え、直前の状態を残す。 */
export function change(editor: Editor, next: Partial<Pick<Editor, "draft" | "pending">>): void {
  const { draft, pending, head, placing, section } = editor;
  editor.undo.push({ draft, pending, head, placing, section });
  Object.assign(editor, next);
}

/** 直前の状態に戻す。戻すものがなければ偽。 */
export function undo(editor: Editor): boolean {
  const last = editor.undo.pop();
  if (!last) return false;
  Object.assign(editor, last, { moving: null });
  return true;
}

/** ポインターの位置に対する操作の結果。確定前の表示とクリックで同じものを使う。 */
export function attempt(e: Editor, rail: Rail, sites: RailSites, at: Cursor) {
  const { draft, pending, head, placing, section, moving } = e;
  if (section !== null) {
    if (!placing && moving === null) return null;
    const track = draft.tracks[section];
    const via = [...track.via];
    if (moving === null) via.splice(viaIndex(track, at.ground), 0, at.ground);
    else via[moving] = at.ground;
    const result = rerouteDraft(rail, sites, draft, section, via);
    return "fault" in result
      ? { ...result, path: null }
      : { ...result, pending, path: result.draft.tracks[section].path };
  }
  if (at.station) {
    const result = extendDraft(rail, sites, draft, at.station, pending, head);
    if ("fault" in result) return { ...result, path: null };
    const { tracks } = result.draft;
    return { ...result, pending: [], path: tracks[head ? 0 : tracks.length - 1]?.path ?? null };
  }
  if (!placing) return null;
  const end = draft.stops[head ? 0 : draft.stops.length - 1];
  if (!end) return null;
  const { n, centers } = sites;
  const taken = draftTaken(rail, n, draft);
  const id = at.ground.z * n + at.ground.x;
  if (centers.has(id) || taken.has(id)) return { fault: "point" as const, path: null };
  // 経由点までの仮の線。区間の線形は、次の駅を選んだときに全体で決める。
  const plan = planTrack(sites, [end, ...pending, at.ground], taken);
  if ("fault" in plan) return { ...plan, path: null };
  return { draft, pending: [...pending, at.ground], path: plan.path };
}

/** クリックの結果を下書きに反映する。反映できなければ何も変えずに結果を返す。 */
export function press(editor: Editor, rail: Rail, sites: RailSites, at: Cursor) {
  const result = attempt(editor, rail, sites, at);
  if (!result || "fault" in result) return result;
  change(editor, { draft: result.draft, pending: result.pending });
  if (editor.section !== null) editor.moving = null;
  else if (at.station) editor.placing = false;
  return result;
}

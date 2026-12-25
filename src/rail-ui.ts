import type { City } from "./city";
import { RAIL_MODEL } from "./constants";
import {
  cutTrack,
  draftFaults,
  draftOf,
  draftTaken,
  extendDraft,
  NAME_LIMIT,
  planTrack,
  quoteDraft,
  railSites,
  railUpkeep,
  removeLine,
  rerouteDraft,
  samePoint,
  stationAt,
  trackLength,
  viaIndex,
  type Rail,
  type RailDraft,
  type RailFault,
  type RailLine,
  type RailPoint,
  type RailSites,
} from "./rail";
import type { World } from "./world";

type Host = {
  world: World;
  city: () => City;
  toast: (text: string) => void;
  modal: (title: string, body: string) => void;
  closeModal: () => void;
  /** 駅の建設ツールへ切り替える。 */
  buildStation: () => void;
  /** 地図か資金が変わったので、表示を作り直す。 */
  changed: () => void;
};
/** ひとつ戻す対象。地図上の入力と色・名前をまとめて戻す。 */
type Step = { draft: RailDraft; pending: RailPoint[] };
type Editor = Step & {
  /** 編集を始めた時点の路線。途中で焼失などにより変わったら編集をやめる。 */
  base: RailLine | null;
  undo: Step[];
  /** 始点側へ延ばすか。 */
  head: boolean;
  /** 次のクリックで経由点を置くか。 */
  placing: boolean;
  /** 経由点を編集中の区間と、移動中の経由点。 */
  section: number | null;
  moving: number | null;
};

const el = (id: string) => document.getElementById(id) as HTMLElement;
const fmt = (n: number) => n.toLocaleString("ja-JP");
const signed = (n: number) => (n < 0 ? "−" : "+") + "¥" + fmt(Math.abs(n));
const NOTE = "現在は線路の建設と保存まで。通勤には未反映";
const BAD = "#ff473e";
const PICK = "#ffffff";
const FREE = "#00ffa4";
const MESSAGES: Record<RailFault, string> = {
  station: "駅が撤去されました。ひとつ戻すか、取り消してください",
  stop: "同じ駅や経由点は、1つの路線で一度だけ使えます",
  point: "ここには経由点を置けません。別の場所を選んでください",
  route: "線路を通せません。経由点を移動するか、別の駅を選んでください",
};

export function createRailUi(host: Host) {
  const { world, city, toast } = host;
  const panel = el("rail");
  let open = false;
  let editor: Editor | null = null;
  let cursor: { ground: RailPoint; station: RailPoint | null } | null = null;
  let hovered = "";
  let cached: RailSites | null = null;

  const rail = (): Rail => city().engine.rail;
  const sites = () => (cached ??= railSites(city().engine.state.map));

  function start(line: RailLine | null) {
    const names = new Set(rail().lines.map((l) => l.name));
    let number = 1;
    while (names.has(`${number}号線`)) number++;
    editor = {
      base: line,
      draft: line
        ? draftOf(rail(), line)
        : {
            id: null,
            name: `${number}号線`,
            color: RAIL_MODEL.colors[rail().lines.length % RAIL_MODEL.colors.length],
            stops: [],
            tracks: [],
          },
      pending: [],
      undo: [],
      head: false,
      placing: false,
      section: null,
      moving: null,
    };
    render();
  }
  function close() {
    open = false;
    editor = null;
    cursor = null;
    panel.hidden = true;
    world.showRails(null);
    el("quote").hidden = true;
  }
  function show() {
    open = true;
    editor = null;
    cached = null;
    world.grid.visible = false;
    render();
  }

  /** 下書きを差し替え、直前の状態を残す。 */
  function change(next: Partial<Step>) {
    if (!editor) return;
    const { draft, pending } = editor;
    editor.undo.push({ draft, pending });
    Object.assign(editor, next);
  }

  /** ポインターの位置に対する操作の結果。確定前の表示とクリックで同じものを使う。 */
  function attempt(e: Editor, at: NonNullable<typeof cursor>) {
    const { draft, pending, head, placing, section, moving } = e;
    if (section !== null) {
      if (!placing && moving === null) return null;
      const track = draft.tracks[section];
      const via = [...track.via];
      if (moving === null) via.splice(viaIndex(track, at.ground), 0, at.ground);
      else via[moving] = at.ground;
      const result = rerouteDraft(rail(), sites(), draft, section, via);
      return "fault" in result
        ? { ...result, path: null }
        : { ...result, pending, path: result.draft.tracks[section].path };
    }
    if (at.station) {
      const result = extendDraft(rail(), sites(), draft, at.station, pending, head);
      if ("fault" in result) return { ...result, path: null };
      const { tracks } = result.draft;
      return { ...result, pending: [], path: tracks[head ? 0 : tracks.length - 1]?.path ?? null };
    }
    if (!placing) return null;
    const end = draft.stops[head ? 0 : draft.stops.length - 1];
    if (!end) return null;
    const { n, centers } = sites();
    const taken = draftTaken(rail(), n, draft);
    const id = at.ground.z * n + at.ground.x;
    if (centers.has(id) || taken.has(id)) return { fault: "point" as const, path: null };
    // 経由点までの仮の線。区間の線形は、次の駅を選んだときに全体で決める。
    const plan = planTrack(sites(), [end, ...pending, at.ground], taken);
    if ("fault" in plan) return { ...plan, path: null };
    return { draft, pending: [...pending, at.ground], path: plan.path };
  }

  function draw() {
    if (!open) return;
    const quote = el("quote");
    quote.hidden = true;
    if (!editor) {
      world.showRails({
        stations: sites().stations.map((at) => ({ at, color: FREE })),
        tracks: [],
        points: [],
      });
      return;
    }
    const { draft, pending, head, section, moving } = editor;
    const broken = new Set(draftFaults(rail(), sites(), draft).map((f) => f.index));
    const end = draft.stops[head ? 0 : draft.stops.length - 1];
    const tracks = draft.tracks.map(({ path }, i) => ({
      path,
      color: broken.has(i) ? BAD : i === section ? PICK : draft.color,
    }));
    const points = [
      ...draft.tracks.flatMap(({ via }, i) =>
        via.map((at, j) => ({ at, color: i === section && j === moving ? PICK : draft.color })),
      ),
      ...pending.map((at) => ({ at, color: PICK })),
    ];
    const trial = cursor && attempt(editor, cursor);
    if (cursor && trial) {
      const failed = "fault" in trial;
      if (trial.path) tracks.push({ path: trial.path, color: FREE });
      points.push({ at: cursor.station ?? cursor.ground, color: failed ? BAD : FREE });
      quote.hidden = false;
      if (failed) quote.textContent = MESSAGES[trial.fault];
      else if (!trial.path) quote.textContent = "ここから路線を始めます";
      else {
        const { cost } = quoteDraft(rail(), trial.draft);
        const waypoint = section === null && !cursor.station;
        quote.textContent = waypoint
          ? "経由点を置いてから、次の駅を選びます"
          : `この区間 ${trackLength({ path: trial.path })} マス　建設費の合計 ¥${fmt(cost)}`;
      }
    }
    world.showRails({
      stations: sites().stations.map((at) => ({
        at,
        color:
          section === null && end && samePoint(at, end)
            ? PICK
            : draft.stops.some((p) => samePoint(p, at))
              ? draft.color
              : FREE,
      })),
      tracks,
      points,
    });
  }

  function hint({ draft, pending, placing, section, moving }: Editor): string {
    if (moving !== null) return "経由点の移動先をクリックします。";
    if (section !== null)
      return placing
        ? "線路を通したい場所をクリックします。"
        : "経由点を追加・移動・削除できます。";
    if (!draft.stops.length) return "始点の駅をクリックします。";
    if (placing) return "経由点を順に置き、最後に駅をクリックします。";
    if (pending.length) return "次の駅をクリックすると、経由点を通る区間ができます。";
    return "次の駅をクリックして延ばします。";
  }

  function render() {
    if (!open) return;
    panel.hidden = false;
    hovered = "";
    if (editor) renderEditor(editor);
    else renderList();
    draw();
  }

  function renderList() {
    const { lines } = rail();
    const enough = sites().stations.length >= RAIL_MODEL.minStations;
    const locked = city().railLocked;
    const { tracks, lines: lost } = city().railIssues;
    panel.innerHTML = `<h2>鉄道路線</h2><p class="rail-note">${NOTE}</p>
      ${locked ? `<p class="rail-alert">この鉄道データは新しい版で作られたため、編集できません。元のデータは残しています。</p>` : ""}
      ${tracks || lost ? `<p class="rail-alert">保存データを直しました。切断した区間 ${tracks}、除外した路線 ${lost}</p>` : ""}
      ${
        locked
          ? ""
          : enough
            ? `<button id="rail-new" class="main">新規路線</button>`
            : `<p>路線には駅が${RAIL_MODEL.minStations}つ必要です。今は${sites().stations.length}つです。</p><button id="rail-station" class="main">駅を建てる</button>`
      }
      <div id="rail-lines"></div>
      <small>建設 ¥${fmt(RAIL_MODEL.buildCost)}／マス　維持費 月¥${fmt(RAIL_MODEL.upkeep)}／マス<br>全路線の維持費 月¥${fmt(railUpkeep(rail()))}（公共予算100%）</small>
      <button id="rail-close">閉じる</button>`;
    // 路線名はプレイヤーの入力なので、HTMLとして扱わない。
    for (const line of lines) {
      const length = draftOf(rail(), line).tracks.reduce((sum, t) => sum + trackLength(t), 0);
      const button = document.createElement("button");
      button.className = "rail-line";
      button.style.setProperty("--line", line.color);
      const detail = document.createElement("small");
      detail.textContent = `${line.stops.length}駅・${length}マス`;
      button.append(line.name, detail);
      button.onclick = () => start(line);
      el("rail-lines").append(button);
    }
    if (!locked) {
      if (enough) el("rail-new").onclick = () => start(null);
      else el("rail-station").onclick = host.buildStation;
    }
    el("rail-close").onclick = close;
  }

  function renderEditor(e: Editor) {
    const { draft, pending, undo, head, placing, section, moving, base } = e;
    const quote = quoteDraft(rail(), draft);
    const chosen = section === null ? null : draft.tracks[section];
    const faults = draftFaults(rail(), sites(), draft);
    const colors = [...new Set([...RAIL_MODEL.colors, draft.color])];
    panel.innerHTML = `<h2>${base ? "路線の編集" : "新規路線"}</h2><p class="rail-note">${NOTE}</p>
      <label>路線名 <input id="rail-name" type="text" maxlength="${NAME_LIMIT}"></label>
      <div class="rail-colors" role="group" aria-label="ラインカラー">${colors
        .map(
          (c, i) =>
            `<button data-color="${c}" aria-label="色${i + 1}" aria-pressed="${c === draft.color}" style="background:${c}"></button>`,
        )
        .join("")}</div>
      <p id="rail-hint" aria-live="polite">${hint(e)}</p>
      ${faults.length ? `<p class="rail-alert">区間${faults.map((f) => f.index + 1).join("・")}　${MESSAGES[faults[0].fault]}</p>` : ""}
      ${
        chosen
          ? `<button id="rail-back">‹ 区間の一覧へ</button>
             ${chosen.via.map((_, i) => `<div class="rail-row"><span>経由点${i + 1}</span><button data-move="${i}" class="${moving === i ? "on" : ""}">移動</button><button data-drop="${i}">削除</button></div>`).join("")}`
          : `${draft.stops.length > 1 ? `<div class="rail-row"><span>延ばす側</span><button data-head="1" class="${head ? "on" : ""}">始点側</button><button data-head="" class="${head ? "" : "on"}">終点側</button></div>` : ""}
             ${draft.tracks.map((t, i) => `<div class="rail-row"><button data-section="${i}">区間${i + 1}<small>駅${i + 1} – 駅${i + 2}・${trackLength(t)}マス</small></button>${base ? `<button data-cut="${i}">撤去</button>` : ""}</div>`).join("")}`
      }
      <button id="rail-place" class="${placing ? "on" : ""}" aria-pressed="${placing}" ${draft.stops.length ? "" : "disabled"}>経由点を追加${pending.length ? `（${pending.length}）` : ""}</button>
      <div class="rail-total"><span>駅数<b>${draft.stops.length}</b></span><span>総延長<b>${quote.length}マス</b></span><span>建設費<b>¥${fmt(quote.cost)}</b></span><span>月間維持費<b>${signed(quote.upkeepChange)}</b></span></div>
      <div class="rail-row"><button id="rail-undo" ${undo.length ? "" : "disabled"}>ひとつ戻す</button><button id="rail-cancel">取消</button><button id="rail-ok" class="main">確定</button></div>
      ${base ? `<button id="rail-remove">路線を撤去</button>` : ""}`;

    const each = (key: string, action: (value: string) => void) =>
      panel
        .querySelectorAll<HTMLElement>(`[data-${key}]`)
        .forEach((b) => (b.onclick = () => action(b.dataset[key] ?? "")));
    const name = el("rail-name") as HTMLInputElement;
    name.value = draft.name;
    name.onchange = () => {
      change({ draft: { ...e.draft, name: name.value } });
      // ここで作り直すと、同時に押したボタンのクリックが失われる。
      (el("rail-undo") as HTMLButtonElement).disabled = false;
    };
    each("color", (color) => {
      change({ draft: { ...e.draft, color } });
      render();
    });
    each("head", (value) => {
      // 置いた経由点は端に属するため、残したまま反対側へ移さない。
      if (e.pending.length) return toast("先に駅を選ぶか、経由点を戻してください");
      e.head = value === "1";
      render();
    });
    each("section", (value) => {
      if (e.pending.length) return toast("先に駅を選ぶか、経由点を戻してください");
      Object.assign(e, { section: Number(value), placing: false, moving: null });
      render();
    });
    each("move", (value) => {
      Object.assign(e, {
        moving: e.moving === Number(value) ? null : Number(value),
        placing: false,
      });
      render();
    });
    each("drop", (value) => {
      if (e.section === null) return;
      const via = e.draft.tracks[e.section].via.filter((_, i) => i !== Number(value));
      const result = rerouteDraft(rail(), sites(), e.draft, e.section, via);
      if ("fault" in result) return toast(MESSAGES[result.fault]);
      change(result);
      e.moving = null;
      render();
    });
    each("cut", (value) => remove(e, Number(value)));
    if (chosen)
      el("rail-back").onclick = () => {
        Object.assign(e, { section: null, placing: false, moving: null });
        render();
      };
    el("rail-place").onclick = () => {
      Object.assign(e, { placing: !e.placing, moving: null });
      render();
    };
    el("rail-undo").onclick = undoStep;
    el("rail-cancel").onclick = show;
    el("rail-ok").onclick = confirm;
    if (base) el("rail-remove").onclick = () => remove(e, null);
  }

  function undoStep() {
    const last = editor?.undo.pop();
    if (!editor || !last) return;
    Object.assign(editor, last, { moving: null });
    if (editor.section !== null && !editor.draft.tracks[editor.section]) editor.section = null;
    if (editor.draft.stops.length < 2) editor.head = false;
    render();
  }

  /** 焼失などで元の路線が変わっていれば、編集をやめる。 */
  function stale(e: Editor): boolean {
    if (!e.base || rail().lines.includes(e.base)) return false;
    toast("駅がなくなり、編集中の路線が変わりました。もう一度選んでください");
    show();
    return true;
  }

  function confirm() {
    const e = editor;
    if (!e || stale(e)) return;
    if (e.pending.length) return toast("経由点の先にある駅を選んでください");
    const shown = quoteDraft(rail(), e.draft).cost;
    const refusal = city().buildRail(e.draft, shown);
    if (refusal) {
      toast(
        refusal.reason === "fault"
          ? `区間${refusal.index + 1}　${MESSAGES[refusal.fault]}`
          : {
              incomplete: "駅を2つ以上選んでください",
              name: "路線名が空か、他の路線と同じです",
              locked: "今は鉄道を編集できません",
              gone: "編集中の路線がなくなりました",
              cost: "見積もりが変わりました。もう一度確認してください",
              money: "資金が不足しています",
            }[refusal.reason],
      );
      cached = null;
      return render();
    }
    toast(e.base ? "路線を変更しました" : "路線を建設しました");
    host.changed();
    show();
  }

  /** 路線全体か1区間の撤去。消える範囲を示してから反映する。 */
  function remove(e: Editor, index: number | null) {
    if (!e.base || stale(e)) return;
    if (e.undo.length || e.pending.length) return toast("先に変更を確定するか、取り消してください");
    const { base } = e;
    const tracks = e.draft.tracks.filter((_, i) => index === null || i === index);
    const length = tracks.reduce((sum, t) => sum + trackLength(t), 0);
    const next = () =>
      index === null ? removeLine(rail(), base.id) : cutTrack(rail(), base.id, index);
    const others = new Set(rail().lines);
    const parts = next().lines.filter((l) => !others.has(l));
    host.modal(
      index === null ? "路線を撤去しますか？" : "区間を撤去しますか？",
      `<p id="rail-effect"></p><p>建設費は戻りません。駅は残ります。</p><button id="rail-yes">撤去する</button> <button id="rail-no">戻る</button>`,
    );
    el("rail-effect").textContent =
      `${base.name}　${tracks.length}区間・${length}マスを撤去します。` +
      (index === null
        ? ""
        : parts.length
          ? `残る路線：${parts.map((l) => `${l.name}（${l.stops.length}駅）`).join("、")}`
          : "残る区間がないため、路線もなくなります。");
    el("rail-no").onclick = host.closeModal;
    el("rail-yes").onclick = () => {
      host.closeModal();
      if (stale(e)) return;
      city().engine.rail = next();
      host.changed();
      show();
    };
  }

  /** 地表の位置と、高架駅が見えている位置の両方から駅を探す。 */
  function locate(x: number, y: number): NonNullable<typeof cursor> {
    const ground = world.point(x, y);
    const deck = world.point(x, y, RAIL_MODEL.deckHeight);
    const above = stationAt(sites(), Math.round(deck.x), Math.round(deck.z));
    const isServed =
      above &&
      [...rail().lines, ...(editor ? [editor.draft] : [])].some((l) =>
        l.stops.some((p) => samePoint(p, above)),
      );
    return {
      station:
        stationAt(sites(), Math.round(ground.x), Math.round(ground.z)) ?? (isServed ? above : null),
      ground: { x: Math.round(ground.x - 0.5), z: Math.round(ground.z - 0.5) },
    };
  }

  return {
    get open() {
      return open;
    },
    show,
    close,
    hover(x: number, y: number) {
      if (!editor) return;
      const next = locate(x, y);
      // 同じ格子点の上では、経路を探し直さない。
      const key = JSON.stringify(next);
      if (key === hovered) return;
      hovered = key;
      cursor = next;
      draw();
    },
    leave() {
      if (!cursor) return;
      cursor = null;
      hovered = "";
      draw();
    },
    click(x: number, y: number) {
      if (!editor || stale(editor)) return;
      cursor = locate(x, y);
      const result = attempt(editor, cursor);
      if (!result) {
        if (editor.section === null) toast(hint(editor));
        return;
      }
      if ("fault" in result) return toast(MESSAGES[result.fault]);
      change({ draft: result.draft, pending: result.pending });
      if (editor.section !== null) editor.moving = null;
      else if (cursor.station) editor.placing = false;
      cursor = null;
      render();
    },
    /** 月が進むか地図が変わったあとに、下書きを確かめ直す。 */
    refresh() {
      cached = null;
      if (!open) return;
      if (editor) {
        if (stale(editor)) return;
        // 入力中の路線名を失わないよう、問題が起きたときだけ作り直す。
        if (!draftFaults(rail(), sites(), editor.draft).length) return draw();
      }
      render();
    },
  };
}

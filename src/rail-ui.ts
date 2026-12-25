import type { City, ServiceTrial } from "./city";
import { RAIL_MODEL } from "./constants";
import {
  cutTrack,
  draftFaults,
  draftOf,
  lineUpkeep,
  NAME_LIMIT,
  quoteDraft,
  railSites,
  railUpkeep,
  removeLine,
  rerouteDraft,
  samePoint,
  stationAt,
  trackLength,
  type Rail,
  type RailDraft,
  type RailFault,
  type RailLine,
  type RailPoint,
  type RailSites,
} from "./rail";
import { attempt, change, openEditor, press, undo, type Cursor, type Editor } from "./rail-editor";
import {
  busiest,
  CROWDING,
  crowding,
  deniedText,
  lineAdvice,
  lineDenied,
  sectionUsage,
  trialText,
  usageText,
  worsened,
} from "./rail-usage";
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
const el = (id: string) => document.getElementById(id) as HTMLElement;
const fmt = (n: number) => n.toLocaleString("ja-JP");
const signed = (n: number) => (n < 0 ? "−" : "+") + "¥" + fmt(Math.abs(n));
const NOTE = `住宅側と職場側の駅がどちらも道路${RAIL_MODEL.walkReach}マス以内なら通えます。乗換は、同じ駅に停まる路線どうしで${RAIL_MODEL.maxTransfers}回までです`;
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
  let cursor: Cursor | null = null;
  let hovered = "";
  let cached: RailSites | null = null;

  const rail = (): Rail => city().engine.rail;
  const sites = () => (cached ??= railSites(city().engine.state.map));

  function start(line: RailLine | null) {
    const names = new Set(rail().lines.map((l) => l.name));
    let number = 1;
    while (names.has(`${number}号線`)) number++;
    editor = openEditor(
      line,
      line
        ? draftOf(rail(), line)
        : {
            id: null,
            name: `${number}号線`,
            color: RAIL_MODEL.colors[rail().lines.length % RAIL_MODEL.colors.length],
            stops: [],
            tracks: [],
          },
    );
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
    const trial = cursor && attempt(editor, rail(), sites(), cursor);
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
      arrows: draft.tracks.flatMap((track, i) =>
        (usageOf(editor, i) ?? []).map((way, back) => {
          const forward = samePoint(track.path[0], draft.stops[i]) === !back;
          const { color } = CROWDING[crowding(way)];
          const path = forward ? track.path : [...track.path].reverse();
          return { path, color, count: crowding(way) + 1 };
        }),
      ),
      labels: draft.stops.map((at, i) => ({ at, text: String(i + 1) })),
    });
  }

  /** 確定済みの線路の、先の駅へ向かう側と戻る側の利用。新しい区間は null。 */
  const usageOf = (e: Editor | null, i: number) => {
    const track = e?.draft.tracks[i];
    if (!e || !track || !world.commute) return null;
    return sectionUsage(track, e.draft.stops[i], world.commute);
  };
  /** 区間ごとの人数を書き直す。入力中の路線名を失わないよう、パネルは作り直さない。 */
  function showUsage(e: Editor) {
    panel.querySelectorAll<HTMLElement>("[data-usage]").forEach((box) => {
      const i = Number(box.dataset.usage);
      const usage = usageOf(e, i);
      box.replaceChildren();
      if (!usage) return box.append("人数は、確定すると分かります");
      usage.forEach((way, back) => {
        const row = document.createElement("span");
        row.dataset.crowding = String(crowding(way));
        row.textContent = `駅${i + 1 + back} → 駅${i + 2 - back}　${usageText(way)}`;
        box.append(row);
        if (e.section !== i) return;
        const detail = document.createElement("span");
        detail.textContent = deniedText(way);
        box.append(detail);
      });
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
    const { tracks, lines: lost, services } = city().railIssues;
    panel.innerHTML = `<h2>鉄道路線</h2><p class="rail-note">${NOTE}</p>
      ${locked ? `<p class="rail-alert">この鉄道データは新しい版で作られたため、編集できません。元のデータは残しています。</p>` : ""}
      ${tracks || lost ? `<p class="rail-alert">保存データを直しました。切断した区間 ${tracks}、除外した路線 ${lost}</p>` : ""}
      ${services ? `<p class="rail-alert">運行規模を読み取れない${services}路線を、標準に戻しました</p>` : ""}
      ${
        locked
          ? ""
          : enough
            ? `<button id="rail-new" class="main">新規路線</button>`
            : `<p>路線には駅が${RAIL_MODEL.minStations}つ必要です。今は${sites().stations.length}つです。</p><button id="rail-station" class="main">駅を建てる</button>`
      }
      <div id="rail-lines"></div>
      ${world.commute?.transferRiders ? `<small>乗り換える人は使う路線ごとに数えるため、合計は鉄道で通う${fmt(world.commute.railRiders)}人より多くなります</small>` : ""}
      <small>建設 ¥${fmt(RAIL_MODEL.buildCost)}／マス　維持費 月¥${fmt(RAIL_MODEL.upkeep)}／マス（増発で加算）<br>全路線の維持費 月¥${fmt(railUpkeep(rail()))}（公共予算100%）</small>
      <button id="rail-close">閉じる</button>`;
    // 路線名はプレイヤーの入力なので、HTMLとして扱わない。
    for (const line of lines) {
      const length = draftOf(rail(), line).tracks.reduce((sum, t) => sum + trackLength(t), 0);
      const button = document.createElement("button");
      button.className = "rail-line";
      button.style.setProperty("--line", line.color);
      const detail = document.createElement("small");
      const riders = world.commute?.lineRiders.get(line.id) ?? 0;
      const { name, seats } = RAIL_MODEL.services[line.service];
      detail.textContent = `${line.stops.length}駅・${length}マス・${name} ${fmt(seats)}人・通勤 ${fmt(riders)}人`;
      const peak = world.commute && busiest(line, rail(), world.commute);
      if (peak)
        detail.append(
          document.createElement("br"),
          `最も混む駅${peak.from} → 駅${peak.to}　${usageText(peak.section)}`,
        );
      const advice = world.commute && lineAdvice(line, rail(), world.commute);
      if (advice) {
        const note = document.createElement("strong");
        note.textContent = advice;
        detail.append(note);
      }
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
    const { draft, pending, head, placing, section, moving, base } = e;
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
          ? `<button id="rail-back">‹ 区間の一覧へ</button><div class="rail-usage" data-usage="${section}"></div>
             ${chosen.via.map((_, i) => `<div class="rail-row"><span>経由点${i + 1}</span><button data-move="${i}" class="${moving === i ? "on" : ""}">移動</button><button data-drop="${i}">削除</button></div>`).join("")}`
          : `${draft.stops.length > 1 ? `<div class="rail-row"><span>延ばす側</span><button data-head="1" class="${head ? "on" : ""}">始点側</button><button data-head="" class="${head ? "" : "on"}">終点側</button></div>` : ""}
             ${draft.tracks.map((t, i) => `<div class="rail-row"><button data-section="${i}">区間${i + 1}<small>駅${i + 1} – 駅${i + 2}・${trackLength(t)}マス</small></button>${base ? `<button data-cut="${i}">撤去</button>` : ""}</div>${base ? `<div class="rail-usage" data-usage="${i}"></div>` : ""}`).join("")}
             ${base ? `<small>地図の矢印　${CROWDING.map(({ name }, i) => `${"›".repeat(i + 1)} ${name}`).join("　")}<br>定員は駅間ごとに片方向 月${fmt(RAIL_MODEL.services[base.service].seats)}人（${RAIL_MODEL.services[base.service].name}）。人数は確定済みの路線のものです</small><button id="rail-service">運行設定<small>増発・減便</small></button>` : ""}`
      }
      <button id="rail-place" class="${placing ? "on" : ""}" aria-pressed="${placing}" ${draft.stops.length ? "" : "disabled"}>経由点を追加${pending.length ? `（${pending.length}）` : ""}</button>
      <div class="rail-total"><span>駅数<b>${draft.stops.length}</b></span><span>総延長<b>${quote.length}マス</b></span><span>建設費<b>¥${fmt(quote.cost)}</b></span><span>月間維持費<b>${signed(quote.upkeepChange)}</b></span></div>
      <div class="rail-row"><button id="rail-undo" ${e.undo.length ? "" : "disabled"}>ひとつ戻す</button><button id="rail-cancel">取消</button><button id="rail-ok" class="main">確定</button></div>
      ${base ? `<button id="rail-remove">路線を撤去</button>` : ""}`;

    const each = (key: string, action: (value: string) => void) =>
      panel
        .querySelectorAll<HTMLElement>(`[data-${key}]`)
        .forEach((b) => (b.onclick = () => action(b.dataset[key] ?? "")));
    showUsage(e);
    const name = el("rail-name") as HTMLInputElement;
    name.value = draft.name;
    name.onchange = () => {
      change(e, { draft: { ...e.draft, name: name.value } });
      // ここで作り直すと、同時に押したボタンのクリックが失われる。
      (el("rail-undo") as HTMLButtonElement).disabled = false;
    };
    each("color", (color) => {
      change(e, { draft: { ...e.draft, color } });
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
      change(e, { draft: result.draft });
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
    el("rail-undo").onclick = () => {
      if (undo(e)) render();
    };
    el("rail-cancel").onclick = show;
    el("rail-ok").onclick = confirm;
    if (base) el("rail-remove").onclick = () => remove(e, null);
    if (base && !chosen) el("rail-service").onclick = () => serve(e);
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

  /** 運行規模を選び、確定前に今の街での効果と費用を比べる。開いている間は月が進まない。 */
  function serve(e: Editor) {
    if (!e.base || stale(e)) return;
    if (e.undo.length || e.pending.length) return toast("先に変更を確定するか、取り消してください");
    const line = e.base;
    const now = world.commute ?? city().commute();
    const cost = (service: number) =>
      Math.round((lineUpkeep(rail(), line, service) * city().budget) / 100);
    const peakOf = (commute: typeof now) => {
      const peak = busiest(line, rail(), commute);
      return peak
        ? `駅${peak.from} → 駅${peak.to}　${usageText(peak.section)}`
        : "利用者はいません";
    };
    let trial: ServiceTrial | null = null;
    const choose = (service: number) => {
      trial = service === line.service ? null : city().tryService(line, service);
      const after = trial?.commute ?? null;
      const { services } = RAIL_MODEL;
      host.modal(
        "運行設定",
        `<p id="service-line"></p>
        <div class="service-options" role="group" aria-label="運行規模">${services
          .map(
            ({ name, seats }, i) =>
              `<button data-service="${i}" aria-pressed="${i === service}" class="${i === service ? "on" : ""}">${name}${i === line.service ? "（現在）" : ""}<small>定員 ${fmt(seats)}人<br>月¥${fmt(cost(i))}</small></button>`,
          )
          .join("")}</div>
        <table class="service-table"><thead><tr><th></th><th>現在</th>${after ? "<th>変更後の試算</th>" : ""}</tr></thead><tbody>${[
          ["路線の月額", (_: typeof now, i: number) => `¥${fmt(cost(i))}`] as const,
          ["最も混む駅間", (c: typeof now) => peakOf(c)] as const,
          ["この路線で乗れない人", (c: typeof now) => `${fmt(lineDenied(line, c))}人`] as const,
          ["街全体で通勤できる人", (c: typeof now) => `${fmt(c.commuters)}人`] as const,
        ]
          .map(
            ([label, text]) =>
              `<tr><th>${label}</th><td>${text(now, line.service)}</td>${after ? `<td>${text(after, service)}</td>` : ""}</tr>`,
          )
          .join("")}</tbody></table>
        <p id="service-effect" aria-live="polite"></p><ul id="service-worse"></ul>
        <small>定員は駅間ごとに片方向の1か月分です。月額は公共予算${city().budget}%での額で、次の決算から変わります。初期費用はかかりません。道路の維持費や税収の変化は含みません。</small>
        <p class="service-actions"><button id="service-ok" class="main" ${after ? "" : "disabled"}>変更を確定</button> <button id="service-no">取消</button></p>`,
      );
      // 路線名はプレイヤーの入力なので、HTMLとして扱わない。
      el("service-line").textContent = line.name;
      el("service-effect").textContent = after
        ? trialText(line, rail(), now, after, cost(service) - cost(line.service))
        : "運行規模を選ぶと、変更後の人数を試算します。";
      const list = el("service-worse");
      const worse = after ? worsened(rail(), now, after) : [];
      for (const { line: at, from, to, section, more } of worse.slice(0, 3)) {
        const item = document.createElement("li");
        item.textContent = `${at.name}　駅${from} → 駅${to}が満員（${fmt(section.riders)}人）${more > 0 ? `　乗れない人 +${fmt(more)}人` : ""}`;
        list.append(item);
      }
      if (worse.length > 3) {
        const item = document.createElement("li");
        item.textContent = `ほかに${fmt(worse.length - 3)}か所`;
        list.append(item);
      }
      list.hidden = !worse.length;
      document
        .querySelectorAll<HTMLElement>("[data-service]")
        .forEach((b) => (b.onclick = () => choose(Number(b.dataset.service))));
      el("service-no").onclick = host.closeModal;
      el("service-ok").onclick = () => {
        if (!trial) return;
        const refusal = city().setService(trial);
        host.closeModal();
        if (refusal) {
          toast(
            refusal === "locked"
              ? "今は鉄道を編集できません"
              : "街の状況が変わりました。もう一度、運行設定を開いてください",
          );
          return show();
        }
        toast(`${line.name}を${services[service].name}運行にしました`);
        host.changed();
        const updated = rail().lines.find(({ id }) => id === line.id);
        if (updated) start(updated);
        else show();
      };
    };
    // 乗れない人がいる路線は、1段階上の効果から見せる。
    const next = line.service + 1;
    choose(lineDenied(line, now) && next < RAIL_MODEL.services.length ? next : line.service);
  }

  /** 地表の位置と、高架駅が見えている位置の両方から駅を探す。 */
  function locate(x: number, y: number): Cursor {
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
      const result = press(editor, rail(), sites(), cursor);
      if (!result) {
        if (editor.section === null) toast(hint(editor));
        return;
      }
      if ("fault" in result) return toast(MESSAGES[result.fault]);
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
        if (!draftFaults(rail(), sites(), editor.draft).length) {
          showUsage(editor);
          return draw();
        }
      }
      render();
    },
  };
}

import type { Commute, RailSection } from "./commute";
import { RAIL_MODEL } from "./constants";
import { samePoint, type Rail, type RailLine, type RailPoint } from "./rail";

/** 区間と向きの混み具合。路線の色と紛れないよう、地図では矢印の数、一覧では言葉でも示す。 */
export const CROWDING = [
  { name: "余裕", color: "#ffffff" },
  { name: "混雑", color: "#ffd500" },
  { name: "満員", color: "#ff4df0" },
] as const;

const fmt = (n: number) => n.toLocaleString("ja-JP");

/** CROWDING の番号。割合の丸めに左右されないよう、人数で決める。 */
export function crowding({ riders, seats }: Pick<RailSection, "riders" | "seats">): 0 | 1 | 2 {
  if (riders >= seats) return 2;
  return riders * 100 >= seats * RAIL_MODEL.busyRate ? 1 : 0;
}

/** 切り捨てるため、満員になるまで100%と表示しない。 */
export const crowdRate = ({ riders, seats }: Pick<RailSection, "riders" | "seats">) =>
  Math.floor((100 * riders) / seats);

export const usageText = (section: RailSection) =>
  `${fmt(section.riders)} / ${fmt(section.seats)}人（${crowdRate(section)}%）${CROWDING[crowding(section)].name}`;

export function deniedText({ denied, rerouted }: RailSection) {
  if (!denied) return "乗れなかった人はいません";
  const results = [
    rerouted && `${fmt(rerouted)}人は別の経路か職場で通勤`,
    denied - rerouted && `${fmt(denied - rerouted)}人は通勤できませんでした`,
  ].filter(Boolean);
  return `希望した${fmt(denied)}人が乗れず、${results.join("、")}`;
}

/** 停車順で前の駅から次の駅へ、その逆の順に並べた利用。計算前の線路は null。 */
export function sectionUsage(
  { from, id }: { from: RailPoint; id: number | null },
  stop: RailPoint,
  { railSections }: Pick<Commute, "railSections">,
): [RailSection, RailSection] | null {
  const ways = id === null ? undefined : railSections.get(id);
  if (!ways) return null;
  return samePoint(from, stop) ? ways : [ways[1], ways[0]];
}

/** 路線でいちばん混む駅間と向き。駅の番号は停車順で1から。誰も乗らなければ null。 */
export function busiest(line: RailLine, rail: Pick<Rail, "tracks">, commute: Commute) {
  let best: { from: number; to: number; section: RailSection } | null = null;
  line.tracks.forEach((id, i) => {
    const track = rail.tracks.find((t) => t.id === id);
    const usage = track && sectionUsage(track, line.stops[i], commute);
    usage?.forEach((section, way) => {
      const now = best?.section ?? { riders: 0, denied: 0 };
      if ((section.riders - now.riders || section.denied - now.denied) > 0)
        best = { from: i + 1 + way, to: i + 2 - way, section };
    });
  });
  return best as { from: number; to: number; section: RailSection } | null;
}

/** 満員で最初の希望の経路に乗れなかった、全市の人数。 */
export const deniedRiders = ({ railSections }: Pick<Commute, "railSections">) =>
  [...railSections.values()].flat().reduce((sum, { denied }) => sum + denied, 0);

/** 満員で乗れなかった人のうち、この路線の区間で断られた人数。 */
export const lineDenied = ({ tracks }: RailLine, { railSections }: Pick<Commute, "railSections">) =>
  tracks.flatMap((id) => railSections.get(id) ?? []).reduce((sum, { denied }) => sum + denied, 0);

/** 一覧に出す案内。増発しても通える人が増えそうにない路線には勧めない。 */
export function lineAdvice(line: RailLine, rail: Pick<Rail, "tracks">, commute: Commute) {
  const peak = busiest(line, rail, commute);
  if (!peak || !crowding(peak.section)) return "";
  const denied = lineDenied(line, commute);
  if (!denied) return `${CROWDING[crowding(peak.section)].name}（乗り残しなし）`;
  return line.service < RAIL_MODEL.services.length - 1
    ? `乗れない人 ${fmt(denied)}人・増発を検討`
    : `乗れない人 ${fmt(denied)}人・最大運行中。別の路線や道路を検討`;
}

export type Worsened = {
  line: RailLine;
  from: number;
  to: number;
  section: RailSection;
  more: number;
};

/**
 * 運行規模を変えると詰まる駅間と向き。新たに満員になるか、満員のまま乗れない人が増える所。
 * 乗れない人の増え方が大きい順。同じなら路線と停車順。
 */
export function worsened(
  { lines, tracks }: Pick<Rail, "tracks" | "lines">,
  before: Pick<Commute, "railSections">,
  after: Pick<Commute, "railSections">,
): Worsened[] {
  const byId = new Map(tracks.map((track) => [track.id, track]));
  const found: Worsened[] = [];
  for (const line of lines)
    line.tracks.forEach((id, i) => {
      const track = byId.get(id);
      const was = track && sectionUsage(track, line.stops[i], before);
      const now = track && sectionUsage(track, line.stops[i], after);
      now?.forEach((section, way) => {
        const old = was?.[way];
        if (!old || crowding(section) < 2) return;
        const more = section.denied - old.denied;
        if (crowding(old) < 2 || more > 0)
          found.push({ line, from: i + 1 + way, to: i + 2 - way, section, more });
      });
    });
  return found.sort((a, b) => b.more - a.more);
}

/** 試算の結果を短くまとめる。cost は月額の差で、公共予算を反映した額。 */
export function trialText(
  line: RailLine,
  rail: Pick<Rail, "tracks">,
  before: Commute,
  after: Commute,
  cost: number,
) {
  const gain = after.commuters - before.commuters;
  const [was, now] = [before, after].map((commute) => lineDenied(line, commute));
  const money = cost < 0 ? `月¥${fmt(-cost)}の節約で` : `月¥${fmt(cost)}の追加で`;
  const people =
    gain > 0
      ? `今の街ならあと${fmt(gain)}人が通勤できます。`
      : gain < 0
        ? `今の街なら通勤できる人が${fmt(-gain)}人減ります。`
        : "通勤できる人数は変わりません。";
  const notes = [`${money}、${people}`];
  if (was && !now) notes.push("この路線の乗り残しは解消します。");
  else if (now) notes.push(`この路線では${fmt(now)}人が乗れません。`);
  else if (!gain && cost > 0) notes.push("余裕を増やす効果のみです。");
  const [crowded, crowds] = [before, after].map((commute) => {
    const peak = busiest(line, rail, commute);
    return peak !== null && crowding(peak.section) > 0;
  });
  if (crowds && !now) notes.push(crowded ? "混雑は続きます。" : "混雑が発生します。");
  return notes.join("");
}

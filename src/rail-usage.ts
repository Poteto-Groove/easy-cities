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
export function crowding({ riders }: RailSection): 0 | 1 | 2 {
  const { seats, busyRate } = RAIL_MODEL;
  if (riders >= seats) return 2;
  return riders * 100 >= seats * busyRate ? 1 : 0;
}

/** 切り捨てるため、満員になるまで100%と表示しない。 */
export const crowdRate = ({ riders }: RailSection) => Math.floor((100 * riders) / RAIL_MODEL.seats);

export const usageText = (section: RailSection) =>
  `${fmt(section.riders)} / ${fmt(RAIL_MODEL.seats)}人（${crowdRate(section)}%）${CROWDING[crowding(section)].name}`;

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

type Spot = { x: number; y: number };

/** ひねりとみなす角度（ラジアン）。広げるときの、小さな傾きでは回さない。 */
const TURN_SLOP = 0.17;

/** 2本の指が動いた分。from と to は指の中点、spread は間隔の比、turn は画面上で時計回りの角度。 */
export type Pinch = { from: Spot; to: Spot; spread: number; turn: number };

const middle = ([a, b]: [Spot, Spot]): Spot => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/**
 * 地図に触れている指を数える。2本目が触れたら地図の操作とし、全部の指が離れるまで続ける。
 * 1本だけ残った指で、続けて建てたり動かしたりしない。
 */
export function trackFingers() {
  const fingers = new Map<number, Spot>();
  let active = false;
  let turned = 0;
  const pair = (): [Spot, Spot] | null => {
    const [a, b] = fingers.values();
    return fingers.size === 2 ? [a, b] : null;
  };
  return {
    /** 2本以上の指で操作している間か。 */
    get active() {
      return active;
    },
    /** first は、画面のどこにも、ほかの指が触れていないか。 */
    down(id: number, spot: Spot, first: boolean) {
      // 離れた知らせが届かなかった指を、数え続けない。
      if (first) fingers.clear();
      fingers.set(id, spot);
      active = !first;
      turned = 0;
    },
    /** 地図の外に別の指が触れた。地図の指は、離れるまで建設や選択に使わない。 */
    outside() {
      if (fingers.size) active = true;
    },
    move(id: number, spot: Spot): Pinch | null {
      if (!fingers.has(id)) return null;
      const before = pair();
      fingers.set(id, spot);
      const after = pair();
      if (!before || !after) return null;
      const [p, q] = [before, after].map(([a, b]) => ({ x: b.x - a.x, y: b.y - a.y }));
      // 指が重なると、間隔の比が極端になる。
      const [near, far] = [p, q].map(({ x, y }) => Math.max(24, Math.hypot(x, y)));
      const angle = Math.atan2(p.x * q.y - p.y * q.x, p.x * q.x + p.y * q.y);
      const turning = Math.abs(turned) >= TURN_SLOP;
      if (!turning) turned += angle;
      return {
        from: middle(before),
        to: middle(after),
        spread: far / near,
        turn: turning ? angle : 0,
      };
    },
    up(id: number) {
      fingers.delete(id);
      if (!fingers.size) active = false;
      turned = 0;
    },
  };
}

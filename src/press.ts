type Spot = { x: number; y: number };

/** 押した位置からこの距離（CSSピクセル）以上動いたら、クリックではなく移動とみなす。 */
const CLICK_SLOP = 5;

/** 押した位置の近くか。手ぶれと移動を分ける。 */
export const nearPress = (press: Spot, now: Spot) =>
  Math.hypot(now.x - press.x, now.y - press.y) < CLICK_SLOP;

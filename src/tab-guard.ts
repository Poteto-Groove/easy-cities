/**
 * 街を保存できるタブを、同じブラウザの中で1つにする。
 * 古いタブを閉じたときに、別のタブで進めた街を上書きしないため。
 */
const LOCK = "easy-cities-3d-tab";
/** いま保存できるタブの目印。ロックを奪われたことを、知らせが届く前でも調べられるようにする。 */
const MARK = "easy-cities-3d-v2-tab";
/** 相手のタブが止まっていて返事をしないとき、奪うまでに待つ時間（ミリ秒）。 */
const PATIENCE = 3000;

/** 遊べない理由。開いたときに別のタブがあった、別のタブに譲った、相手が街を保存できず譲れない。 */
export type Away = "busy" | "taken" | "refused";
export type TabHooks = {
  /** 別のタブに譲る前に街を保存する。保存できなければ false を返し、譲らない。 */
  handOver: () => boolean;
  onOwn: () => void;
  onAway: (reason: Away) => void;
};
type Channel = {
  postMessage: (data: "ask" | "refuse") => void;
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
};
export type TabEnvironment = {
  id: string;
  locks: Pick<LockManager, "request">;
  channel: Channel;
  storage: Pick<Storage, "getItem" | "setItem">;
};
export type TabGuard = {
  /** このタブが保存してよいか。 */
  holds: () => boolean;
  /** 空いていれば、このタブで遊べるようにする。 */
  start: () => void;
  /** 別のタブに譲ってもらう。返事がなければ奪う。 */
  take: () => void;
  /** 閉じるときに手放す。 */
  leave: () => void;
};

function browser(): TabEnvironment | null {
  try {
    if (!("locks" in navigator) || !("BroadcastChannel" in globalThis)) return null;
    return {
      id: crypto.randomUUID(),
      locks: navigator.locks,
      channel: new BroadcastChannel(LOCK),
      storage: localStorage,
    };
  } catch {
    return null;
  }
}

/** 必要な機能がないブラウザでは、タブを区別せず、いつでも保存できるものとする。 */
export function guardTab(hooks: TabHooks, env = browser()): TabGuard {
  if (!env) return { holds: () => true, start: hooks.onOwn, take: hooks.onOwn, leave: () => {} };
  const { id, locks, channel, storage } = env;
  let release: (() => void) | null = null;
  let marked = false;
  let waiting: { abort: AbortController; timer: ReturnType<typeof setTimeout> } | null = null;

  const stopWaiting = () => {
    if (waiting) clearTimeout(waiting.timer);
    waiting?.abort.abort();
    waiting = null;
  };
  const leave = () => {
    stopWaiting();
    release?.();
    release = null;
  };
  const request = (options: LockOptions) => {
    let mine: (() => void) | null = null;
    locks
      .request(LOCK, options, (lock) => {
        if (!lock) return hooks.onAway("busy");
        if (waiting) clearTimeout(waiting.timer);
        waiting = null;
        try {
          storage.setItem(MARK, id);
          marked = true;
        } catch {
          marked = false; // 空きがなくても、ロックだけで区別する。
        }
        return new Promise<void>((resolve) => {
          release = mine = resolve;
          hooks.onOwn();
        });
      })
      .catch(() => {
        // 待つのをやめたときも来る。持っていたロックを奪われたときだけ知らせる。
        if (!mine || release !== mine) return;
        release = null;
        hooks.onAway("taken");
      });
  };

  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (data === "ask" && release) {
      if (!hooks.handOver()) return channel.postMessage("refuse");
      leave();
      hooks.onAway("taken");
    } else if (data === "refuse" && waiting) {
      stopWaiting();
      hooks.onAway("refused");
    }
  };

  return {
    holds() {
      if (!release) return false;
      try {
        return !marked || storage.getItem(MARK) === id;
      } catch {
        return true;
      }
    },
    start() {
      if (!release) request({ ifAvailable: true });
    },
    take() {
      if (release || waiting) return;
      const abort = new AbortController();
      const timer = setTimeout(() => {
        stopWaiting();
        request({ steal: true });
      }, PATIENCE);
      waiting = { abort, timer };
      request({ signal: abort.signal });
      channel.postMessage("ask");
    },
    leave,
  };
}

/**
 * 遊んで保存できるタブを、同じブラウザの中で1つにする。
 * 古いタブを閉じたときに、別のタブで進めた街を上書きしないため。
 */
const NAME = "easy-cities-3d-tab";
/** 譲ってもらえるまで、頼み直す間隔（ミリ秒）。 */
const RETRY = 3000;

/**
 * 遊べない理由。ほかのタブが使っている、相手が街を保存できず譲れない、
 * 相手から返事がない（待ち続ける）、ブラウザの機能が失敗した。
 */
export type Away = "busy" | "refused" | "slow" | "failed";
export type TabHooks = {
  /** 別のタブに譲るか、閉じる前に街を保存する。保存できなければ false を返し、譲らない。 */
  handOver: () => boolean;
  onOwn: () => void;
  onAway: (reason: Away) => void;
};
export type TabEnvironment = {
  locks: Pick<LockManager, "request" | "query">;
  channel: {
    postMessage: (data: "ask" | "refuse") => void;
    onmessage: ((event: MessageEvent<unknown>) => void) | null;
  };
};
export type TabGuard = {
  /** タブを1つに絞れるブラウザか。絞れなければ、クラウドと同期しない。 */
  exclusive: boolean;
  /** このタブが保存してよいか。 */
  holds: () => boolean;
  /** 空いていれば、このタブで遊べるようにする。 */
  start: () => void;
  /** 別のタブに譲ってもらう。奪わず、手放されるまで待つ。 */
  take: () => void;
  /**
   * 閉じるときに保存して手放す。待っていれば、待つのをやめる。
   * 保存できなければ手放さず、false を返す。「戻る」で開き直したときに、その街から続けるため。
   */
  leave: () => boolean;
};

function browser(): TabEnvironment | null {
  try {
    if (!("locks" in navigator) || !("BroadcastChannel" in globalThis)) return null;
    return { locks: navigator.locks, channel: new BroadcastChannel(NAME) };
  } catch {
    return null;
  }
}

/** 必要な機能がないブラウザでは、タブを区別せず、いつでも保存できるものとする。 */
export function guardTab(hooks: TabHooks, env = browser()): TabGuard {
  if (!env)
    return {
      exclusive: false,
      holds: () => true,
      start: hooks.onOwn,
      take: hooks.onOwn,
      leave: hooks.handOver,
    };
  const { locks, channel } = env;
  let release: (() => void) | null = null;
  let waiting: { abort: AbortController; timer: ReturnType<typeof setInterval> } | null = null;

  const stopWaiting = () => {
    if (!waiting) return;
    clearInterval(waiting.timer);
    waiting.abort.abort();
    waiting = null;
  };
  const drop = () => {
    stopWaiting();
    release?.();
    release = null;
  };
  const request = (options: LockOptions) => {
    locks
      .request(NAME, options, (lock) => {
        if (!lock) return hooks.onAway("busy");
        // 待つのをやめるのと、譲られるのが重なった。使わずに返す。
        if (options.signal?.aborted) return;
        if (waiting) clearInterval(waiting.timer);
        waiting = null;
        return new Promise<void>((resolve) => {
          release = resolve;
          try {
            hooks.onOwn();
          } catch (error) {
            // ロックは例外とともに手放される。持っているつもりで保存を続けない。
            release = null;
            throw error;
          }
        });
      })
      .catch(() => {
        if (options.signal?.aborted || release) return;
        stopWaiting();
        hooks.onAway("failed");
      });
  };

  /** 待っているタブがあれば譲る。用が済んだ後に遅れて届いた頼みで手放すと、遊べるタブがなくなる。 */
  const answer = async () => {
    const { pending = [] } = await locks.query();
    if (!release || !pending.some(({ name }) => name === NAME)) return;
    if (!hooks.handOver()) return channel.postMessage("refuse");
    drop();
    hooks.onAway("busy");
  };

  channel.onmessage = ({ data }) => {
    if (data === "ask" && release) {
      // 調べられなければ譲らない。相手は頼み直す。
      answer().catch(() => {});
    } else if (data === "refuse" && waiting) {
      stopWaiting();
      hooks.onAway("refused");
    }
  };

  return {
    exclusive: true,
    holds: () => release !== null,
    start() {
      if (!release && !waiting) request({ ifAvailable: true });
    },
    take() {
      if (release || waiting) return;
      const abort = new AbortController();
      const timer = setInterval(() => {
        hooks.onAway("slow");
        channel.postMessage("ask");
      }, RETRY);
      waiting = { abort, timer };
      request({ signal: abort.signal });
      channel.postMessage("ask");
    },
    leave() {
      if (release && !hooks.handOver()) return false;
      drop();
      return true;
    },
  };
}

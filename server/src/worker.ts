/** Cloudflare Workers の入口と、1時間ごとの容量と回数の確認（仕様7章）。 */
import app, { type Deps } from "./app.ts";
import { CAPACITY_BYTES, DAY, limitOf, Store } from "./store.ts";

const LEVELS = [50, 75, 90];
const CLOSE_LEVEL = 90;

/** 無料プランの1日の上限。どれもアカウント全体で数える。 */
const DAILY = {
  written: { name: "D1 の書き込み（今日）", limit: 100_000, unit: "行" },
  read: { name: "D1 の読み取り（今日）", limit: 5_000_000, unit: "行" },
  requests: { name: "Worker の要求（今日）", limit: 100_000, unit: "回" },
} as const;
type Usage = Record<keyof typeof DAILY, number>;

type CheckDeps = Pick<Deps, "store" | "fetch" | "now" | "log"> & {
  webhook: string;
  accountId: string;
  analyticsToken: string;
};

const now = () => Math.floor(Date.now() / 1000);
const log: Deps["log"] = (entry) => console.error(JSON.stringify(entry));
const closed = async (store: Store) => (await store.size()) > (CAPACITY_BYTES * CLOSE_LEVEL) / 100;

/** 復元のために API を止めているか。0 と書いてあるときだけ動かす。 */
const stopped = (env: Pick<Env, "API_STOPPED">) => env.API_STOPPED !== "0";
/** ゲームは、クラウドにつながらないときと同じく、端末に保存しながら間をあけて試し直す。 */
const stoppedResponse = () =>
  Response.json(
    { error: "stopped" },
    { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "600" } },
  );

export default {
  fetch(request, env) {
    if (stopped(env)) return stoppedResponse();
    const store = new Store(env.DB);
    const deps: Deps = {
      store,
      origin: env.APP_ORIGIN,
      signingKey: env.SIGNING_KEY,
      clients: {
        google: { id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET },
        discord: { id: env.DISCORD_CLIENT_ID, secret: env.DISCORD_CLIENT_SECRET },
        github: { id: env.GITHUB_CLIENT_ID, secret: env.GITHUB_CLIENT_SECRET },
      },
      fetch: (input, init) => fetch(input, init),
      now,
      random: (bytes) => crypto.getRandomValues(new Uint8Array(bytes)),
      registrationClosed: () => closed(store),
      log,
    };
    return app.fetch(request, deps);
  },
  async scheduled(_controller, env) {
    // 復元の途中の表を、書き換えない。
    if (stopped(env)) return;
    await hourly({
      store: new Store(env.DB),
      fetch: (input, init) => fetch(input, init),
      now,
      log,
      webhook: env.ALERT_WEBHOOK_URL,
      accountId: env.ANALYTICS_ACCOUNT_ID,
      analyticsToken: env.ANALYTICS_TOKEN,
    });
  },
} satisfies ExportedHandler<Env>;

/** 期限切れの行を消し、容量と今日の回数を調べる。1つが失敗しても、残りは続ける。 */
export async function hourly(deps: CheckDeps): Promise<void> {
  const time = deps.now();
  let exhausted = false;
  const attempt = async (step: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (error) {
      deps.log({ event: `hourly-${step}`, reason: reasonOf(error) });
      if (limitOf(error)) exhausted = true;
    }
  };
  const steps = {
    purge: () => deps.store.purge(time),
    capacity: async () => {
      const size = await deps.store.size();
      const text = `データベースの容量：${mega(size)} / ${mega(CAPACITY_BYTES)}`;
      // 段階を下回ったら印が外れ、次に超えたときにまた知らせる。
      await alert(deps, "capacity", size / CAPACITY_BYTES, 0, text, time);
    },
    usage: async () => {
      const usage = await dailyUsage(deps, time);
      const today = time - (time % DAY);
      for (const kind of Object.keys(DAILY) as (keyof Usage)[]) {
        const { name, limit, unit } = DAILY[kind];
        const text = `${name}：${count(usage[kind])} / ${count(limit)}${unit}`;
        await attempt("usage", () => alert(deps, kind, usage[kind] / limit, today, text, time));
      }
    },
  };
  for (const [step, run] of Object.entries(steps)) await attempt(step, run);
  // 使い切ると、知らせた印を書けない。印に頼らず、使える状態に戻るまで毎時知らせる。
  if (exhausted)
    await attempt("exhausted", () =>
      notify(deps, "無料枠を使い切りました。クラウドへの保存が止まっています。"),
    );
}

const count = (value: number) => value.toLocaleString("en-US");
const mega = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)}MB`;

/** 自分で付けた理由と、無料枠の種類だけを残す。通知先の URL などが入りうるため、エラーの文は残さない。 */
class CheckError extends Error {}
const reasonOf = (error: unknown) =>
  limitOf(error) ??
  (error instanceof CheckError ? error.message : error instanceof Error ? error.name : "unknown");

/** 新しく超えた段階があれば、いちばん高いものを1回だけ知らせる。送れなければ印を外し、次の回に送り直す。 */
async function alert(
  deps: CheckDeps,
  kind: string,
  ratio: number,
  since: number,
  text: string,
  time: number,
): Promise<void> {
  const { store } = deps;
  const over = LEVELS.filter((level) => ratio * 100 > level);
  const fresh = await store.claimAlerts(kind, over, since, time);
  if (!fresh.length) return;
  const level = Math.max(...fresh);
  const closing = kind === "capacity" && level >= CLOSE_LEVEL ? "\n新しい登録を止めました。" : "";
  try {
    await notify(deps, `無料枠の${level}%を超えました。\n${text}${closing}`);
  } catch (error) {
    await store.releaseAlerts(kind, fresh);
    throw error;
  }
}

async function notify({ fetch, webhook }: CheckDeps, text: string): Promise<void> {
  await request(fetch, webhook, {
    content: `【Easy Cities】${text}`,
    allowed_mentions: { parse: [] },
  });
}

async function request(
  send: typeof fetch,
  url: string,
  body: object,
  token?: string,
): Promise<Response> {
  let response: Response;
  try {
    response = await send(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new CheckError("network");
  }
  if (!response.ok) throw new CheckError(`status-${response.status}`);
  return response;
}

/** 上限はアカウント全体に掛かるため、データベースや Worker の名前で絞らない。 */
const USAGE_QUERY = `query Usage($account: string!, $date: Date!, $start: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      d1AnalyticsAdaptiveGroups(limit: 1, filter: { date_geq: $date, date_leq: $date }) {
        sum { rowsRead rowsWritten }
      }
      workersInvocationsAdaptive(limit: 1, filter: { datetime_geq: $start, datetime_leq: $end }) {
        sum { requests }
      }
    }
  }
}`;

interface UsageAnswer {
  errors?: unknown[] | null;
  data?: {
    viewer: {
      accounts: {
        d1AnalyticsAdaptiveGroups: { sum: { rowsRead: number; rowsWritten: number } }[];
        workersInvocationsAdaptive: { sum: { requests: number } }[];
      }[];
    };
  } | null;
}

/** 今日（UTC）の行数と要求数。D1 の応答には1回分しか入らないため、Cloudflare の集計から読む。 */
async function dailyUsage(deps: CheckDeps, time: number): Promise<Usage> {
  const iso = (seconds: number) => new Date(seconds * 1000).toISOString().replace(".000Z", "Z");
  const start = iso(time - (time % DAY));
  const response = await request(
    deps.fetch,
    "https://api.cloudflare.com/client/v4/graphql",
    {
      query: USAGE_QUERY,
      variables: { account: deps.accountId, date: start.slice(0, 10), start, end: iso(time) },
    },
    deps.analyticsToken,
  );
  const answer = await response.json<UsageAnswer>().catch(() => null);
  const account = answer?.data?.viewer.accounts[0];
  if (!account || answer.errors?.length) throw new CheckError("analytics");
  const [d1] = account.d1AnalyticsAdaptiveGroups;
  const [workers] = account.workersInvocationsAdaptive;
  // その日にまだ使っていなければ、行が返らない。
  return {
    written: d1?.sum.rowsWritten ?? 0,
    read: d1?.sum.rowsRead ?? 0,
    requests: workers?.sum.requests ?? 0,
  };
}

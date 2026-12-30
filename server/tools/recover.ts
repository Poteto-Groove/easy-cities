/**
 * データベースの復元（仕様 docs/tasks/14-cloud-save.md の6章）。必ず docs/tasks/14-cloud-save-restore.md の順に使う。
 *
 *   npm run recover -- <backup | backup-journal | restore | rebuild> --env <dev | production> --database <名前> --file <パス> [--work <控えの番号>] [--local]
 *
 * 控えには利用者 ID が入る。リポジトリの外に置き、復元が済んだら消す。
 */
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { getPlatformProxy, unstable_readConfig } from "wrangler";
import { Store } from "../src/store.ts";
import { type BackupFile, isInside, parseBackup, strayRecord, type Target } from "./backup-file.ts";

const COMMANDS = ["backup", "backup-journal", "restore", "rebuild"] as const;
const ENVS = ["dev", "production"] as const;
const USAGE =
  "使い方: npm run recover -- <backup | backup-journal | restore | rebuild> --env <dev | production> --database <名前> --file <パス> [--work <控えの番号>] [--local]";

const server = fileURLToPath(new URL("..", import.meta.url));

function options() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      env: { type: "string" },
      database: { type: "string" },
      file: { type: "string" },
      work: { type: "string", default: "" },
      local: { type: "boolean", default: false },
    },
  });
  const command = COMMANDS.find((name) => name === positionals[0]);
  const env = ENVS.find((name) => name === values.env);
  const { database, file, local, work } = values;
  if (!command || positionals.length !== 1 || !env || !database || !file) throw new Error(USAGE);
  const path = resolve(realpathSync(dirname(resolve(file))), basename(file));
  if (isInside(realpathSync(resolve(server, "..")), path))
    throw new Error("控えには利用者 ID が入ります。リポジトリの外を指定してください。");
  return { command, env, database, path, local, work };
}

/** 設定から対象のデータベースを選び、名前を照合する。 */
function find(env: (typeof ENVS)[number], database: string, local: boolean) {
  const config = unstable_readConfig({
    config: resolve(server, "wrangler.jsonc"),
    ...(env === "dev" && { env }),
  });
  const binding = config.d1_databases.find((each) => each.binding === "DB");
  if (binding?.database_name !== database || !binding.database_id)
    throw new Error(
      `${env} のデータベースは ${binding?.database_name} です。${database} ではありません。`,
    );
  const target: Target = { database, id: binding.database_id, remote: !local };
  const { compatibility_date, account_id } = config;
  return { target, base: { name: "easy-cities-recover", compatibility_date, account_id } };
}

/** データベースだけの設定を作ってつなぐ。同時に動かしても混ざらないよう、設定は実行ごとに分ける。 */
async function connect({ target, base }: ReturnType<typeof find>) {
  const { database, id, remote } = target;
  const folder = resolve(server, ".wrangler");
  mkdirSync(folder, { recursive: true });
  const configPath = resolve(folder, `recover-${crypto.randomUUID()}.json`);
  const db = { binding: "DB", database_name: database, database_id: id, remote };
  writeFileSync(configPath, JSON.stringify({ ...base, d1_databases: [db] }), { flag: "wx" });
  try {
    const proxy = await getPlatformProxy<{ DB: D1Database }>({
      configPath,
      persist: { path: resolve(folder, "state/v3") },
      remoteBindings: remote,
    });
    const close = async () => {
      await proxy.dispose();
      rmSync(configPath);
    };
    return { db: proxy.env.DB, close };
  } catch (error) {
    rmSync(configPath);
    throw error;
  }
}

type Contents = Pick<BackupFile, "journal" | "people">;
async function read(store: Store, journalOnly: boolean): Promise<Contents> {
  if (journalOnly) return { journal: await store.journal(), people: null };
  const { journal, ...people } = await store.backup();
  return { journal, people };
}

async function backup(store: Store, target: Target, path: string, journalOnly: boolean) {
  const contents = await read(store, journalOnly);
  if (target.remote) {
    // 止める前に始まった要求が、控えた後に書き込んでいないかを確かめる。
    console.log("ほかの書き込みがないことを、1分待って確かめます。");
    await sleep(60_000);
    if (JSON.stringify(await read(store, journalOnly)) !== JSON.stringify(contents))
      throw new Error("控えている間に内容が変わりました。API が止まっているかを確かめてください。");
  }
  const work = crypto.randomUUID().slice(0, 8);
  const file: BackupFile = { target, work, takenAt: new Date().toISOString(), ...contents };
  // 前の控えを上書きしない。
  writeFileSync(path, JSON.stringify(file), { flag: "wx", mode: 0o600 });
  parseBackup(readFileSync(path, "utf8"), target, work, Date.now());
  const { people, journal } = contents;
  console.log(
    `控えました: アカウント ${people?.accounts.length ?? "なし"}、ログイン先 ${people?.identities.length ?? "なし"}、記録 ${journal.length}`,
  );
  console.log(`控えの番号: ${work}（復元した後の命令に --work ${work} を付ける）`);
}

async function recover(db: D1Database, store: Store, saved: BackupFile, whole: boolean) {
  const { journal, people } = saved;
  const restored = await store.journal();
  const last = restored.at(-1)?.seq ?? 0;
  if (strayRecord(restored, saved))
    throw new Error(
      "データベースに、控えにない記録があります。控えと復元した時点を確かめてください。",
    );
  const newTag = () => crypto.randomUUID();
  if (!whole) console.log(`やり直す記録: ${journal.filter(({ seq }) => seq > last).length} 件`);
  const orphans =
    whole && people
      ? await store.restore({ ...people, journal }, newTag)
      : await store.rebuild(journal, newTag);
  const { results } = await db
    .prepare(
      `SELECT (SELECT count(*) FROM accounts) AS accounts, (SELECT count(*) FROM identities) AS identities,
              (SELECT count(*) FROM saves) AS saves, (SELECT count(*) FROM sessions) AS sessions,
              (SELECT count(*) FROM pending) AS pending`,
    )
    .all<Record<string, number>>();
  console.log("今の行数:", results[0]);
  // 行数が同じでも、街だけが思ったより古いことがある。
  const latest = await db
    .prepare("SELECT max(saved_at) AS at FROM saves")
    .first<number | null>("at");
  console.log(
    `最新の街の保存時刻: ${latest === null ? "街がありません" : new Date(latest * 1000).toLocaleString("ja-JP", { timeZoneName: "short" })}`,
  );
  if (orphans)
    throw new Error(
      `ログイン先のないアカウントが ${orphans} 件あります。API を再開しないでください。`,
    );
  console.log("終わりました。ログイン先のないアカウントは0件です。");
}

async function main(): Promise<void> {
  const { command, env, database, path, local, work } = options();
  const found = find(env, database, local);
  const { target } = found;
  const writes = command === "restore" || command === "rebuild";
  // つなぐ前に、控えを使えることを確かめる。
  const saved = writes ? parseBackup(readFileSync(path, "utf8"), target, work, Date.now()) : null;
  if (command === "restore" && !saved?.people)
    throw new Error("この控えには記録しかありません。rebuild を使ってください。");
  console.log(`対象: ${database}（${local ? "手元" : "Cloudflare"}）`);
  const { db, close } = await connect(found);
  try {
    const store = new Store(db);
    if (saved) await recover(db, store, saved, command === "restore");
    else await backup(store, target, path, command === "backup-journal");
  } finally {
    await close();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  console.error("途中で止まりました。API は止めたままにしてください。");
  process.exitCode = 1;
}

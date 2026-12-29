/**
 * データベースの復元（仕様 docs/tasks/14-cloud-save.md の6章）。必ず docs/tasks/14-cloud-save-restore.md の順に使う。
 *
 *   npm run recover -- <backup | backup-journal | restore | rebuild> --env <dev | production> --database <名前> --file <パス> [--local]
 *
 * 控えには利用者 ID が入る。リポジトリの外に置き、復元が済んだら消す。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { getPlatformProxy, unstable_readConfig } from "wrangler";
import { Store } from "../src/store.ts";
import { type BackupFile, parseBackup } from "./backup-file.ts";

const COMMANDS = ["backup", "backup-journal", "restore", "rebuild"] as const;
const ENVS = ["dev", "production"] as const;
const USAGE =
  "使い方: npm run recover -- <backup | backup-journal | restore | rebuild> --env <dev | production> --database <名前> --file <パス> [--local]";

const server = fileURLToPath(new URL("..", import.meta.url));

function options() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      env: { type: "string" },
      database: { type: "string" },
      file: { type: "string" },
      local: { type: "boolean", default: false },
    },
  });
  const command = COMMANDS.find((name) => name === positionals[0]);
  const env = ENVS.find((name) => name === values.env);
  const { database, file, local } = values;
  if (!command || positionals.length !== 1 || !env || !database || !file) throw new Error(USAGE);
  const path = resolve(file);
  const inside = relative(resolve(server, ".."), path);
  if (!inside.startsWith("..") && !isAbsolute(inside))
    throw new Error("控えには利用者 ID が入ります。リポジトリの外を指定してください。");
  return { command, env, database, path, local };
}

/** 設定から対象のデータベースを選び、名前を照合してからつなぐ。 */
async function connect(env: (typeof ENVS)[number], database: string, local: boolean) {
  const config = unstable_readConfig({
    config: resolve(server, "wrangler.jsonc"),
    ...(env === "dev" && { env }),
  });
  const binding = config.d1_databases.find((each) => each.binding === "DB");
  if (binding?.database_name !== database)
    throw new Error(
      `${env} のデータベースは ${binding?.database_name} です。${database} ではありません。`,
    );
  // データベースだけの設定を作り、秘密の値や経路には触れない。
  const folder = resolve(server, ".wrangler");
  mkdirSync(folder, { recursive: true });
  const configPath = resolve(folder, "recover.json");
  const { compatibility_date, account_id } = config;
  writeFileSync(
    configPath,
    JSON.stringify({
      name: "easy-cities-recover",
      compatibility_date,
      account_id,
      d1_databases: [
        {
          binding: "DB",
          database_name: database,
          database_id: binding.database_id,
          remote: !local,
        },
      ],
    }),
  );
  return getPlatformProxy<{ DB: D1Database }>({
    configPath,
    persist: { path: resolve(folder, "state/v3") },
    remoteBindings: !local,
  });
}

async function main(): Promise<void> {
  const { command, env, database, path, local } = options();
  // つなぐ前に、控えを使えることを確かめる。
  const saved =
    command === "restore" || command === "rebuild"
      ? parseBackup(readFileSync(path, "utf8"), database)
      : null;
  if (command === "restore" && !saved?.people)
    throw new Error("この控えには記録しかありません。rebuild を使ってください。");
  const { env: bindings, dispose } = await connect(env, database, local);
  try {
    const store = new Store(bindings.DB);
    console.log(`対象: ${database}（${local ? "手元" : "Cloudflare"}）`);
    if (!saved) {
      const { journal, ...people } =
        command === "backup"
          ? await store.backup()
          : { journal: await store.journal(), accounts: null, identities: null };
      const file: BackupFile = {
        database,
        takenAt: new Date().toISOString(),
        journal,
        people: people.accounts && people.identities ? people : null,
      };
      // 前の控えを上書きしない。
      writeFileSync(path, JSON.stringify(file), { flag: "wx", mode: 0o600 });
      parseBackup(readFileSync(path, "utf8"), database);
      console.log(
        `控えました: アカウント ${people.accounts?.length ?? "なし"}、ログイン先 ${people.identities?.length ?? "なし"}、記録 ${journal.length}`,
      );
      return;
    }
    const newTag = () => crypto.randomUUID();
    const { journal, people } = saved;
    const orphans =
      command === "restore" && people
        ? await store.restore({ ...people, journal }, newTag)
        : await store.rebuild(journal, newTag);
    const { results } = await bindings.DB.prepare(
      `SELECT (SELECT count(*) FROM accounts) AS accounts, (SELECT count(*) FROM identities) AS identities,
              (SELECT count(*) FROM saves) AS saves, (SELECT count(*) FROM sessions) AS sessions,
              (SELECT count(*) FROM pending) AS pending`,
    ).all<Record<string, number>>();
    console.log("今の行数:", results[0]);
    if (orphans)
      throw new Error(
        `ログイン先のないアカウントが ${orphans} 件あります。API を再開しないでください。`,
      );
    console.log("終わりました。ログイン先のないアカウントは0件です。");
  } finally {
    await dispose();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  console.error("途中で止まりました。API は止めたままにしてください。");
  process.exitCode = 1;
}

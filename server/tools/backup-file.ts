/** 復元の前に控えたファイルの読み書き（仕様 docs/tasks/14-cloud-save.md の6章）。 */
import { isAbsolute, relative, sep } from "node:path";
import type { Backup, JournalRow } from "../src/store.ts";

const HOUR = 3_600_000;

/** 控えた相手。同じ名前でも、手元と Cloudflare、作り直したデータベースを区別する。 */
export interface Target {
  database: string;
  id: string;
  remote: boolean;
}

export interface BackupFile {
  target: Target;
  takenAt: string;
  journal: JournalRow[];
  /** accounts か identities を読めなかったときは null。 */
  people: Pick<Backup, "accounts" | "identities"> | null;
}

/** 途中で切れたファイル、別のデータベースの控え、前の作業の控えを断る。 */
export function parseBackup(text: string, target: Target, now: number): BackupFile {
  let file: Partial<BackupFile> | null;
  try {
    file = JSON.parse(text) as Partial<BackupFile> | null;
  } catch {
    throw new Error("控えのファイルを読めません。途中で切れている可能性があります。");
  }
  const { people } = file ?? {};
  const whole =
    typeof file?.takenAt === "string" &&
    typeof file.target === "object" &&
    file.target !== null &&
    Array.isArray(file.journal) &&
    (people === null || (Array.isArray(people?.accounts) && Array.isArray(people.identities)));
  if (!whole) throw new Error("控えのファイルの形が違います。");
  const { target: from, takenAt } = file as BackupFile;
  const name = ({ database, id, remote }: Target) =>
    `${remote ? "Cloudflare" : "手元"}の ${database}（${id}）`;
  if (name(from) !== name(target))
    throw new Error(`控えは ${name(from)} のものです。${name(target)} には使えません。`);
  const age = now - Date.parse(takenAt);
  if (!(age >= -HOUR && age <= 24 * HOUR))
    throw new Error(`控えは ${takenAt} のものです。24時間より前の控えは使えません。`);
  return file as BackupFile;
}

/** path が folder の中にあるか。どちらも、リンクをたどった後の絶対パスを渡す。 */
export function isInside(folder: string, path: string): boolean {
  const way = relative(folder, path);
  return way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

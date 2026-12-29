/** 復元の前に控えたファイルの読み書き（仕様 docs/tasks/14-cloud-save.md の6章）。 */
import type { Backup, JournalRow } from "../src/store.ts";

export interface BackupFile {
  /** 控えたデータベースの名前。別のデータベースに書き込まないために照合する。 */
  database: string;
  takenAt: string;
  journal: JournalRow[];
  /** accounts か identities を読めなかったときは null。 */
  people: Pick<Backup, "accounts" | "identities"> | null;
}

/** 途中で切れたファイルや、別のデータベースの控えを断る。 */
export function parseBackup(text: string, database: string): BackupFile {
  let file: Partial<BackupFile> | null;
  try {
    file = JSON.parse(text) as Partial<BackupFile> | null;
  } catch {
    throw new Error("控えのファイルを読めません。途中で切れている可能性があります。");
  }
  const { people } = file ?? {};
  const whole =
    typeof file?.takenAt === "string" &&
    Array.isArray(file.journal) &&
    (people === null || (Array.isArray(people?.accounts) && Array.isArray(people.identities)));
  if (!whole) throw new Error("控えのファイルの形が違います。");
  if (file?.database !== database)
    throw new Error(`控えは ${file?.database} のものです。${database} には使えません。`);
  return file as BackupFile;
}

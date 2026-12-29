import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { type BackupFile, isInside, parseBackup, strayRecord, type Target } from "./backup-file.ts";

const HOUR = 3_600_000;
const target: Target = { database: "easy-cities-dev", id: "id-1", remote: true };
const file: BackupFile = {
  target,
  work: "w1",
  takenAt: "2027-01-01T00:00:00.000Z",
  journal: [],
  people: { accounts: [], identities: [] },
};
const now = Date.parse(file.takenAt) + HOUR;

test("控えを読み戻せる。記録だけの控えも読める", () => {
  assert.deepEqual(parseBackup(JSON.stringify(file), target, "w1", now), file);
  const journalOnly = { ...file, people: null };
  assert.deepEqual(parseBackup(JSON.stringify(journalOnly), target, "w1", now), journalOnly);
});

test("手元の控え、作り直す前や別のデータベースの控え、前の日の控えを断る", () => {
  const text = JSON.stringify(file);
  for (const other of [{ remote: false }, { id: "id-2" }, { database: "easy-cities" }])
    assert.throws(() => parseBackup(text, { ...target, ...other }, "w1", now), /には使えません/);
  assert.throws(() => parseBackup(text, target, "w1", now + 24 * HOUR), /24時間より前/);
  assert.throws(() => parseBackup(text, target, "", now), /番号が違い/);
  const undated = JSON.stringify({ ...file, takenAt: "いつか" });
  assert.throws(() => parseBackup(undated, target, "w1", now), /24時間より前/);
});

test("途中で切れたファイルと、形の違うファイルを断る", () => {
  assert.throws(
    () => parseBackup(JSON.stringify(file).slice(0, -5), target, "w1", now),
    /途中で切れ/,
  );
  for (const broken of [
    null,
    [],
    { ...file, target: undefined },
    { ...file, work: undefined },
    { ...file, target: null },
    { ...file, journal: undefined },
    { ...file, people: undefined },
    { ...file, people: { accounts: [] } },
  ])
    assert.throws(() => parseBackup(JSON.stringify(broken), target, "w1", now), /形が違い/);
});

test("名前が点で始まるファイルも、フォルダーの中と見分ける", () => {
  const folder = resolve("repo");
  for (const name of ["a.json", "..a.json", "server/a.json", "x/../a.json"])
    assert.equal(isInside(folder, resolve(folder, name)), true, name);
  for (const name of ["../a.json", "../repo2/a.json"])
    assert.equal(isInside(folder, resolve(folder, name)), false, name);
});

test("復元した記録が控えに続いているかを見分ける。8日より前の記録は、控えになくてもよい", () => {
  const taken = Date.parse(file.takenAt) / 1000;
  const row = (seq: number, daysAgo: number, account = "a") =>
    ({
      seq,
      kind: "register",
      account_id: account,
      provider: "google",
      subject: account,
      at: taken - daysAgo * 86_400,
    }) as const;
  const saved = { ...file, journal: [row(5, 3), row(6, 1)] };
  assert.equal(strayRecord([], saved), undefined);
  assert.equal(strayRecord([row(5, 3)], saved), undefined);
  assert.equal(strayRecord([row(4, 9), row(5, 3)], saved), undefined);
  assert.equal(strayRecord([row(4, 9)], { ...file, journal: [] }), undefined);
  // 復元していない、または別の流れの記録。
  assert.equal(strayRecord([row(5, 3), row(7, 0)], saved)?.seq, 7);
  assert.equal(strayRecord([row(6, 1, "b")], saved)?.account_id, "b");
});

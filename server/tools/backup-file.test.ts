import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { type BackupFile, isInside, parseBackup, type Target } from "./backup-file.ts";

const HOUR = 3_600_000;
const target: Target = { database: "easy-cities-dev", id: "id-1", remote: true };
const file: BackupFile = {
  target,
  takenAt: "2027-01-01T00:00:00.000Z",
  journal: [],
  people: { accounts: [], identities: [] },
};
const now = Date.parse(file.takenAt) + HOUR;

test("控えを読み戻せる。記録だけの控えも読める", () => {
  assert.deepEqual(parseBackup(JSON.stringify(file), target, now), file);
  const journalOnly = { ...file, people: null };
  assert.deepEqual(parseBackup(JSON.stringify(journalOnly), target, now), journalOnly);
});

test("手元の控え、作り直す前や別のデータベースの控え、前の日の控えを断る", () => {
  const text = JSON.stringify(file);
  for (const other of [{ remote: false }, { id: "id-2" }, { database: "easy-cities" }])
    assert.throws(() => parseBackup(text, { ...target, ...other }, now), /には使えません/);
  assert.throws(() => parseBackup(text, target, now + 24 * HOUR), /24時間より前/);
  const undated = JSON.stringify({ ...file, takenAt: "いつか" });
  assert.throws(() => parseBackup(undated, target, now), /24時間より前/);
});

test("途中で切れたファイルと、形の違うファイルを断る", () => {
  assert.throws(() => parseBackup(JSON.stringify(file).slice(0, -5), target, now), /途中で切れ/);
  for (const broken of [
    null,
    [],
    { ...file, target: undefined },
    { ...file, target: null },
    { ...file, journal: undefined },
    { ...file, people: undefined },
    { ...file, people: { accounts: [] } },
  ])
    assert.throws(() => parseBackup(JSON.stringify(broken), target, now), /形が違い/);
});

test("名前が点で始まるファイルも、フォルダーの中と見分ける", () => {
  const folder = resolve("repo");
  for (const name of ["a.json", "..a.json", "server/a.json", "x/../a.json"])
    assert.equal(isInside(folder, resolve(folder, name)), true, name);
  for (const name of ["../a.json", "../repo2/a.json"])
    assert.equal(isInside(folder, resolve(folder, name)), false, name);
});

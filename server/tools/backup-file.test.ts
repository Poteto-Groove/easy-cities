import assert from "node:assert/strict";
import { test } from "node:test";
import { type BackupFile, parseBackup } from "./backup-file.ts";

const file: BackupFile = {
  database: "easy-cities-dev",
  takenAt: "2027-01-01T00:00:00.000Z",
  journal: [],
  people: { accounts: [], identities: [] },
};

test("控えを読み戻せる。記録だけの控えも読める", () => {
  assert.deepEqual(parseBackup(JSON.stringify(file), "easy-cities-dev"), file);
  const journalOnly = { ...file, people: null };
  assert.deepEqual(parseBackup(JSON.stringify(journalOnly), "easy-cities-dev"), journalOnly);
});

test("別のデータベースの控え、途中で切れたファイル、形の違うファイルを断る", () => {
  const text = JSON.stringify(file);
  assert.throws(() => parseBackup(text, "easy-cities"), /easy-cities-dev のもの/);
  assert.throws(() => parseBackup(text.slice(0, -5), "easy-cities-dev"), /途中で切れ/);
  for (const broken of [
    null,
    [],
    { ...file, journal: undefined },
    { ...file, people: undefined },
    { ...file, people: { accounts: [] } },
  ])
    assert.throws(() => parseBackup(JSON.stringify(broken), "easy-cities-dev"), /形が違い/);
});

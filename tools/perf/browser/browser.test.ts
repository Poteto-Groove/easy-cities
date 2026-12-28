import { describe, expect, test } from "vite-plus/test";
import headless from "../results/headless.md?raw";
import { monthParts, reaction, rebuildParts } from "./breakdown";
import { readHashes, verify } from "./known";
import { record, timed, type Entry } from "./log";

const entry = (name: string, start: number, ms: number): Entry => ({ name, start, ms });

describe("都市の照合", () => {
  const known = readHashes(headless);
  const result = (id: string, from = id) => {
    const { start, end } = known.get(from) ?? { start: "", end: "" };
    return { id, startHash: `${start}0123`, endHash: `${end}4567` };
  };

  test("6都市とも、自分の照合値だけを受け入れる", () => {
    expect(known.size).toBe(6);
    for (const id of known.keys()) {
      expect(() => verify(known, result(id))).not.toThrow();
      for (const other of known.keys())
        if (other !== id) expect(() => verify(known, result(id, other))).toThrow(id);
    }
  });

  test("開始時と12か月後の入れ替わりを、期待値と実際の値で知らせる", () => {
    const { startHash, endHash } = result("dense-64");
    const swapped = { id: "dense-64", startHash: endHash, endHash: startHash };
    const [start, end] = [startHash.slice(0, 16), endHash.slice(0, 16)];
    expect(() => verify(known, swapped)).toThrow(
      `開始時：期待 ${start}、実際 ${end}／12か月後：期待 ${end}、実際 ${start}`,
    );
  });

  test("片方だけの違い、未知の都市、読めない表も失敗させる", () => {
    const right = result("dense-64");
    expect(() => verify(known, { ...right, endHash: "0".repeat(64) })).toThrow("12か月後");
    expect(() => verify(known, { ...right, id: "dense-32" })).toThrow("照合値が");
    expect(() => readHashes("| 項目 | dense-64 |")).toThrow("照合値がありません");
  });
});

describe("処理の記録", () => {
  test("record の間だけ残し、終わった後の処理は加えない", async () => {
    timed("draw", () => 0);
    const entries = await record(async () => {
      expect(timed("rebuild", () => 7)).toBe(7);
    });
    timed("draw", () => 0);
    expect(entries.map(({ name }) => name)).toEqual(["rebuild"]);
  });

  test("途中で失敗しても記録を止める", async () => {
    let kept: Entry[] = [];
    await expect(
      record(async () => {
        throw new Error("失敗");
      }),
    ).rejects.toThrow("失敗");
    timed("draw", () => 0);
    kept = await record(async () => {});
    expect(kept).toEqual([]);
  });
});

describe("内訳", () => {
  const rebuild = [
    entry("commute@world", 10, 20),
    entry("traffic", 30, 2),
    entry("rails", 32, 1),
    entry("bake", 40, 25),
    entry("bake", 65, 5),
    entry("rebuild", 10, 70),
  ];

  test("rebuild の外で走った描画データの作成を含めない", () => {
    const parts = rebuildParts([entry("bake", 2, 3), ...rebuild, entry("bake", 81, 9)]);
    expect(parts["　　描画データの作成"]).toBe(30);
    expect(parts["　　建物・地形の走査ほか"]).toBe(17);
  });

  test("rebuild の内訳が欠けていれば失敗させる", () => {
    expect(() => rebuildParts(rebuild.filter(({ name }) => name !== "bake"))).toThrow();
    expect(() => rebuildParts([...rebuild, entry("rebuild", 90, 1)])).toThrow("rebuild");
  });

  test("操作後は、結果を反映した最初の描画だけを数える", () => {
    const entries = [
      ...rebuild,
      entry("draw", 91, 3),
      entry("frame", 90, 5),
      entry("draw", 97, 3),
      entry("frame", 96, 4),
    ];
    expect(reaction(entries, 5, 85)).toEqual({ shown: 91, draw: 3 });
    expect(() => reaction(entries.slice(0, -2), 5, 85)).toThrow();
  });

  test("月替わりは、次のコマの開始までを停止とする", () => {
    const entries = [
      entry("draw", 1, 1),
      entry("frame", 0, 3),
      entry("commute@city", 5, 3),
      entry("tick", 5, 4),
      ...rebuild,
      entry("draw", 85, 6),
      entry("frame", 5, 90),
      entry("draw", 99, 1),
      entry("frame", 98, 3),
    ];
    const parts = monthParts(entries);
    expect(parts).toMatchObject({ 月替わりの停止: 93, "　月次処理": 4, "　描画命令": 6 });
    expect(parts["　HUDほか"]).toBe(10);
    expect(parts).not.toHaveProperty("　自動保存");
  });
});

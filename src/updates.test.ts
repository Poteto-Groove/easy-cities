import { afterEach, expect, test, vi } from "vite-plus/test";
import { createBulletin, updates } from "./updates";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("配信IDは重複せず新しい日付から並ぶ", () => {
  expect(new Set(updates.map((u) => u.id)).size).toBe(updates.length);
  const dates = updates.map((u) => u.date);
  expect(dates).toEqual([...dates].sort().reverse());
});

test("通知と既読を区別し、新しい配信でだけ再通知する", () => {
  const data = new Map([["easy-cities-3d-v2", "my-city"]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
  const first = createBulletin("one");
  expect(first.announce()).toBe(true);
  const next = createBulletin("one");
  expect(next.announce()).toBe(false);
  expect(next.unread).toBe(true);
  next.markRead();
  expect(createBulletin("one").unread).toBe(false);
  expect(createBulletin("one").announce()).toBe(false);
  expect(createBulletin("two").announce()).toBe(true);
  expect(data.get("easy-cities-3d-v2")).toBe("my-city");
  expect(data.size).toBe(2);
});

test("保存できなくてもページ内で既読になる", () => {
  const denied = () => {
    throw new Error("storage disabled");
  };
  vi.stubGlobal("localStorage", { getItem: denied, setItem: denied });
  const bulletin = createBulletin();
  expect(bulletin.announce()).toBe(true);
  bulletin.markRead();
  expect(bulletin.unread).toBe(false);
});

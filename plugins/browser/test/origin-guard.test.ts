import { expect, it } from "vitest";
// @ts-expect-error plain JS shipped in the extension folder
import { createGuard } from "../extension/origin-guard.js";

const originOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : "";
  } catch {
    return "";
  }
};
function guarded(answer: boolean) {
  const asked: string[] = [];
  const detached: number[] = [];
  const guard = createGuard({
    originOf,
    ask: async (_tab: number, origin: string) => (asked.push(origin), answer),
    detach: async (tab: number) => void detached.push(tab),
  });
  return { guard, asked, detached };
}

it("blocks commands and events on a new origin until approved, then allows it", async () => {
  const { guard, asked } = guarded(true);
  guard.track(1, "https://a.test", "https://a.test/");
  await guard.ensure(1, "https://a.test/page");
  expect(guard.open(1)).toBe(true);
  expect(asked).toEqual([]);
  // Redirected to B: events stop at once, the command waits for the person.
  guard.moved(1, "https://b.test/");
  expect(guard.open(1)).toBe(false);
  await guard.ensure(1, "https://b.test/");
  expect(asked).toEqual(["https://b.test"]);
  expect(guard.open(1)).toBe(true);
  // Control: back on A needs no second question.
  guard.moved(1, "https://a.test/");
  await guard.ensure(1, "https://a.test/");
  expect(asked).toEqual(["https://b.test"]);
});

it("detaches and refuses when the person declines the new origin", async () => {
  const { guard, detached } = guarded(false);
  guard.track(2, "https://a.test", "https://a.test/");
  guard.moved(2, "https://evil.test/");
  await expect(guard.ensure(2, "https://evil.test/")).rejects.toThrow(/declined/u);
  expect(detached).toEqual([2]);
  expect(guard.open(2)).toBe(false);
  await expect(guard.ensure(2, "https://a.test/")).rejects.toThrow(/not attached/u);
});

it("asks before the first navigation of a tab SyPi created, but not for about:blank", async () => {
  const { guard, asked } = guarded(true);
  guard.track(3, "", "");
  await guard.ensure(3, "about:blank");
  expect(asked).toEqual([]);
  await guard.ensure(3, "https://c.test/");
  expect(asked).toEqual(["https://c.test"]);
  await expect(guarded(true).guard.ensure(9, "https://c.test/")).rejects.toThrow(/not attached/u);
});

it("never shares a non-web page", async () => {
  const { guard, asked } = guarded(true);
  guard.track(4, "https://a.test", "https://a.test/");
  await expect(guard.ensure(4, "chrome://settings")).rejects.toThrow(/cannot be shared/u);
  expect(asked).toEqual([]);
});

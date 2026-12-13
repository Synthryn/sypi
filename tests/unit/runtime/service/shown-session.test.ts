import { expect, it } from "vitest";
import { shownSessionOf } from "../../../../packages/runtime/src/service/application/folder-owners.ts";

// A message routed to a profile goes to the chat a person last entered in it, in any folder; the
// launch chat answers only when no window shows the profile.

const chat = (id: string, profile: string) => ({ id, profile: { id: profile } });
const seed = chat("launch", "p");

it("the window that entered its chat last wins, whichever window opened first", () => {
  const a = chat("a", "p");
  const b = chat("b", "p");
  const enteredLastFirst = new Map([
    ["window-a", { session: a, generation: 5 }],
    ["window-b", { session: b, generation: 3 }],
  ]);
  expect(shownSessionOf({ windows: enteredLastFirst, seed }, "p")).toBe(a);
  const enteredLastSecond = new Map([
    ["window-b", { session: b, generation: 3 }],
    ["window-a", { session: a, generation: 5 }],
  ]);
  expect(shownSessionOf({ windows: enteredLastSecond, seed }, "p")).toBe(a);
});

it("a window of another profile never wins; the launch chat serves only its own profile", () => {
  const windows = new Map([["window-q", { session: chat("q", "q"), generation: 9 }]]);
  expect(shownSessionOf({ windows, seed }, "p")).toBe(seed);
  expect(shownSessionOf({ windows, seed }, "r")).toBeUndefined();
});

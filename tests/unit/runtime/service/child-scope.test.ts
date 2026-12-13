import { expect, it } from "vitest";
import {
  childUnder,
  type ChildLink,
} from "../../../../packages/runtime/src/service/application/child-scope.ts";

function link(parent: string, child: string): ChildLink {
  return { parent: { identity: { sessionId: parent } }, child: { identity: { sessionId: child } } };
}

it("a subagent of a subagent belongs to the window showing the session at the root", () => {
  const first = link("window-a", "agent-1");
  const nested = link("agent-1", "agent-2");
  const deeper = link("agent-2", "agent-3");
  const elsewhere = link("window-b", "agent-9");
  const links = [deeper, nested, first, elsewhere];
  expect(childUnder("window-a", links, deeper)).toBe(true);
  expect(childUnder("window-a", links, first)).toBe(true);
  expect(childUnder("window-b", links, deeper)).toBe(false);
  expect(childUnder("window-a", links, elsewhere)).toBe(false);
  // A middle session is not its own window's root: it shows only what it started.
  expect(childUnder("agent-1", links, deeper)).toBe(true);
  expect(childUnder("agent-2", links, first)).toBe(false);
});

it("a loop in subagent records belongs to no window", () => {
  const a = link("agent-b", "agent-a");
  const b = link("agent-a", "agent-b");
  expect(childUnder("window-a", [a, b], a)).toBe(false);
});

import { expect, it } from "vitest";
import {
  bindRoleFiles,
  parseRoleFile,
} from "../../../../packages/runtime/src/sessions/child-role-files.ts";

const base = {
  origin: "o",
  packageId: "p",
  contributionId: "c",
  roleId: "general",
  label: "General",
  instructions: "x",
  revision: "1",
  credentialReference: "k",
  modelReference: "m",
  effort: null,
  fileGrantIds: [],
  tools: ["read", "search", "workspace_search", "command"].map((id) => ({ kind: "core", id })),
} as never;

const fail = (): never => {
  throw new Error("no role");
};

const bind = (tools: string) =>
  bindRoleFiles(
    [parseRoleFile("a.md", `---\ntools: ${tools}\n---\nDo it.`) ?? fail()],
    [base],
    [],
  )[0] ?? fail();

it("reads other tools' names inside the profile's own tools", () => {
  const role = bind("Read, Grep, Bash, Edit");
  // `Edit` is a known name the profile does not hold, so nothing is added and nothing warned.
  expect(role.tools.map((t) => (t as { id: string }).id)).toEqual([
    "read",
    "search",
    "workspace_search",
    "command",
  ]);
  expect(role.label).toBe("a");
});

it("grants nothing for a limited or unknown name, and says so", () => {
  const role = bind("Bash(git:*), WebFetch");
  expect(role.tools).toEqual([]);
  expect(role.label).toBe("a (unknown tools ignored: Bash(git:*), WebFetch)");
});

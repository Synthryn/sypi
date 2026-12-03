import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { ChildExecutionOutcome } from "../../../../packages/runtime/src/sessions/child-work.ts";
import {
  DEFAULT_CHILD_DELEGATION,
  pickSpawnModel,
} from "../../../../packages/runtime/src/service/application/child-delegation-policy.ts";
import { parseRoleFile } from "../../../../packages/runtime/src/sessions/child-role-files.ts";
import { caller, fixture, gate } from "./child-work.fixture.ts";

const done: ChildExecutionOutcome = { outcome: "completed", text: "done", retirement: "quiescent" };
const settings = {
  isolation: true,
  autoApply: false,
  maxRuntimeMs: 0,
  delegation: {
    ...DEFAULT_CHILD_DELEGATION,
    maxBackground: 1,
    maxEffort: "medium" as const,
    allowedModels: [
      {
        credentialReference: "cheap-account",
        modelReference: "cheap",
        efforts: ["low", "high"] as const,
      },
    ],
  },
};
const policy = settings.delegation;

test("a spawn picks only an approved model, an approved effort and none above the cap", () => {
  expect(pickSpawnModel(policy, { model: "cheap", effort: "low" })).toEqual({
    binding: { credentialReference: "cheap-account", modelReference: "cheap" },
    effort: "low",
  });
  expect(pickSpawnModel(policy, {})).toEqual({});
  expect(pickSpawnModel(policy, { model: "huge" })).toHaveProperty("refusal");
  expect(pickSpawnModel(policy, { model: "cheap", effort: "medium" })).toHaveProperty("refusal");
  expect(pickSpawnModel(policy, { model: "cheap", effort: "high" })).toHaveProperty("refusal");
  expect(pickSpawnModel(policy, { effort: "low" })).toHaveProperty("refusal");
});

test("a child runs on the approved model it asked for, and an unlisted model is refused", async () => {
  const seen: string[] = [];
  const f = await fixture({
    settings,
    // The provider check of the fixture knows the approved model as a resumable binding.
    fallbacks: { review: [{ credentialReference: "cheap-account", modelReference: "cheap" }] },
    execute: async (_admitted, role) => {
      seen.push(`${role.credentialReference}/${role.modelReference}/${String(role.effort)}`);
      return done;
    },
  });
  try {
    await expect(
      f.children.start({ ...f.start("bad"), model: "huge" }, caller, () => {}),
    ).rejects.toThrow("not in the approved list");
    await f.children.start({ ...f.start("ok"), model: "cheap", effort: "low" }, caller, () => {});
    await f.children.join(f.parent.execution.runId);
    expect(seen).toEqual(["cheap-account/cheap/low"]);
  } finally {
    await f.close();
  }
});

test("background children are capped, delivered when they end, and the cap frees up", async () => {
  const release = gate<void>();
  const delivered: string[] = [];
  const f = await fixture({
    settings,
    deliver: (snapshot) => void delivered.push(snapshot.result?.text ?? ""),
    execute: async () => {
      await release.promise;
      return done;
    },
  });
  try {
    await f.children.start({ ...f.start("a"), background: true }, caller, () => {});
    await expect(
      f.children.start({ ...f.start("b"), background: true }, caller, () => {}),
    ).rejects.toThrow("limited to 1");
    // A child that is awaited is not a background child, so the cap does not apply.
    await f.children.start(f.start("c"), caller, () => {});
    expect(f.children.roles(f.parent.execution.runId, caller).spawn.background).toBe(1);
    release.resolve();
    expect(await f.children.join(f.parent.execution.runId)).toBeGreaterThanOrEqual(0);
    expect(delivered).toEqual(["done"]);
  } finally {
    release.resolve();
    await f.close();
  }
});

test("role files narrow tools of the profile's role and never widen them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-roles-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "scout.md"),
    "---\nname: scout\nlabel: Scout\ntools: [read, write]\n---\nLook only.\n",
  );
  const f = await fixture({ roleDirs: [dir], settings });
  try {
    const offered = f.children.roles(f.parent.execution.runId, caller).roles;
    const scout = offered.find((role) => role.roleId === "scout");
    expect(scout?.instructions).toBe("Look only.");
    // `write` is not among the base role's tools, so the file cannot add it.
    expect(scout?.tools).toEqual([{ kind: "core", id: "read" }]);
    expect(scout?.credentialReference).toBe("role-account");
    expect(offered.some((role) => role.roleId === "review")).toBe(true);
  } finally {
    await f.close();
  }
});

test("a role file with no instructions, no header or a bad name is not a role", () => {
  expect(parseRoleFile("a.md", "---\nname: a\n---\n")).toBeUndefined();
  expect(parseRoleFile("a.md", "just text")).toBeUndefined();
  expect(parseRoleFile("a.md", "---\nname: ../x\n---\nbody")).toBeUndefined();
  expect(parseRoleFile("a.md", "---\nlabel: A\n---\nbody")).toMatchObject({ name: "a" });
});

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
import { caller, fixture, gate, laterAdmission } from "./child-work.fixture.ts";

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

test("a session's approved helper model serves that session's runs only, as admitted", async () => {
  const seen: string[] = [];
  const approved = new Map<string, { credentialReference: string; modelReference: string }[]>([
    ["parent-session", [{ credentialReference: "cheap-account", modelReference: "cheap" }]],
  ]);
  const f = await fixture({
    settings: { ...settings, delegation: { ...policy, allowedModels: [] } },
    approvedModels: (sessionId) => approved.get(sessionId) ?? [],
    fallbacks: { review: [{ credentialReference: "cheap-account", modelReference: "cheap" }] },
    execute: async (_admitted, role) => {
      seen.push(`${role.credentialReference}/${role.modelReference}`);
      return done;
    },
  });
  try {
    const other = await laterAdmission(f, "other-session");
    const inOther = (key: string) => ({
      ...f.start(key),
      parentRunId: other.execution.runId,
      expectedContextRevision: other.admission.sequence,
      model: "cheap",
    });
    // Allowed control: the session that approved it.
    await f.children.start({ ...f.start("own"), model: "cheap" }, caller, () => {});
    // Refused: another session of the same runtime never approved it.
    await expect(f.children.start(inOther("other"), caller, () => {})).rejects.toThrow(
      "not in the approved list",
    );
    // Showing another session removes nothing from a run already admitted.
    approved.clear();
    await f.children.start({ ...f.start("still"), model: "cheap" }, caller, () => {});
    // A later approval never reaches a run admitted without it.
    approved.set("other-session", [
      { credentialReference: "cheap-account", modelReference: "cheap" },
    ]);
    await expect(f.children.start(inOther("late"), caller, () => {})).rejects.toThrow(
      "not in the approved list",
    );
    await f.children.join(f.parent.execution.runId);
    expect(seen).toEqual(["cheap-account/cheap", "cheap-account/cheap"]);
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

test("an account pool spreads children over the accounts that hold the model", async () => {
  const two = {
    ...settings,
    delegation: {
      ...policy,
      allowedModels: [
        { credentialReference: "acct-1", modelReference: "cheap", efforts: ["low"] as const },
        { credentialReference: "acct-2", modelReference: "cheap", efforts: ["low"] as const },
      ],
    },
  };
  const seen: string[] = [];
  const f = await fixture({
    settings: two,
    fallbacks: {
      review: [
        { credentialReference: "acct-1", modelReference: "cheap" },
        { credentialReference: "acct-2", modelReference: "cheap" },
      ],
    },
    execute: async (_admitted, role) => {
      seen.push(role.credentialReference);
      return done;
    },
  });
  try {
    // Without a pool the first listed account serves, and that child counts toward its load.
    await f.children.start({ ...f.start("e"), model: "cheap" }, caller, () => {});
    for (const id of ["a", "b", "c", "d"])
      await f.children.start(
        { ...f.start(id), model: "cheap", accountPool: "round-robin" },
        caller,
        () => {},
      );
    await f.children.join(f.parent.execution.runId);
    expect(seen.toSorted()).toEqual(["acct-1", "acct-1", "acct-1", "acct-2", "acct-2"]);
  } finally {
    await f.close();
  }
});

test("a Claude-style agent file loads with its tools, skills and model", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-claude-"));
  mkdirSync(join(root, "agents"));
  mkdirSync(join(root, "skills", "lint"), { recursive: true });
  writeFileSync(
    join(root, "skills", "lint", "SKILL.md"),
    "---\nname: lint\n---\nRun lint first.\n",
  );
  writeFileSync(
    join(root, "agents", "fixer.md"),
    "---\nname: fixer\ndescription: Fixes things\ntools: Read, Grep\nmodel: cheap\nskills: lint\n---\nFix it.\n",
  );
  writeFileSync(join(root, "agents", "plain.md"), "---\nname: plain\nmodel: sonnet\n---\nPlain.\n");
  const f = await fixture({
    roleDirs: [join(root, "agents")],
    settings,
    fallbacks: { review: [{ credentialReference: "cheap-account", modelReference: "cheap" }] },
  });
  try {
    const offered = f.children.roles(f.parent.execution.runId, caller).roles;
    const fixer = offered.find((role) => role.roleId === "fixer");
    expect(fixer?.label).toBe("Fixes things");
    expect(fixer?.modelReference).toBe("cheap");
    expect(fixer?.instructions).toContain("Fix it.");
    expect(fixer?.instructions).toContain("Run lint first.");
    expect(fixer?.instructions).not.toContain("name: lint");
    expect(fixer?.tools).toEqual([{ kind: "core", id: "read" }]);
    // An alias that is not on the approved list keeps the role's own model rather than dropping the file.
    expect(offered.find((role) => role.roleId === "plain")?.modelReference).toBe(
      offered.find((role) => role.roleId === "review")?.modelReference,
    );
  } finally {
    await f.close();
  }
});

test("least-used counts a busy account's children from another turn of the session", async () => {
  const hold = gate<void>();
  const two = {
    ...settings,
    delegation: {
      ...policy,
      maxBackground: 2,
      maxDetached: 1,
      allowedModels: [
        { credentialReference: "acct-1", modelReference: "cheap", efforts: ["low"] as const },
        { credentialReference: "acct-2", modelReference: "cheap", efforts: ["low"] as const },
      ],
    },
  };
  const seen: string[] = [];
  const f = await fixture({
    settings: two,
    fallbacks: {
      review: [
        { credentialReference: "acct-1", modelReference: "cheap" },
        { credentialReference: "acct-2", modelReference: "cheap" },
      ],
    },
    execute: async (_admitted, role) => {
      seen.push(role.credentialReference);
      if (seen.length === 1) await hold.promise;
      return done;
    },
  });
  try {
    // A detached child of the first turn keeps acct-1 busy after that turn ends.
    const busy = await f.children.start(
      { ...f.start("a"), model: "cheap", detached: true },
      caller,
      () => {},
    );
    f.children.stop(f.parent.execution.runId, true);
    const later = await laterAdmission(f);
    await f.children.start(
      {
        ...f.start("b"),
        parentRunId: later.execution.runId,
        expectedContextRevision: later.admission.sequence,
        model: "cheap",
        accountPool: "least-used",
      },
      caller,
      () => {},
    );
    // join() leaves detached children running; the journal must outlive the one this test held.
    hold.resolve();
    const ended = await f.children.awaitChild(
      later.execution.runId,
      busy.child.execution.runId,
      caller,
      new AbortController().signal,
    );
    expect(ended.outcome).toBe("completed");
    await f.children.join(later.execution.runId);
    expect(seen).toEqual(["acct-1", "acct-2"]);
  } finally {
    hold.resolve();
    await f.close();
  }
});

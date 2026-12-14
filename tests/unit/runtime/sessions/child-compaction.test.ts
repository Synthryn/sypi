import { expect, test } from "vitest";
import {
  isChildWorkEffect,
  type ChildCompaction,
} from "../../../../packages/protocol/src/child-work-contract.ts";
import { assessContextCapacity } from "../../../../packages/runtime/src/context/capacity.ts";
import { contextSettings } from "../../../../packages/runtime/src/profiles/context-settings.ts";
import { DEFAULT_CHILD_DELEGATION } from "../../../../packages/runtime/src/service/application/child-delegation-policy.ts";
import { caller, fixture, gate } from "./child-work.fixture.ts";

type Fixture = Awaited<ReturnType<typeof fixture>>;
type Admitted = Fixture["parent"];
const withParentContext = (admitted: Admitted): Admitted => {
  const { sections } = admitted.admission.profile.profile;
  return {
    ...admitted,
    admission: {
      ...admitted.admission,
      profile: {
        ...admitted.admission.profile,
        profile: {
          ...admitted.admission.profile.profile,
          sections: {
            ...sections,
            context: {
              ...sections.context,
              values: { thresholdTokens: 50_000, nativeCompaction: "on" },
            },
          },
        },
      },
    },
  };
};
/** What the turn-decision code reads from an admission, and whether a 25000-token request trips it. */
const decide = (admitted: Admitted) => {
  const settings = contextSettings(admitted.admission.profile.profile.sections.context.values);
  const capacity = assessContextCapacity({
    observation: { status: "estimated", tokens: 25_000, source: "test" },
    limits: { contextWindow: 200_000, maxInputTokens: null, maxOutputTokens: null, source: "test" },
    outputReserve: 0,
    warningThreshold: settings.warningThreshold,
    thresholdTokens: settings.thresholdTokens,
  });
  return { trigger: capacity.trigger, native: settings.nativeCompaction, settings };
};
const settings = {
  isolation: true,
  autoApply: false,
  maxRuntimeMs: 0,
  delegation: { ...DEFAULT_CHILD_DELEGATION, revive: true },
};
const alternate = { credentialReference: "alt-account", modelReference: "alt-model" };
const own: ChildCompaction = { thresholdTokens: 20_000, nativeCompaction: false };

test("a child with compact and nonative compacts at its own threshold while the parent keeps its own", async () => {
  const seen: ReturnType<typeof decide>[] = [];
  const f = await fixture({
    parent: withParentContext,
    execute: async (admitted) => {
      seen.push(decide(admitted));
      return { outcome: "completed", text: "ok", retirement: "quiescent" };
    },
  });
  try {
    await f.children.start({ ...f.start("own"), compaction: own }, caller, () => {});
    await f.children.join(f.parent.execution.runId);
    expect(seen.map(({ trigger, native }) => ({ trigger, native }))).toEqual([
      { trigger: "warning", native: "off" },
    ]);
    // The parent's admitted settings are untouched: 25000 tokens stay under its 50000.
    expect(decide(f.parent)).toMatchObject({ trigger: "none", native: "on" });
    expect(f.parent.admission.profile.profile.sections.context.values).toEqual({
      thresholdTokens: 50_000,
      nativeCompaction: "on",
    });
  } finally {
    await f.close();
  }
});

test("native alone turns native compaction on for the child and leaves the threshold inherited", async () => {
  const seen: ReturnType<typeof decide>[] = [];
  const f = await fixture({
    execute: async (admitted) => {
      seen.push(decide(admitted));
      return { outcome: "completed", text: "ok", retirement: "quiescent" };
    },
  });
  try {
    await f.children.start(
      { ...f.start("native"), compaction: { nativeCompaction: true } },
      caller,
      () => {},
    );
    await f.children.join(f.parent.execution.runId);
    expect(seen[0]?.native).toBe("on");
    expect(seen[0]?.settings.thresholdTokens).toBe(decide(f.parent).settings.thresholdTokens);
  } finally {
    await f.close();
  }
});

test("a child with no compaction runs on exactly its parent's context settings", async () => {
  const seen: unknown[] = [];
  const f = await fixture({
    parent: withParentContext,
    execute: async (admitted) => {
      seen.push(admitted.admission.profile.profile.sections.context);
      return { outcome: "completed", text: "ok", retirement: "quiescent" };
    },
  });
  try {
    await f.children.start(f.start("inherit"), caller, () => {});
    await f.children.join(f.parent.execution.runId);
    expect(seen).toEqual([f.parent.admission.profile.profile.sections.context]);
  } finally {
    await f.close();
  }
});

test("a threshold the settings refuse is refused by name and starts no child", async () => {
  const f = await fixture({ parent: withParentContext });
  try {
    await expect(
      f.children.start(
        { ...f.start("bad"), compaction: { thresholdTokens: 99_999_999 } },
        caller,
        () => {},
      ),
    ).rejects.toThrow(/invalid child compaction \(thresholdTokens\)/u);
    expect(await f.journal.children.read(f.parent.execution.runId)).toEqual([]);
  } finally {
    await f.close();
  }
});

test("the override survives a fallback re-admission", async () => {
  const seen: [string, number, string][] = [];
  const f = await fixture({
    parent: withParentContext,
    fallbacks: { review: [alternate] },
    execute: async (admitted, binding) => {
      const { settings: read } = decide(admitted);
      seen.push([binding.modelReference, read.thresholdTokens, read.nativeCompaction]);
      return binding.modelReference === "role-model"
        ? { outcome: "failed", text: null, retirement: "quiescent", failure: "rate-limit" }
        : { outcome: "completed", text: "fallback", retirement: "quiescent" };
    },
  });
  try {
    await f.children.start({ ...f.start("fallback"), compaction: own }, caller, () => {});
    await f.children.join(f.parent.execution.runId);
    expect(seen).toEqual([
      ["role-model", 20_000, "off"],
      ["alt-model", 20_000, "off"],
    ]);
  } finally {
    await f.close();
  }
});

test("the override survives a revive", async () => {
  const seen: [number, string][] = [];
  const delivered = gate<unknown>();
  const f = await fixture({
    settings,
    deliver: delivered.resolve,
    parent: withParentContext,
    execute: async (admitted) => {
      const { settings: read } = decide(admitted);
      seen.push([read.thresholdTokens, read.nativeCompaction]);
      return { outcome: "completed", text: "ok", retirement: "quiescent" };
    },
  });
  try {
    const first = await f.children.start(
      { ...f.start("revive"), compaction: own },
      caller,
      () => {},
    );
    await f.children.join(f.parent.execution.runId);
    const later = await f.runtime.submit({
      scope: {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "parent-session" },
        clientId: "user",
        submissionId: "turn-2",
      },
      profileId: "profile",
      message: { text: "next turn" },
    });
    if (later.status !== "admitted") throw new Error("turn admission failed");
    f.children.bind(later, [{ kind: "core", id: "read" }]);
    const revived = await f.children.revive(
      {
        kind: "child.revive",
        parentRunId: later.execution.runId,
        childRunId: first.child.execution.runId,
      },
      caller,
      () => {},
    );
    await delivered.promise;
    expect(revived.child.execution.runId).not.toBe(first.child.execution.runId);
    expect(seen).toEqual([
      [20_000, "off"],
      [20_000, "off"],
    ]);
  } finally {
    await f.close();
  }
});

test("the child.start effect takes a positive whole threshold and a boolean, nothing else", async () => {
  const f = await fixture();
  try {
    const ok = (compaction: unknown) => isChildWorkEffect({ ...f.start("v"), compaction });
    expect(ok({ thresholdTokens: 20_000, nativeCompaction: true })).toBe(true);
    expect(ok({})).toBe(true);
    expect(ok({ thresholdTokens: 0 })).toBe(false);
    expect(ok({ thresholdTokens: 1.5 })).toBe(false);
    expect(ok({ nativeCompaction: "on" })).toBe(false);
    expect(ok({ thresholdTokens: 5, summaryPrompt: "x" })).toBe(false);
  } finally {
    await f.close();
  }
});

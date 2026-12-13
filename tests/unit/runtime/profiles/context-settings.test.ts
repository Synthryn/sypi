import { expect, it } from "vitest";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import {
  DEFAULT_CONTEXT_SETTINGS,
  contextSettings,
  warningThresholdFor,
} from "../../../../packages/runtime/src/profiles/context-settings.ts";
import {
  resolveProfile,
  type ProfileEntry,
  type ResolutionInput,
} from "../../../../packages/runtime/src/profiles/resolve.ts";

function input(profiles: ReadonlyMap<string, ProfileEntry>): ResolutionInput {
  return {
    profileId: "child",
    profiles,
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: {} },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "builtin",
      sections: {
        authReferences: {},
        appearance: {},
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  };
}
function profile(
  id: string,
  sections: Extract<ProfileEntry, { status: "available" }>["definition"]["sections"],
): ProfileEntry {
  return {
    status: "available",
    definition: { id, displayName: id, revision: `saved:${id}`, sections },
  };
}
it("Context defaults ask at 90 percent with selected-model summary at next request", () => {
  expect(
    resolveProfile(input(new Map([["child", profile("child", {})]]))).sections.context.values,
  ).toEqual(DEFAULT_CONTEXT_SETTINGS);
});
it("inherited auto settings remain explicit and admitted resolved snapshots do not change", () => {
  const profiles = new Map([
    [
      "parent",
      profile("parent", {
        context: {
          local: {
            compaction: "auto",
            method: "truncate",
            boundary: "next-run",
            warningThreshold: 75,
            summaryPrompt: "Preserve the task.",
          },
        },
      }),
    ],
    [
      "child",
      profile("child", {
        context: {
          source: { kind: "follow", profileId: "parent", section: "context" },
          local: { warningThreshold: 80 },
        },
      }),
    ],
  ]);
  const admitted = resolveProfile(input(profiles));
  expect(admitted.sections.context.values).toEqual({
    ...DEFAULT_CONTEXT_SETTINGS,
    compaction: "auto",
    method: "truncate",
    boundary: "next-run",
    warningThreshold: 80,
    summaryPrompt: "Preserve the task.",
    maxModelRequestsPerTurn: 100,
    maxModelRequestsPerChild: 30,
    ruleFiles: "AGENTS.md",
    modelRoles: "{}",
    maxContinuationsPerTurn: 3,
    imageInput: "inline",
  });
  expect(admitted.sections.context.provenance["/compaction"]).toMatchObject({
    profileId: "parent",
    kind: "saved",
  });
  profiles.set("parent", profile("parent", { context: { local: { compaction: "ask" } } }));
  expect(resolveProfile(input(profiles)).sections.context.values["compaction"]).toBe("ask");
  expect(admitted.sections.context.values["compaction"]).toBe("auto");
});
it("request budgets accept whole numbers from zero and reject the rest", () => {
  expect(contextSettings({ maxModelRequestsPerTurn: 0 }).maxModelRequestsPerTurn).toBe(0);
  for (const bad of [-1, 1.5, 10_001, "9", Number.NaN]) {
    expect(() => contextSettings({ maxModelRequestsPerTurn: bad })).toThrow(TypeError);
    expect(() => contextSettings({ maxModelRequestsPerChild: bad })).toThrow(TypeError);
  }
});
it("plugin continuations accept whole numbers from 0 to 32 and reject the rest", () => {
  expect(contextSettings({ maxContinuationsPerTurn: 0 }).maxContinuationsPerTurn).toBe(0);
  expect(contextSettings({ maxContinuationsPerTurn: 32 }).maxContinuationsPerTurn).toBe(32);
  for (const bad of [-1, 1.5, 33, "2", Number.NaN])
    expect(() => contextSettings({ maxContinuationsPerTurn: bad })).toThrow(TypeError);
});
it("invalid Context choices and thresholds reject without replacing saved settings", () => {
  for (const values of [
    { warningThreshold: 0 },
    { warningThreshold: 101 },
    { method: "fallback" },
    { boundary: "immediate" },
    { compaction: "always" },
    { summaryPrompt: " " },
    { modelRoles: '{"turbo":{}}' },
    { modelRoles: "[]" },
  ]) {
    expect(() => contextSettings(values)).toThrow("invalid Context settings");
    const resolved = resolveProfile({
      ...input(new Map([["child", profile("child", {})]])),
      draft: { revision: "draft", sections: { context: { local: values } } },
    });
    expect(resolved.draftError).toBeDefined();
    expect(resolved.sections.context.values).toEqual(DEFAULT_CONTEXT_SETTINGS);
  }
});

it("Context source projection follows the current client draft instead of the saved base", () => {
  const profiles = new Map([
    ["parent", profile("parent", { context: { local: { warningThreshold: 76 } } })],
    [
      "child",
      profile("child", {
        context: { source: { kind: "follow", profileId: "parent", section: "context" } },
      }),
    ],
  ]);
  const catalog = new ProfileDraftCatalog(input(profiles));
  expect(catalog.resolve("editor", "child").sections.context.values["warningThreshold"]).toBe(76);
  catalog.openDraft("editor", "child");
  catalog.updateDraft("editor", "child", { context: {} });
  expect(catalog.resolve("editor", "child").sections.context.values["warningThreshold"]).toBe(76);
  expect(catalog.getContextSourceKind("editor", "child")).toBe("follow");
  expect(catalog.getContextFollowSourceId("editor", "child")).toBe("parent");
  catalog.updateDraft("editor", "child", { context: { source: { kind: "none" } } });
  expect(catalog.resolve("editor", "child").sections.context.values["warningThreshold"]).toBe(90);
  expect(catalog.getContextSourceKind("editor", "child")).toBe("none");
  expect(catalog.getContextFollowSourceId("editor", "child")).toBeUndefined();
  expect(catalog.resolve("other", "child").sections.context.values["warningThreshold"]).toBe(76);
  expect(catalog.getContextFollowSourceId("other", "child")).toBe("parent");
  catalog.discardDraft("editor", "child");
  expect(catalog.resolve("editor", "child").sections.context.values["warningThreshold"]).toBe(76);
  expect(catalog.getContextFollowSourceId("editor", "child")).toBe("parent");
  catalog.openDraft("editor", "child");
  catalog.updateDraft("editor", "child", {
    context: {
      source: {
        kind: "snapshot",
        section: {
          values: { ...DEFAULT_CONTEXT_SETTINGS, warningThreshold: 64 },
          provenance: {},
        },
      },
    },
  });
  expect(catalog.resolve("editor", "child").sections.context.values["warningThreshold"]).toBe(64);
  expect(catalog.getContextSourceKind("editor", "child")).toBe("snapshot");
  expect(catalog.getContextFollowSourceId("editor", "child")).toBeUndefined();
  expect(catalog.saveDraft("editor", "child").status).toBe("saved");
  expect(catalog.resolve("fresh", "child").sections.context.values["warningThreshold"]).toBe(64);
  expect(catalog.getContextSourceKind("fresh", "child")).toBe("snapshot");
  expect(catalog.getContextFollowSourceId("fresh", "child")).toBeUndefined();
});

it("open Context draft reports its own source after another client saves a follow source", () => {
  const profiles = new Map([
    ["parent", profile("parent", { context: { local: { warningThreshold: 76 } } })],
    ["child", profile("child", {})],
  ]);
  const catalog = new ProfileDraftCatalog(input(profiles));
  catalog.openDraft("editor", "child");
  expect(catalog.getContextSourceKind("editor", "child")).toBe("none");
  catalog.openDraft("other", "child");
  catalog.updateDraft("other", "child", {
    context: { source: { kind: "follow", profileId: "parent", section: "context" } },
  });
  expect(catalog.saveDraft("other", "child").status).toBe("saved");
  // An open draft resolves from its own sections; the newer saved source is not effective for it.
  expect(catalog.resolve("editor", "child").sections.context.values["warningThreshold"]).toBe(90);
  expect(catalog.getContextSourceKind("editor", "child")).toBe("none");
  expect(catalog.getContextFollowSourceId("editor", "child")).toBeUndefined();
  expect(catalog.resolve("fresh", "child").sections.context.values["warningThreshold"]).toBe(76);
  expect(catalog.getContextFollowSourceId("fresh", "child")).toBe("parent");
});

it("invalid open Context draft reports the saved source its resolution falls back to", () => {
  const profiles = new Map([
    ["parent", profile("parent", { context: { local: { warningThreshold: 76 } } })],
    ["child", profile("child", {})],
  ]);
  const catalog = new ProfileDraftCatalog(input(profiles));
  catalog.openDraft("editor", "child");
  catalog.updateDraft("editor", "child", { context: { local: { warningThreshold: 0 } } });
  catalog.openDraft("other", "child");
  catalog.updateDraft("other", "child", {
    context: { source: { kind: "follow", profileId: "parent", section: "context" } },
  });
  expect(catalog.saveDraft("other", "child").status).toBe("saved");
  const resolved = catalog.resolve("editor", "child");
  expect(resolved.draftError).toBeDefined();
  expect(resolved.sections.context.values["warningThreshold"]).toBe(76);
  expect(catalog.getContextSourceKind("editor", "child")).toBe("follow");
  expect(catalog.getContextFollowSourceId("editor", "child")).toBe("parent");
});
it("image input takes its three modes and rejects the rest", () => {
  for (const mode of ["inline", "provider-files", "withhold"])
    expect(contextSettings({ imageInput: mode }).imageInput).toBe(mode);
  for (const bad of ["file", "", true, 1])
    expect(() => contextSettings({ imageInput: bad })).toThrow(TypeError);
});

it("Context keys outside their range or shape are refused instead of clamped", () => {
  for (const bad of [
    { thresholdTokens: -1 },
    { thresholdTokens: 10_000_001 },
    { keepRecentTokens: 2_000_001 },
    { reserveTokens: 1.5 },
    { methodFallback: "retry" },
    { nativeCompaction: "yes" },
    { summaryMaxBytes: 1023 },
    { summaryMaxBytes: 262_145 },
    { maxRequestBytes: -5 },
    { ruleFileMaxBytes: 100 },
    { includeModel: true },
    { workspaceTree: "deep" },
    { autoPrune: "maybe" },
    { autoPruneKeepLast: 0 },
    { autoPruneKeepLast: 10_001 },
    { modelThresholds: "[1]" },
    { modelThresholds: '{"m":0}' },
    { modelThresholds: '{"m":101}' },
    { extraRuleFiles: "/etc/passwd.txt" },
    { extraRuleFiles: "../up.md" },
    { extraRuleFiles: "notes.json" },
    { extraRuleFiles: Array.from({ length: 9 }, (_, i) => `r${i}.md`).join(",") },
  ])
    expect(() => contextSettings(bad), JSON.stringify(bad)).toThrow(TypeError);
  expect(contextSettings({ maxRequestBytes: 0, extraRuleFiles: "docs/a.md, b.mdc" })).toMatchObject(
    { maxRequestBytes: 0 },
  );
});

it("a model's own warning percent replaces the profile's for that model only", () => {
  const settings = contextSettings({
    warningThreshold: 90,
    modelThresholds: '{"small-model":50}',
  });
  expect(warningThresholdFor(settings, "small-model")).toBe(50);
  expect(warningThresholdFor(settings, "other")).toBe(90);
  expect(warningThresholdFor(settings, "toString")).toBe(90);
});

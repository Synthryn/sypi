import { expect, it } from "vitest";
import { DEFAULT_CONTEXT_SETTINGS, contextSettings } from "./context-settings.ts";
import { resolveProfile, type ProfileEntry, type ResolutionInput } from "./resolve.ts";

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
    compaction: "auto",
    method: "truncate",
    boundary: "next-run",
    warningThreshold: 80,
    summaryPrompt: "Preserve the task.",
  });
  expect(admitted.sections.context.provenance["/compaction"]).toMatchObject({
    profileId: "parent",
    kind: "saved",
  });
  profiles.set("parent", profile("parent", { context: { local: { compaction: "ask" } } }));
  expect(resolveProfile(input(profiles)).sections.context.values["compaction"]).toBe("ask");
  expect(admitted.sections.context.values["compaction"]).toBe("auto");
});
it("invalid Context choices and thresholds reject without replacing saved settings", () => {
  for (const values of [
    { warningThreshold: 0 },
    { warningThreshold: 101 },
    { method: "fallback" },
    { boundary: "immediate" },
    { compaction: "always" },
    { summaryPrompt: " " },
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

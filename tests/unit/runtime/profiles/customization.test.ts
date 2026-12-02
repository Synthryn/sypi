import type { ContributionRecord } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import type { PluginHostJson } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { expect, it } from "vitest";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import {
  resolvePluginCustomization,
  restorePluginCustomization,
  type PluginCustomizationResolution,
} from "../../../../packages/runtime/src/profiles/customization.ts";
import type {
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { profilePluginPackages } from "../../../../packages/runtime/src/profiles/plugin-packages.ts";
import {
  exportCoreProfile,
  importedCoreProfileSections,
} from "../../../../packages/runtime/src/profiles/import-export.ts";

const selector = { origin: "fixture", packageId: "custom", contributionId: "inspect" };
const selections = { loop: { kind: "extension", selector }, tools: [selector] };
const layout = [{ slot: "main-replacement", contents: [selector], collapsed: false }];
const provider = { kind: "extension", selector, bindingId: "account" };
const schemas: SectionSchemas = {
  authReferences: {
    kind: "object",
    fields: { providerChoice: { kind: "customization", selection: "provider" } },
  },
  appearance: {
    kind: "object",
    fields: { hostLayout: { kind: "customization", selection: "layout" } },
  },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

it("customization selections inherit, isolate drafts and survive Save", () => {
  const profiles = new Map<string, ProfileEntry>([
    [
      "parent",
      {
        status: "available",
        definition: {
          id: "parent",
          displayName: "Parent",
          revision: "parent:1",
          sections: {
            pluginConfiguration: { local: { hostSelections: selections } },
            appearance: { local: { hostLayout: layout } },
            authReferences: { local: { providerChoice: provider } },
          },
        },
      },
    ],
    [
      "child",
      {
        status: "available",
        definition: {
          id: "child",
          displayName: "Child",
          revision: "child:1",
          sections: {
            pluginConfiguration: {
              source: { kind: "follow", profileId: "parent", section: "pluginConfiguration" },
            },
            appearance: { source: { kind: "follow", profileId: "parent", section: "appearance" } },
            authReferences: {
              source: { kind: "follow", profileId: "parent", section: "authReferences" },
            },
          },
        },
      },
    ],
  ]);
  const catalog = new ProfileDraftCatalog({
    profiles,
    schemas,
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
  });
  const admitted = catalog.admit("reader", "child");
  expect(admitted.status).toBe("admitted");
  if (admitted.status !== "admitted") throw new Error("missing inherited profile");
  const original = admitted.snapshot.profile;
  expect(original.sections.pluginConfiguration.values["hostSelections"]).toEqual(selections);
  expect(original.sections.appearance.values["hostLayout"]).toEqual(layout);
  expect(original.sections.authReferences.values["providerChoice"]).toEqual(provider);
  catalog.openDraft("editor", "child");
  catalog.updateDraft("editor", "child", {
    pluginConfiguration: { local: { hostSelections: { loop: { kind: "core" }, tools: [] } } },
    appearance: { local: { hostLayout: [] } },
    authReferences: { local: { providerChoice: { kind: "core", bindingId: "account" } } },
  });
  const unsaved = catalog.admit("reader", "child");
  expect(unsaved.status).toBe("admitted");
  if (unsaved.status !== "admitted") throw new Error("reader missing");
  expect(unsaved.snapshot.profile.sections.appearance.values["hostLayout"]).toEqual(layout);
  expect(catalog.saveDraft("editor", "child").status).toBe("saved");
  const saved = catalog.admit("reader", "child");
  if (saved.status !== "admitted") throw new Error("saved selections rejected");
  expect(saved.snapshot.profile.sections.pluginConfiguration.values["hostSelections"]).toEqual({
    loop: { kind: "core" },
    tools: [],
  });
  expect(saved.snapshot.profile.sections.appearance.values["hostLayout"]).toEqual([]);
  expect(saved.snapshot.profile.sections.authReferences.values["providerChoice"]).toEqual({
    kind: "core",
    bindingId: "account",
  });
  expect(original.sections.appearance.values["hostLayout"]).toEqual(layout);
  expect(resolvePluginCustomization(saved.snapshot.profile, []).warnings).toEqual([]);
  expect(() => resolvePluginCustomization(original, [])).toThrow(
    "Selected provider custom/inspect is unavailable",
  );
  const fallback = resolvePluginCustomization(
    {
      ...original,
      sections: {
        ...original.sections,
        authReferences: saved.snapshot.profile.sections.authReferences,
      },
    },
    [],
  );
  expect(fallback.loop).toEqual({ kind: "core" });
  expect(fallback.tools).toEqual([]);
  expect(fallback.layout).toEqual([{ slot: "main-replacement", contents: [], collapsed: false }]);
  expect(fallback.warnings).toEqual([
    expect.stringContaining("Selected loop custom/inspect is unavailable"),
    expect.stringContaining("Selected layout custom/inspect is unavailable"),
  ]);
});

it("host package enablement follows saved profile sections but is omitted from portable exports", () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(),
    schemas: { ...schemas, appearance: { kind: "object", fields: { theme: { kind: "string" } } } },
    builtin: {
      revision: "1",
      sections: {
        authReferences: {},
        appearance: { theme: "dark" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  expect(catalog.createProfile("parent", "Parent").status).toBe("created");
  expect(
    catalog.createProfile("child", "Child", {
      pluginConfiguration: {
        source: { kind: "follow", profileId: "parent", section: "pluginConfiguration" },
      },
    }).status,
  ).toBe("created");
  const packages = [{ origin: "fixture", packageId: "custom", enabled: true }];
  catalog.openDraft("editor", "parent");
  catalog.updateDraft("editor", "parent", {
    pluginConfiguration: { local: { hostPackages: packages } },
  });
  expect(profilePluginPackages(catalog.resolve("reader", "child"))).toEqual([]);
  expect(profilePluginPackages(catalog.resolve("editor", "parent"))).toEqual(packages);
  expect(catalog.saveDraft("editor", "parent").status).toBe("saved");
  expect(profilePluginPackages(catalog.resolve("reader", "child"))).toEqual(packages);
  const exported = exportCoreProfile(catalog.resolve("reader", "child"));
  expect(JSON.stringify(exported.document)).not.toContain("hostPackages");
  expect(JSON.stringify(importedCoreProfileSections(exported.document))).not.toContain(
    "hostPackages",
  );
  catalog.openDraft("editor", "parent");
  catalog.updateDraft("editor", "parent", {
    pluginConfiguration: {
      local: {
        hostPackages: [{ origin: "fixture", packageId: "custom", enabled: false }],
      },
    },
  });
  expect(catalog.saveDraft("editor", "parent").status).toBe("saved");
  expect(profilePluginPackages(catalog.resolve("reader", "child"))[0]?.enabled).toBe(false);
  catalog.openDraft("editor", "parent");
  catalog.updateDraft("editor", "parent", {
    pluginConfiguration: {
      local: {
        hostPackages: [{ origin: "fixture", packageId: "custom", enabled: "yes" }],
      },
    },
  });
  expect(catalog.saveDraft("editor", "parent").status).toBe("invalid");
});

function projectionProfile(value: PluginHostJson = null) {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(),
    schemas,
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
  });
  const created = catalog.createProfile("profile", "Projection profile", {
    pluginConfiguration: {
      local: {
        hostSettings: [{ origin: "fixture", packageId: "custom", value }],
      },
    },
  });
  if (created.status !== "created") throw new Error("Profile creation failed");
  return catalog.resolve("reader", "profile");
}
function projectionRecord(generation: string): ContributionRecord {
  return {
    key: { origin: "fixture", packageId: "custom", contributionId: "reduce", generation },
    package: {
      origin: "fixture",
      id: "custom",
      version: { major: 0, minor: 1, patch: 0 },
      digest: `sha256:${"a".repeat(64)}`,
    },
    registrationId: `${generation}-registration`,
    revision: `${generation}-record`,
    state: "eligible",
    descriptor: {
      kind: "transforming-hook",
      contributionId: "reduce",
      phase: "tool.after_result",
      handler: {
        id: "reduce",
        inputContract: "result-projection-input-v1",
        outputContract: "result-projection-output-v1",
      },
    },
  };
}
it("frozen customization rejects changed package metadata and remaps only runtime-local registration IDs", () => {
  const profile = projectionProfile();
  const frozen = resolvePluginCustomization(profile, [projectionRecord("old")]);
  const current = resolvePluginCustomization(profile, [projectionRecord("new")]);
  const restored = restorePluginCustomization(frozen, current);
  expect(restored?.bindings).toEqual(current.bindings);
  expect(restored?.loop).toEqual(frozen.loop);
  const changed = projectionRecord("new");
  expect(
    restorePluginCustomization(
      frozen,
      resolvePluginCustomization(profile, [
        { ...changed, package: { ...changed.package, digest: `sha256:${"b".repeat(64)}` } },
      ]),
    ),
  ).toBeUndefined();
  expect(
    restorePluginCustomization(
      frozen,
      resolvePluginCustomization(profile, [
        {
          ...changed,
          descriptor: { ...changed.descriptor, contributionId: "different" },
          key: { ...changed.key, contributionId: "different" },
        },
      ]),
    ),
  ).toBeUndefined();
  expect(
    restorePluginCustomization(
      frozen,
      resolvePluginCustomization(profile, [
        {
          ...changed,
          descriptor: {
            kind: "transforming-hook",
            contributionId: "reduce",
            phase: "tool.after_result",
            handler: {
              id: "different",
              inputContract: "result-projection-input-v1",
              outputContract: "result-projection-output-v1",
            },
          },
        },
      ]),
    ),
  ).toBeUndefined();
  expect(
    restorePluginCustomization(frozen, resolvePluginCustomization(profile, [])),
  ).toBeUndefined();
  const legacy = JSON.parse(JSON.stringify(frozen)) as PluginCustomizationResolution;
  const binding = legacy.bindings[0];
  if (!binding) throw new Error("Missing captured binding");
  delete (binding as unknown as Record<string, unknown>)["descriptorSha256"];
  expect(restorePluginCustomization(legacy, current)).toBeUndefined();
});
it("invalid per-tool projection settings refuse selection capture before admission", () => {
  const record = projectionRecord("current");
  expect(
    resolvePluginCustomization(
      projectionProfile({ resultProjection: { read: { enabled: false, maxBytes: 256 } } }),
      [record],
    ).bindings,
  ).toHaveLength(1);
  for (const value of [
    { resultProjection: { read: { maxBytes: 0 } } },
    { resultProjection: { read: { maxBytes: 4097 } } },
    { resultProjection: { command: { enabled: "yes" } } },
    { resultProjection: { unknown: { enabled: false } } },
  ])
    expect(() => resolvePluginCustomization(projectionProfile(value), [record])).toThrow(TypeError);
});

it("module expansion normalizes saved reads but rejects malformed writes and imports", () => {
  const hostLayout = [
    { slot: "left", collapsed: false, contents: [{ ...selector, expanded: "no" }] },
  ];
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "layout",
        {
          status: "available",
          definition: {
            id: "layout",
            displayName: "Layout",
            revision: "1",
            sections: { appearance: { local: { hostLayout } } },
          },
        },
      ],
    ]),
    schemas,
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
  });
  catalog.openDraft("editor", "layout");
  expect(catalog.resolve("editor", "layout").sections.appearance.values["hostLayout"]).toEqual([
    { ...hostLayout[0], contents: [{ ...selector, expanded: true }] },
  ]);
  for (const expanded of ["false", 0, null]) {
    const invalid = [{ slot: "left", collapsed: false, contents: [{ ...selector, expanded }] }];
    expect(() =>
      catalog.updateDraft("editor", "layout", { appearance: { local: { hostLayout: invalid } } }),
    ).toThrow("invalid plugin layout");
    expect(
      catalog.createProfile(`bad-${String(expanded)}`, "Invalid", {
        appearance: { local: { hostLayout: invalid } },
      }).status,
    ).toBe("invalid");
  }
  const valid = [{ slot: "left", collapsed: false, contents: [{ ...selector, expanded: false }] }];
  catalog.updateDraft("editor", "layout", { appearance: { local: { hostLayout: valid } } });
  expect(catalog.saveDraft("editor", "layout").status).toBe("saved");
  catalog.openDraft("reopened", "layout");
  expect(catalog.resolve("reopened", "layout").sections.appearance.values["hostLayout"]).toEqual(
    valid,
  );
});

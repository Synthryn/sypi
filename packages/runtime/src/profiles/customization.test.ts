import { expect, it } from "vitest";
import { ProfileDraftCatalog } from "./drafts.ts";
import { resolvePluginCustomization } from "./customization.ts";
import type { ProfileEntry, SectionSchemas } from "./resolve.ts";
import { profilePluginPackages } from "./plugin-packages.ts";
import { exportCoreProfile, importedCoreProfileSections } from "./import-export.ts";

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

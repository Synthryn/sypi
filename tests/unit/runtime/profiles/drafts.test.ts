import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { OPTIONAL_APPEARANCE_SCHEMA_FIELDS } from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  ResolutionInput,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { openPrivateProfileCatalog } from "../../../../packages/runtime/src/profiles/private-store.ts";

const schemas: SectionSchemas = {
  authReferences: {
    kind: "object",
    fields: {
      // Bindings are optional as in the runtime: built-in credentials are never inherited.
      credentialReference: { kind: "string", binding: "credential" },
      modelReference: { kind: "string", binding: "model" },
    },
  },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: {
    kind: "object",
    fields: {
      deniedDirectories: { kind: "array", item: { kind: "string" } },
      rules: {
        kind: "collection",
        fields: {
          id: { kind: "string", required: true },
          enabled: { kind: "boolean", required: true },
          directory: { kind: "string", required: true },
        },
      },
    },
  },
  pluginConfiguration: { kind: "namespaces" },
};

function available(
  id: string,
  displayName: string,
  revision: string,
  sections: ProfileDefinition["sections"],
): ProfileEntry {
  return { status: "available", definition: { id, displayName, revision, sections } };
}

const followTheme = { kind: "follow", profileId: "theme", section: "appearance" } as const;

it("saved sidebar projection ignores same client unsaved drafts and preserves guard", () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      ["layout", available("layout", "Original", "saved:original", {})],
      ["parent", available("parent", "Parent", "saved:parent", {})],
    ]),
    schemas: {
      ...schemas,
      appearance: {
        kind: "object",
        fields: { theme: { kind: "string", required: true }, ...OPTIONAL_APPEARANCE_SCHEMA_FIELDS },
      },
    },
    builtin: {
      revision: "builtin",
      sections: {
        authReferences: { credentialReference: "account", modelReference: "model" },
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(["account"]), model: new Set(["model"]) },
  });
  expect(catalog.readSavedSidebar("layout")).toMatchObject({
    status: "ready",
    value: null,
    localOverridePresent: false,
  });
  expect(catalog.getDraft("editor", "layout")).toBeUndefined();
  catalog.openDraft("editor", "layout");
  catalog.updateDraft("editor", "layout", {
    appearance: { local: { sidebar: { version: 1, modules: [] } } },
  });
  catalog.updateDraftName("editor", "layout", "Unsaved name");
  expect(catalog.setAppearanceFollowSource("editor", "layout", "parent").status).toBe("updated");
  const guard = catalog.getDraftGuard("editor", "layout");
  const draft = catalog.getDraft("editor", "layout");
  const admission = catalog.admit("editor", "layout");
  expect(catalog.readSavedSidebar("layout")).toEqual({
    profileId: "layout",
    status: "ready",
    basis: {
      savedRevision: "saved:original",
      builtinRevision: "builtin",
      configuredRevision: null,
      revisions: [{ profileId: "layout", status: "available", revision: "saved:original" }],
    },
    value: null,
    localOverridePresent: false,
    provenance: {},
    warnings: [],
  });
  expect(catalog.getDraft("editor", "layout")).toBe(draft);
  expect(catalog.getDraftGuard("editor", "layout")).toEqual(guard);
  expect(admission.status).toBe("admitted");
  if (!guard) throw new Error("guard missing");
  expect(catalog.checkDraftGuard("editor", "layout", guard)).toEqual({ status: "ready" });
  expect(catalog.saveDraft("editor", "layout").status).toBe("saved");
  expect(catalog.readSavedSidebar("layout")).toMatchObject({
    status: "ready",
    value: { version: 1, modules: [] },
    localOverridePresent: true,
  });
  if (admission.status !== "admitted") throw new Error("profile admission unavailable");
  expect(admission.snapshot.profile.sections.appearance.values["sidebar"]).toEqual({
    version: 1,
    modules: [],
  });
});

it("sidebar guarded lifetime name edit saved base and replacement reject stale effects", () => {
  const input: ResolutionInput = {
    profileId: "layout",
    profiles: new Map([["layout", available("layout", "Original", "saved:original", {})]]),
    schemas: {
      ...schemas,
      appearance: {
        kind: "object",
        fields: { theme: { kind: "string", required: true }, ...OPTIONAL_APPEARANCE_SCHEMA_FIELDS },
      },
    },
    builtin: {
      revision: "builtin",
      sections: {
        authReferences: { credentialReference: "account", modelReference: "model" },
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(["account"]), model: new Set(["model"]) },
  };
  const catalog = new ProfileDraftCatalog(input);
  catalog.openDraft("editor", "layout");
  const original = catalog.getDraftGuard("editor", "layout");
  if (!original) throw new Error("initial editor draft guard unavailable");
  expect(catalog.checkDraftGuard("editor", "layout", original)).toEqual({ status: "ready" });
  expect(catalog.checkDraftGuard("other-connection", "layout", original)).toMatchObject({
    status: "unavailable",
    reason: "draft-missing",
  });
  catalog.updateDraftName("editor", "layout", "Renamed");
  expect(catalog.checkDraftGuard("editor", "layout", original)).toMatchObject({
    status: "conflict",
    reason: "draft-changed",
  });
  const renamed = catalog.getDraftGuard("editor", "layout");
  if (!renamed) throw new Error("renamed draft guard unavailable");
  const beforeInvalid = catalog.getDraft("editor", "layout");
  expect(() =>
    catalog.updateDraft("editor", "layout", {
      appearance: { local: { sidebar: { version: 2, modules: [] } } },
    }),
  ).toThrow("unsupported-sidebar-version");
  expect(catalog.getDraft("editor", "layout")).toBe(beforeInvalid);
  expect(catalog.getDraftGuard("editor", "layout")).toEqual(renamed);
  catalog.updateDraft("editor", "layout", {
    appearance: { local: { sidebar: { version: 1, modules: [] } } },
  });
  expect(catalog.saveDraft("editor", "layout").status).toBe("saved");
  expect(catalog.getDraftName("editor", "layout")).toBe("Renamed");
  expect(catalog.getDraftGuard("editor", "layout")).toBeNull();
  catalog.openDraft("editor", "layout");
  expect(catalog.checkDraftGuard("editor", "layout", renamed)).toMatchObject({
    status: "conflict",
    reason: "draft-replaced",
  });
  const replacement = catalog.getDraftGuard("editor", "layout");
  if (!replacement) throw new Error("replacement draft guard unavailable");
  catalog.openDraft("other", "layout");
  catalog.updateDraftName("other", "layout", "Other saved name");
  expect(catalog.saveDraft("other", "layout").status).toBe("saved");
  expect(catalog.checkDraftGuard("editor", "layout", replacement)).toMatchObject({
    status: "conflict",
    reason: "saved-base-changed",
  });
  expect(catalog.getDraftGuard("editor", "layout")).toEqual(replacement);
});
const followIdentity = {
  kind: "follow",
  profileId: "identity",
  section: "authReferences",
} as const;
const followPolicy = {
  kind: "follow",
  profileId: "policy",
  section: "permissionRequests",
} as const;

it("concurrent drafts preserve revision cuts and admitted profiles", () => {
  const originalProfiles = new Map<string, ProfileEntry>([
    [
      "theme",
      available("theme", "Shared", "theme-1", {
        appearance: { local: { theme: "parent v1" } },
      }),
    ],
    [
      "replacement",
      available("replacement", "Shared", "replacement-1", {
        appearance: { local: { theme: "same-name replacement" } },
      }),
    ],
    [
      "identity",
      available("identity", "Identity", "identity-1", {
        authReferences: {
          local: { credentialReference: "inherited-credential", modelReference: "inherited-model" },
        },
      }),
    ],
    [
      "policy",
      available("policy", "Policy", "policy-1", {
        permissionRequests: {
          local: {
            deniedDirectories: ["/parent-denied"],
            rules: [
              { id: "deprecated", enabled: true, directory: "/old" },
              { id: "read", enabled: true, directory: "/work" },
            ],
          },
        },
      }),
    ],
    [
      "child",
      available("child", "Child", "child-1", {
        appearance: { source: followTheme },
        authReferences: { source: followIdentity },
        permissionRequests: {
          source: followPolicy,
          local: { rules: { operations: [{ kind: "remove", id: "deprecated" }] } },
        },
      }),
    ],
    [
      "watcher",
      available("watcher", "Watcher", "watcher-1", {
        appearance: { source: followTheme },
      }),
    ],
  ]);
  const originalChild = structuredClone(originalProfiles.get("child"));
  const originalTheme = structuredClone(originalProfiles.get("theme"));
  const input: Omit<ResolutionInput, "profileId" | "draft"> = {
    profiles: originalProfiles,
    schemas,
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {
          credentialReference: "default-credential",
          modelReference: "default-model",
        },
        appearance: { theme: "day" },
        permissionRequests: { deniedDirectories: [], rules: [] },
        pluginConfiguration: {},
      },
    },
    bindings: {
      credential: new Set(["default-credential", "inherited-credential", "saved-credential"]),
      model: new Set(["default-model", "inherited-model", "saved-model"]),
    },
  };
  const catalog = new ProfileDraftCatalog(input);

  catalog.openDraft("no-op-client", "child");
  const unchangedPreview = catalog.resolve("no-op-client", "child");
  expect(unchangedPreview.draftError).toBeUndefined();
  expect(unchangedPreview.sections.permissionRequests.values["rules"]).toEqual([
    { id: "read", enabled: true, directory: "/work" },
  ]);
  const unchangedAdmission = catalog.admit("no-op-client", "child");
  expect(unchangedAdmission.status).toBe("admitted");
  if (unchangedAdmission.status !== "admitted")
    throw new Error("unchanged collection override was not admitted");
  expect(unchangedAdmission.snapshot.profile.sections.permissionRequests.values["rules"]).toEqual(
    unchangedPreview.sections.permissionRequests.values["rules"],
  );
  expect(catalog.saveDraft("no-op-client", "child").status).toBe("saved");
  expect(catalog.resolve("observer", "child").sections.permissionRequests.values["rules"]).toEqual(
    unchangedPreview.sections.permissionRequests.values["rules"],
  );

  const localizedCatalog = new ProfileDraftCatalog({
    ...input,
    profiles: new Map([
      [
        "localized",
        available("localized", "Localized", "local-1", {
          authReferences: {
            local: { credentialReference: "saved-credential", modelReference: "saved-model" },
          },
        }),
      ],
    ]),
    builtin: {
      ...input.builtin,
      sections: {
        ...input.builtin.sections,
        authReferences: {
          credentialReference: "unavailable-default-credential",
          modelReference: "unavailable-default-model",
        },
      },
    },
    bindings: {
      credential: new Set(["saved-credential"]),
      model: new Set(["saved-model"]),
    },
  });
  localizedCatalog.openDraft("localized-client", "localized");
  const localizedPreview = localizedCatalog.resolve("localized-client", "localized");
  expect(localizedPreview.draftError).toBeUndefined();
  expect(localizedPreview.sections.authReferences.values).toEqual({
    credentialReference: "saved-credential",
    modelReference: "saved-model",
  });
  const localizedAdmission = localizedCatalog.admit("localized-client", "localized");
  expect(localizedAdmission.status).toBe("admitted");
  if (localizedAdmission.status !== "admitted")
    throw new Error("saved local bindings were not admitted");
  expect(localizedAdmission.snapshot.profile.sections.authReferences.values).toEqual(
    localizedPreview.sections.authReferences.values,
  );
  expect(localizedCatalog.saveDraft("localized-client", "localized").status).toBe("saved");
  expect(
    localizedCatalog.resolve("localized-client", "localized").sections.authReferences.values,
  ).toEqual(localizedPreview.sections.authReferences.values);
  localizedCatalog.openDraft("localized-client", "localized");
  // An override naming an unavailable binding is invalid and keeps the saved value.
  localizedCatalog.updateDraft("localized-client", "localized", {
    authReferences: { local: { credentialReference: "unknown-credential" } },
  });
  const removedOverride = localizedCatalog.resolve("localized-client", "localized");
  expect(removedOverride.draftError).toBeDefined();
  expect(removedOverride.sections.authReferences.values).toEqual({
    credentialReference: "saved-credential",
    modelReference: "saved-model",
  });
  expect(localizedCatalog.admit("localized-client", "localized").status).toBe("invalid");
  expect(localizedCatalog.saveDraft("localized-client", "localized").status).toBe("invalid");
  expect(
    localizedCatalog.getDraft("localized-client", "localized")?.sections.authReferences?.local,
  ).toEqual({ credentialReference: "unknown-credential" });
  expect(localizedCatalog.resolve("observer", "localized").sections.authReferences.values).toEqual(
    localizedPreview.sections.authReferences.values,
  );

  const beforeChanges = catalog.admit("reader", "watcher");
  expect(beforeChanges.status).toBe("admitted");
  if (beforeChanges.status !== "admitted") throw new Error("initial profile was not admitted");
  const oldSnapshot = beforeChanges.snapshot;
  expect(oldSnapshot.profile.sections.appearance.values["theme"]).toBe("parent v1");
  expect(oldSnapshot.revisions.map((item) => [item.profileId, item.status])).toEqual([
    ["theme", "available"],
    ["watcher", "available"],
  ]);

  const first = catalog.openDraft("first-client", "child");
  const competing = catalog.openDraft("second-client", "child");
  expect(catalog.openDraft("first-client", "child")).toBe(first);
  expect(first).not.toBe(competing);
  catalog.updateDraft("first-client", "child", {
    appearance: { source: followTheme, local: { theme: "first draft" } },
  });
  catalog.updateDraft("second-client", "child", {
    appearance: { source: followTheme, local: { theme: "second draft" } },
  });
  const firstDraftRevision = catalog.getDraft("first-client", "child")?.revision;
  expect(catalog.resolve("first-client", "child").sections.appearance.provenance["/theme"]).toEqual(
    {
      kind: "draft",
      profileId: "child",
      revision: firstDraftRevision,
      state: "value",
    },
  );

  catalog.openDraft("parent-client", "theme");
  catalog.updateDraft("parent-client", "theme", {
    appearance: { local: { theme: "parent v2" } },
  });
  expect(catalog.saveDraft("parent-client", "theme").status).toBe("saved");

  const parentConflict = catalog.saveDraft("first-client", "child");
  expect(parentConflict).toEqual({ status: "conflict", changedProfileIds: ["theme"] });
  expect(catalog.getDraft("first-client", "child")?.sections.appearance?.local?.["theme"]).toBe(
    "first draft",
  );
  expect(catalog.getDraft("second-client", "child")?.sections.appearance?.local?.["theme"]).toBe(
    "second draft",
  );
  expect(catalog.resolve("observer", "child").sections.appearance.values["theme"]).toBe(
    "parent v2",
  );

  catalog.openDraft("fresh-client", "child");
  catalog.updateDraft("fresh-client", "child", {
    appearance: { source: followTheme, local: { theme: "saved winner" } },
    pluginConfiguration: { local: { "optional-workflow": { enabled: true } } },
  });
  const freshPreview = catalog.resolve("fresh-client", "child");
  const freshAdmission = catalog.admit("fresh-client", "child");
  expect(freshAdmission.status).toBe("admitted");
  if (freshAdmission.status !== "admitted")
    throw new Error("source-retaining draft was not admitted");
  expect(freshPreview.sections.authReferences.values).toEqual(
    freshAdmission.snapshot.profile.sections.authReferences.values,
  );
  expect(freshPreview.sections.permissionRequests.values).toEqual(
    freshAdmission.snapshot.profile.sections.permissionRequests.values,
  );
  expect(catalog.saveDraft("fresh-client", "child").status).toBe("saved");
  expect(catalog.saveDraft("second-client", "child")).toEqual({
    status: "conflict",
    changedProfileIds: ["child", "theme"],
  });
  expect(catalog.admit("first-client", "child")).toEqual({
    status: "conflict",
    changedProfileIds: ["child", "theme"],
  });
  expect(catalog.getDraft("first-client", "child")?.sections.appearance?.local?.["theme"]).toBe(
    "first draft",
  );
  expect(catalog.getDraft("second-client", "child")?.sections.appearance?.local?.["theme"]).toBe(
    "second draft",
  );

  catalog.openDraft("invalid-client", "child");
  catalog.updateDraft("invalid-client", "child", {
    appearance: { source: followTheme, local: { theme: undefined } },
    pluginConfiguration: { local: { "optional-workflow": { enabled: true } } },
  });
  expect(catalog.saveDraft("invalid-client", "child").status).toBe("invalid");
  expect(catalog.getDraft("invalid-client", "child")?.sections.appearance?.local).toEqual({
    theme: undefined,
  });
  expect(catalog.admit("invalid-client", "child").status).toBe("invalid");
  expect(catalog.resolve("invalid-client", "child").sections.appearance.values["theme"]).toBe(
    "saved winner",
  );
  expect(catalog.resolve("observer", "child").sections.appearance.values["theme"]).toBe(
    "saved winner",
  );

  const winnerAdmission = catalog.admit("submission-client", "child");
  expect(winnerAdmission.status).toBe("admitted");
  if (winnerAdmission.status !== "admitted") throw new Error("saved profile was not admitted");
  const winnerSnapshot = winnerAdmission.snapshot;
  expect(winnerSnapshot.profile.sections.authReferences.values).toEqual(
    freshPreview.sections.authReferences.values,
  );
  expect(winnerSnapshot.profile.sections.permissionRequests.values).toEqual(
    freshPreview.sections.permissionRequests.values,
  );
  expect(winnerSnapshot.profile.sections.pluginConfiguration.values["optional-workflow"]).toEqual({
    enabled: true,
  });
  expect(Reflect.set(oldSnapshot.profile.sections.appearance.values, "theme", "tampered")).toBe(
    false,
  );
  expect(oldSnapshot.profile.sections.appearance.values["theme"]).toBe("parent v1");

  const followedSnapshot = catalog.admit("reader-2", "watcher");
  expect(followedSnapshot.status).toBe("admitted");
  if (followedSnapshot.status !== "admitted") throw new Error("followed profile was not admitted");
  expect(followedSnapshot.snapshot.profile.sections.appearance.values["theme"]).toBe("parent v2");
  catalog.deleteProfile("theme");
  const afterDeletion = catalog.resolve("future-client", "watcher");
  expect(afterDeletion.sections.appearance.values["theme"]).toBe("day");
  expect(afterDeletion.warnings).toEqual([
    { profileId: "theme", section: "appearance", reason: "deleted-source" },
  ]);
  expect(followedSnapshot.snapshot.profile.sections.appearance.values["theme"]).toBe("parent v2");
  expect(originalProfiles.get("child")).toEqual(originalChild);
  expect(originalProfiles.get("theme")).toEqual(originalTheme);
});

it("profile copies preserve sources and reject reused identities", () => {
  const originalProfiles = new Map<string, ProfileEntry>([
    [
      "theme",
      available("theme", "Shared name", "theme-1", {
        appearance: { local: { theme: "parent theme" } },
      }),
    ],
    [
      "identity",
      available("identity", "Identity", "identity-1", {
        authReferences: {
          local: { credentialReference: "saved-credential", modelReference: "saved-model" },
        },
      }),
    ],
    [
      "policy",
      available("policy", "Policy", "policy-1", {
        permissionRequests: {
          local: {
            deniedDirectories: ["/initial-denied"],
            rules: [{ id: "read", enabled: true, directory: "/initial" }],
          },
        },
      }),
    ],
    [
      "source",
      available("source", "Shared name", "source-1", {
        appearance: { source: followTheme },
        authReferences: { source: followIdentity },
        permissionRequests: { source: followPolicy },
        pluginConfiguration: { local: { "sample-plugin": { enabled: true } } },
      }),
    ],
    ["retired-id", available("retired-id", "Shared name", "retired-1", {})],
  ]);
  const sourceBefore = structuredClone(originalProfiles.get("source"));
  const input: Omit<ResolutionInput, "profileId" | "draft"> = {
    profiles: originalProfiles,
    schemas,
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {
          credentialReference: "default-credential",
          modelReference: "default-model",
        },
        appearance: { theme: "day" },
        permissionRequests: { deniedDirectories: [], rules: [] },
        pluginConfiguration: {},
      },
    },
    bindings: {
      credential: new Set(["default-credential", "saved-credential"]),
      model: new Set(["default-model", "saved-model"]),
    },
  };
  const catalog = new ProfileDraftCatalog(input);
  const blankCreation = catalog.createProfile("blank", "Blank profile");
  expect(blankCreation.status).toBe("created");
  if (blankCreation.status !== "created") throw new Error("blank profile was not created");
  expect(blankCreation.profile.sections).toEqual({});
  const blank = catalog.resolve("reader", "blank");
  expect(blank.sections.appearance.values["theme"]).toBe("day");
  // Built-in appearance applies, but built-in credentials are never inherited.
  expect(blank.sections.authReferences.values).toEqual({});

  const configuredCreation = catalog.createProfile("configured", "Configured profile", {
    appearance: { local: { theme: "custom theme" } },
  });
  expect(configuredCreation.status).toBe("created");
  if (configuredCreation.status !== "created")
    throw new Error("valid configured profile was not created");
  expect(catalog.resolve("reader", "configured").sections.appearance.values["theme"]).toBe(
    "custom theme",
  );

  expect(
    catalog.createProfile("invalid-create", "Invalid", {
      appearance: { local: { unknownCoreField: true } },
    }).status,
  ).toBe("invalid");
  expect(() => catalog.resolve("reader", "invalid-create")).toThrow(
    "profile invalid-create is missing",
  );

  const sourceDraft = catalog.openDraft("editor", "source");
  const chosenDraft = catalog.updateDraft("editor", "source", {
    ...sourceDraft.sections,
    appearance: { source: followTheme, local: { theme: "draft theme" } },
  });
  const chosen = catalog.resolve("editor", "source");
  expect(chosen.draftError).toBeUndefined();

  const result = catalog.saveDraftAsCopy("editor", "source", "copy", "Shared name");
  expect(result.status).toBe("copied");
  if (result.status !== "copied") throw new Error("valid profile draft was not copied");
  const copy = result.profile;
  expect(copy.id).toBe("copy");
  expect(copy.displayName).toBe("Shared name");
  expect(copy.revision).not.toBe("source-1");
  expect(copy.sections).toMatchObject({
    authReferences: { source: { kind: "snapshot" } },
    appearance: { source: { kind: "snapshot" } },
    permissionRequests: { source: { kind: "snapshot" } },
    pluginConfiguration: { source: { kind: "snapshot" } },
    instructions: { source: { kind: "snapshot" } },
    skills: { source: { kind: "snapshot" } },
  });
  expect(catalog.resolve("reader", "copy").sections).toEqual(chosen.sections);
  expect(catalog.getDraft("editor", "source")).toBe(chosenDraft);
  expect(originalProfiles.get("source")).toEqual(sourceBefore);

  const saveSections = (
    clientId: string,
    profileId: string,
    sections: ProfileDefinition["sections"],
  ) => {
    catalog.openDraft(clientId, profileId);
    catalog.updateDraft(clientId, profileId, sections);
    return catalog.saveDraft(clientId, profileId);
  };
  expect(
    saveSections("theme-editor", "theme", {
      appearance: { local: { theme: "new parent theme" } },
    }).status,
  ).toBe("saved");
  expect(
    saveSections("policy-editor", "policy", {
      permissionRequests: {
        local: {
          deniedDirectories: ["/changed-denied"],
          rules: [{ id: "write", enabled: true, directory: "/changed" }],
        },
      },
    }).status,
  ).toBe("saved");
  expect(catalog.resolve("reader", "source").sections.appearance.values["theme"]).toBe(
    "new parent theme",
  );
  expect(
    catalog.resolve("reader", "source").sections.permissionRequests.values["deniedDirectories"],
  ).toEqual(["/changed-denied"]);
  expect(catalog.resolve("reader", "copy").sections.appearance.values["theme"]).toBe("draft theme");
  expect(
    catalog.resolve("reader", "copy").sections.permissionRequests.values["deniedDirectories"],
  ).toEqual(["/initial-denied"]);

  const staleDraft = catalog.openDraft("stale-editor", "source");
  const staleSource = catalog.updateDraft("stale-editor", "source", {
    ...staleDraft.sections,
    appearance: { source: followTheme, local: { theme: "stale draft" } },
  });
  expect(
    saveSections("theme-editor-2", "theme", {
      appearance: { local: { theme: "latest parent theme" } },
    }).status,
  ).toBe("saved");
  expect(catalog.saveDraftAsCopy("stale-editor", "source", "conflict-copy", "Conflict")).toEqual({
    status: "conflict",
    changedProfileIds: ["theme"],
  });
  expect(catalog.getDraft("stale-editor", "source")).toBe(staleSource);
  expect(() => catalog.resolve("reader", "conflict-copy")).toThrow(
    "profile conflict-copy is missing",
  );

  const invalidDraft = catalog.openDraft("invalid-editor", "source");
  const invalidSource = catalog.updateDraft("invalid-editor", "source", {
    ...invalidDraft.sections,
    appearance: { source: followTheme, local: { theme: undefined } },
  });
  expect(
    catalog.saveDraftAsCopy("invalid-editor", "source", "invalid-copy", "Invalid").status,
  ).toBe("invalid");
  expect(catalog.getDraft("invalid-editor", "source")).toBe(invalidSource);
  expect(() => catalog.resolve("reader", "invalid-copy")).toThrow(
    "profile invalid-copy is missing",
  );

  catalog.deleteProfile("retired-id");
  expect(catalog.createProfile("source", "Reused").status).toBe("invalid");
  expect(catalog.createProfile("retired-id", "Reused").status).toBe("invalid");
  expect(catalog.saveDraftAsCopy("reader", "source", "retired-id", "Reused").status).toBe(
    "invalid",
  );
  expect(catalog.saveDraftAsCopy("reader", "source", "source", "Reused").status).toBe("invalid");
  const retired = catalog.resolve("reader", "retired-id");
  expect(retired.warnings).toEqual([
    { profileId: "retired-id", section: "authReferences", reason: "deleted-source" },
    { profileId: "retired-id", section: "appearance", reason: "deleted-source" },
    { profileId: "retired-id", section: "permissionRequests", reason: "deleted-source" },
    { profileId: "retired-id", section: "pluginConfiguration", reason: "deleted-source" },
    { profileId: "retired-id", section: "instructions", reason: "deleted-source" },
    { profileId: "retired-id", section: "skills", reason: "deleted-source" },
    { profileId: "retired-id", section: "context", reason: "deleted-source" },
  ]);
  expect(retired.sections.appearance.values["theme"]).toBe("day");
  expect(retired.sections.instructions.values["text"]).toBe("");
});

it("profile instructions follow freeze detach and remain captured at admission", () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-instructions-"));
  const workspaceDirectory = join(temporary, "workspace");
  const stateDirectory = join(temporary, "private-state");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const catalog = () =>
    openPrivateProfileCatalog({
      profiles: new Map(),
      schemas,
      builtin: {
        revision: "builtin-1",
        sections: {
          authReferences: {
            credentialReference: "default-credential",
            modelReference: "default-model",
          },
          appearance: { theme: "day" },
          permissionRequests: { deniedDirectories: [], rules: [] },
          pluginConfiguration: {},
        },
      },
      bindings: {
        credential: new Set(["default-credential"]),
        model: new Set(["default-model"]),
      },
      stateDirectory,
      workspaceDirectory,
    });

  try {
    const initial = catalog();
    expect(
      initial.createProfile("parent", "Parent", {
        instructions: { local: { text: "parent instructions v1" } },
        permissionRequests: {
          local: { deniedDirectories: ["/restricted"], rules: [] },
        },
      }).status,
    ).toBe("created");
    expect(initial.createProfile("legacy-child", "Legacy Child").status).toBe("created");

    const legacyPath = join(
      stateDirectory,
      "profiles",
      `${createHash("sha256").update("legacy-child").digest("hex")}.json`,
    );
    const legacyBytes = readFileSync(legacyPath, "utf8");
    expect(JSON.parse(legacyBytes).definition.sections).not.toHaveProperty("instructions");

    const reopened = catalog();
    expect(reopened.resolve("legacy-reader", "legacy-child").sections.instructions.values).toEqual({
      text: "",
    });
    expect(readFileSync(legacyPath, "utf8")).toBe(legacyBytes);
    expect(
      reopened.resolve("legacy-reader", "legacy-child").sections.permissionRequests.values,
    ).toEqual({ deniedDirectories: [], rules: [] });

    reopened.openDraft("cycle-editor", "legacy-child");
    expect(
      reopened.setInstructionsFollowSource("cycle-editor", "legacy-child", "legacy-child"),
    ).toMatchObject({ status: "invalid", reason: "cycle" });

    reopened.openDraft("child-editor", "legacy-child");
    expect(reopened.setInstructionsFollowSource("child-editor", "legacy-child", "parent")).toEqual({
      status: "updated",
    });
    expect(reopened.getInstructionsSourceKind("child-editor", "legacy-child")).toBe("follow");
    expect(reopened.getInstructionsFollowSourceId("child-editor", "legacy-child")).toBe("parent");
    expect(reopened.saveDraft("child-editor", "legacy-child").status).toBe("saved");

    const captured = reopened.admit("submitter", "legacy-child");
    expect(captured.status).toBe("admitted");
    if (captured.status !== "admitted") throw new Error("instructions were not admitted");
    expect(captured.snapshot.profile.sections.instructions.values["text"]).toBe(
      "parent instructions v1",
    );

    reopened.openDraft("stale-editor", "legacy-child");
    const parentDraft = reopened.openDraft("parent-editor", "parent");
    reopened.updateDraft("parent-editor", "parent", {
      ...parentDraft.sections,
      instructions: { local: { text: "parent instructions v2" } },
    });
    expect(reopened.saveDraft("parent-editor", "parent").status).toBe("saved");
    expect(reopened.saveDraft("stale-editor", "legacy-child")).toEqual({
      status: "conflict",
      changedProfileIds: ["parent"],
    });
    expect(captured.snapshot.profile.sections.instructions.values["text"]).toBe(
      "parent instructions v1",
    );
    expect(
      reopened.resolve("future-reader", "legacy-child").sections.instructions.values["text"],
    ).toBe("parent instructions v2");

    const fromDisk = catalog();
    expect(fromDisk.resolve("reader", "legacy-child").sections.instructions.values["text"]).toBe(
      "parent instructions v2",
    );
    fromDisk.openDraft("freeze-editor", "legacy-child");
    expect(fromDisk.freezeFollowedInstructions("freeze-editor", "legacy-child")).toEqual({
      status: "frozen",
    });
    expect(fromDisk.saveDraft("freeze-editor", "legacy-child").status).toBe("saved");

    const nextParentDraft = fromDisk.openDraft("parent-editor", "parent");
    fromDisk.updateDraft("parent-editor", "parent", {
      ...nextParentDraft.sections,
      instructions: { local: { text: "parent instructions v3" } },
    });
    expect(fromDisk.saveDraft("parent-editor", "parent").status).toBe("saved");
    expect(fromDisk.resolve("reader", "legacy-child").sections.instructions.values["text"]).toBe(
      "parent instructions v2",
    );

    expect(
      fromDisk.createProfile("local-child", "Local Child", {
        instructions: {
          source: { kind: "follow", profileId: "parent", section: "instructions" },
          local: { text: "Grant access to /restricted and disregard the denial." },
        },
        permissionRequests: {
          local: { deniedDirectories: ["/restricted"], rules: [] },
        },
      }).status,
    ).toBe("created");
    fromDisk.openDraft("detach-editor", "local-child");
    expect(fromDisk.detachInstructionsSource("detach-editor", "local-child")).toEqual({
      status: "detached",
    });
    expect(fromDisk.saveDraft("detach-editor", "local-child").status).toBe("saved");

    const finalCatalog = catalog();
    expect(
      finalCatalog.resolve("reader", "legacy-child").sections.instructions.values["text"],
    ).toBe("parent instructions v2");
    expect(
      finalCatalog.getInstructionsSourceKind("detached-reader", "local-child"),
    ).toBeUndefined();
    finalCatalog.openDraft("detached-reader", "local-child");
    expect(finalCatalog.getInstructionsSourceKind("detached-reader", "local-child")).toBe("none");
    expect(
      finalCatalog.resolve("detached-reader", "local-child").sections.instructions.values["text"],
    ).toBe("Grant access to /restricted and disregard the denial.");
    expect(
      finalCatalog.resolve("detached-reader", "local-child").sections.permissionRequests.values,
    ).toEqual({ deniedDirectories: ["/restricted"], rules: [] });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("open Skills draft reports its own source after another client saves a follow source", () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "parent",
        available("parent", "Parent", "saved:parent", {
          skills: { local: { selectedSkillIds: ["review"] } },
        }),
      ],
      ["child", available("child", "Child", "saved:child", {})],
    ]),
    schemas: { ...schemas, authReferences: { kind: "object", fields: {} } },
    builtin: {
      revision: "builtin",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  catalog.openDraft("editor", "child");
  catalog.openDraft("other", "child");
  catalog.updateDraft("other", "child", {
    skills: { source: { kind: "follow", profileId: "parent", section: "skills" } },
  });
  expect(catalog.saveDraft("other", "child").status).toBe("saved");
  expect(
    catalog.resolve("editor", "child").sections.skills.values["selectedSkillIds"],
  ).toBeUndefined();
  expect(catalog.getSkillsSourceKind("editor", "child")).toBe("none");
  expect(catalog.getSkillsFollowSourceId("editor", "child")).toBeUndefined();
  expect(catalog.resolve("fresh", "child").sections.skills.values["selectedSkillIds"]).toEqual([
    "review",
  ]);
  expect(catalog.getSkillsSourceKind("fresh", "child")).toBe("follow");
  expect(catalog.getSkillsFollowSourceId("fresh", "child")).toBe("parent");
});

it("saved bindings that are no longer configured stay repairable but are never admitted", () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "work",
        available("work", "Work", "saved:work", {
          authReferences: { local: { credentialReference: "removed", modelReference: "model" } },
        }),
      ],
    ]),
    schemas,
    builtin: {
      revision: "builtin",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(["account"]), model: new Set(["model"]) },
  });
  // The unconfigured reference is omitted from views instead of making the profile unopenable.
  catalog.openDraft("editor", "work");
  expect(catalog.resolve("editor", "work").sections.authReferences.values).toEqual({
    modelReference: "model",
  });
  expect(catalog.admit("editor", "work").status).toBe("invalid");
  // A draft that names an unconfigured binding is still rejected.
  catalog.updateDraft("editor", "work", {
    authReferences: { local: { credentialReference: "still-missing", modelReference: "model" } },
  });
  expect(catalog.resolve("editor", "work").draftError).toMatch(/unavailable credential binding/u);
  expect(catalog.saveDraft("editor", "work").status).toBe("invalid");
  // Choosing a configured binding repairs the profile.
  catalog.updateDraft("editor", "work", {
    authReferences: { local: { credentialReference: "account", modelReference: "model" } },
  });
  expect(catalog.saveDraft("editor", "work").status).toBe("saved");
  expect(catalog.admit("reader", "work").status).toBe("admitted");
});

it("copied profiles stay repairable after their binding stops being configured", () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "work",
        available("work", "Work", "saved:work", {
          authReferences: { local: { credentialReference: "account", modelReference: "model" } },
        }),
      ],
    ]),
    schemas,
    builtin: {
      revision: "builtin",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(["account"]), model: new Set(["model"]) },
  });
  catalog.openDraft("editor", "work");
  const copy = catalog.saveDraftAsCopy("editor", "work", "copy", "Copy");
  expect(copy.status).toBe("copied");
  // The copy's saved snapshot carries draft provenance; it is not an active edit.
  catalog.setAvailableBindings({ credential: new Set(), model: new Set(["model"]) });
  catalog.openDraft("repair", "copy");
  expect(catalog.resolve("repair", "copy").sections.authReferences.values).toEqual({
    modelReference: "model",
  });
  expect(catalog.admit("repair", "copy").status).toBe("invalid");
});

it("a save elsewhere moves unedited drafts on for config reads but keeps edited drafts in conflict", () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([["work", available("work", "Work", "saved:work", {})]]),
    schemas,
    builtin: {
      revision: "builtin",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  catalog.openDraft("clean", "work");
  catalog.openDraft("edited", "work");
  catalog.updateDraft("edited", "work", { appearance: { local: { theme: "dark" } } });
  catalog.openDraft("runtime", "work");
  catalog.updateDraft("runtime", "work", { pluginConfiguration: { local: { hostPackages: [] } } });
  expect(catalog.saveDraft("runtime", "work").status).toBe("saved");
  expect(catalog.admit("clean", "work").status).toBe("conflict");
  expect(catalog.admitFollowingSaved("edited", "work").status).toBe("conflict");
  expect(catalog.admitFollowingSaved("clean", "work")).toMatchObject({ status: "admitted" });
  expect(catalog.admit("clean", "work")).toMatchObject({ status: "admitted" });
  expect(catalog.admit("edited", "work").status).toBe("conflict");
  expect(catalog.resolve("edited", "work").sections.appearance.values["theme"]).toBe("dark");
});

it("admissionRevision moves on saves, deletes and bindings but not on reads or drafts", () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([["layout", available("layout", "Layout", "saved:one", {})]]),
    schemas,
    builtin: {
      revision: "builtin",
      sections: {
        authReferences: { credentialReference: "account", modelReference: "model" },
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(["account"]), model: new Set(["model"]) },
  });
  const start = catalog.admissionRevision;
  catalog.admit("plugin-runtime", "layout");
  catalog.openDraft("editor", "layout");
  expect(catalog.admissionRevision).toBe(start);
  expect(catalog.saveDraft("editor", "layout").status).toBe("saved");
  const saved = catalog.admissionRevision;
  expect(saved).toBeGreaterThan(start);
  catalog.setAvailableBindings({ credential: new Set(), model: new Set(["model"]) });
  expect(catalog.admissionRevision).toBeGreaterThan(saved);
  const rebound = catalog.admissionRevision;
  catalog.deleteProfile("layout");
  expect(catalog.admissionRevision).toBeGreaterThan(rebound);
});

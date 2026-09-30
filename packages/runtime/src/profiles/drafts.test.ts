import { expect, it } from "vitest";
import { ProfileDraftCatalog } from "./drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  ResolutionInput,
  SectionSchemas,
} from "./resolve.ts";

const schemas: SectionSchemas = {
  authReferences: {
    kind: "object",
    fields: {
      credentialReference: { kind: "string", required: true, binding: "credential" },
      modelReference: { kind: "string", required: true, binding: "model" },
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
  localizedCatalog.updateDraft("localized-client", "localized", {
    authReferences: { local: {} },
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
  ).toEqual({});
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
  expect(blank.sections.authReferences.values).toEqual({
    credentialReference: "default-credential",
    modelReference: "default-model",
  });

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
  for (const section of Object.keys(schemas) as (keyof typeof schemas)[])
    expect(copy.sections[section]?.source?.kind).toBe("snapshot");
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
  expect(retired.warnings).toHaveLength(4);
  expect(retired.sections.appearance.values["theme"]).toBe("day");
});

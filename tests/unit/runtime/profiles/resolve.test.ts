import { expect, it } from "vitest";
import {
  deleteProfileDefinition,
  REMOVE,
  resolveProfile,
  snapshotSection,
  type ProfileDefinition,
  type ProfileEntry,
  type ResolutionInput,
  type SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";

const schemas: SectionSchemas = {
  authReferences: {
    kind: "object",
    fields: {
      credentialReference: { kind: "string", required: true, binding: "credential" },
      modelReference: { kind: "string", required: true, binding: "model" },
    },
  },
  appearance: {
    kind: "object",
    fields: {
      theme: { kind: "string" },
      font: { kind: "string", nullable: true },
      accent: { kind: "string", nullable: true },
      layout: {
        kind: "object",
        fields: { compact: { kind: "boolean" }, scale: { kind: "number" } },
      },
      tabs: { kind: "array", item: { kind: "string" } },
    },
  },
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
  sections: ProfileDefinition["sections"],
  revision = "1",
  displayName = id,
): ProfileEntry {
  return {
    status: "available",
    definition: {
      id,
      displayName,
      revision,
      sections: {
        authReferences: {
          local: { credentialReference: "default-credential", modelReference: "default-model" },
        },
        ...sections,
      },
    },
  };
}

it("section follow and snapshots preserve provenance across deletion", () => {
  const profiles = new Map<string, ProfileEntry>([
    [
      "theme-source",
      available("theme-source", {
        appearance: {
          local: { theme: "night", font: "mono", layout: { scale: 2 }, tabs: ["parent"] },
        },
        // A profile-level cycle is legal because these section edges do not cycle.
        permissionRequests: {
          source: { kind: "follow", profileId: "child", section: "permissionRequests" },
        },
      }),
    ],
    [
      "permission-source",
      available("permission-source", {
        permissionRequests: {
          local: {
            deniedDirectories: ["/private"],
            rules: [
              { id: "read", enabled: true, directory: "/work" },
              { id: "old", enabled: true, directory: "/old" },
            ],
          },
        },
      }),
    ],
    [
      "child",
      available(
        "child",
        {
          appearance: {
            source: { kind: "follow", profileId: "theme-source", section: "appearance" },
            local: { layout: { compact: true }, tabs: ["local"] },
          },
          permissionRequests: {
            source: {
              kind: "follow",
              profileId: "permission-source",
              section: "permissionRequests",
            },
            local: {
              rules: {
                operations: [
                  { kind: "enable", id: "read", enabled: false },
                  { kind: "override", id: "read", values: { directory: "/child" } },
                  { kind: "remove", id: "old" },
                ],
              },
            },
          },
          pluginConfiguration: {
            local: { "unknown.plugin": { untouched: [1, null, { feature: true }] } },
          },
        },
        "child-1",
      ),
    ],
  ]);
  const input: ResolutionInput = {
    profileId: "child",
    profiles,
    schemas,
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {
          credentialReference: "default-credential",
          modelReference: "default-model",
        },
        appearance: {
          theme: "day",
          font: "system",
          accent: "blue",
          layout: { compact: false, scale: 1 },
          tabs: ["default"],
        },
        permissionRequests: { deniedDirectories: ["/system"], rules: [] },
        pluginConfiguration: {},
      },
    },
    configured: { revision: "configured-1", sections: { appearance: { theme: "configured" } } },
    bindings: { credential: new Set(["default-credential"]), model: new Set(["default-model"]) },
    draft: {
      revision: "draft-1",
      sections: { appearance: { local: { layout: { scale: 3 }, accent: null, font: REMOVE } } },
    },
  };
  const savedOnly = { ...input };
  Reflect.deleteProperty(savedOnly, "draft");
  const savedChild = structuredClone(profiles.get("child"));
  const admitted = resolveProfile(input);
  expect(admitted.sections.appearance.values).toEqual({
    theme: "night",
    layout: { compact: true, scale: 3 },
    tabs: ["local"],
    accent: null,
  });
  expect(admitted.sections.appearance.provenance["/theme"]).toEqual({
    kind: "saved",
    profileId: "theme-source",
    revision: "1",
    state: "value",
  });
  expect(admitted.sections.appearance.provenance["/layout/compact"]).toEqual({
    kind: "saved",
    profileId: "child",
    revision: "child-1",
    state: "value",
  });
  expect(admitted.sections.appearance.provenance["/layout/scale"]).toEqual({
    kind: "draft",
    profileId: "child",
    revision: "draft-1",
    state: "value",
  });
  expect(admitted.sections.appearance.provenance["/font"]?.state).toBe("removed");
  expect(admitted.sections.appearance.provenance["/accent"]?.state).toBe("value");
  expect(admitted.sections.permissionRequests.values).toEqual({
    deniedDirectories: ["/private"],
    rules: [{ id: "read", enabled: false, directory: "/child" }],
  });
  expect(admitted.sections.permissionRequests.provenance["/rules/read/directory"]?.profileId).toBe(
    "child",
  );
  expect(admitted.sections.permissionRequests.provenance["/rules/old"]?.state).toBe("removed");
  expect(admitted.sections.pluginConfiguration.values["unknown.plugin"]).toEqual({
    untouched: [1, null, { feature: true }],
  });
  expect(Object.isFrozen(admitted.sections.appearance.values["layout"])).toBe(true);
  expect(Reflect.set(admitted.sections.appearance.values, "theme", "mutated")).toBe(false);
  expect(admitted.sections.appearance.values["theme"]).toBe("night");

  const sectionCopy = snapshotSection(admitted.sections.appearance);
  expect(sectionCopy).not.toBe(admitted.sections.appearance);
  profiles.set(
    "snapshot-child",
    available("snapshot-child", {
      appearance: { source: { kind: "snapshot", section: sectionCopy } },
    }),
  );
  profiles.set(
    "theme-source",
    available(
      "theme-source",
      { appearance: { local: { theme: "new-parent", layout: { scale: 8 } } } },
      "2",
    ),
  );
  expect(resolveProfile(input).sections.appearance.values["theme"]).toBe("new-parent");
  expect(resolveProfile({ ...savedOnly, profileId: "snapshot-child" }).sections.appearance).toEqual(
    sectionCopy,
  );
  expect(admitted.sections.appearance.values["theme"]).toBe("night");
  expect(admitted.sections.appearance.provenance["/theme"]?.revision).toBe("1");

  const minimalSnapshot = snapshotSection(
    resolveProfile({
      ...savedOnly,
      profileId: "minimal",
      profiles: new Map([["minimal", available("minimal", {})]]),
      configured: { revision: "minimal", sections: {} },
      builtin: {
        ...input.builtin,
        sections: { ...input.builtin.sections, appearance: { theme: "minimal" } },
      },
    }).sections.appearance,
  );
  profiles.set(
    "minimal",
    available("minimal", {
      appearance: { source: { kind: "snapshot", section: minimalSnapshot } },
    }),
  );
  expect(resolveProfile({ ...savedOnly, profileId: "minimal" }).sections.appearance).toEqual(
    minimalSnapshot,
  );

  const deleted = deleteProfileDefinition(profiles, "theme-source");
  expect(deleted.get("theme-source")).toEqual({ status: "deleted" });
  expect(profiles.get("theme-source")?.status).toBe("available");
  const reusedName = new Map(deleted);
  reusedName.set(
    "new-identity",
    available(
      "new-identity",
      { appearance: { local: { theme: "must-not-retarget" } } },
      "1",
      "theme-source",
    ),
  );
  const afterDeletion = resolveProfile({ ...input, profiles: reusedName });
  expect(afterDeletion.sections.appearance.values).toEqual({
    theme: "configured",
    layout: { compact: true, scale: 3 },
    tabs: ["local"],
    accent: null,
  });
  expect(afterDeletion.warnings).toEqual([
    { profileId: "theme-source", section: "appearance", reason: "deleted-source" },
  ]);
  expect(afterDeletion.sections.appearance.provenance["/theme"]).toEqual({
    kind: "configured",
    profileId: null,
    revision: "configured-1",
    state: "value",
  });
  expect(afterDeletion.sections.permissionRequests).toEqual(admitted.sections.permissionRequests);
  expect(
    resolveProfile({ ...savedOnly, profiles: reusedName, profileId: "snapshot-child" }).sections
      .appearance,
  ).toEqual(sectionCopy);
  expect(admitted.sections.appearance).toEqual(sectionCopy);
  const deletedChild = { ...input, profiles: deleteProfileDefinition(reusedName, "child") };
  expect(() => resolveProfile(deletedChild)).toThrow(
    "required field missing at /credentialReference",
  );
  expect(
    resolveProfile({
      ...deletedChild,
      schemas: {
        ...schemas,
        authReferences: {
          kind: "object",
          fields: {
            credentialReference: { kind: "string", binding: "credential" },
            modelReference: { kind: "string", binding: "model" },
          },
        },
      },
    }).warnings,
  ).toEqual([
    { profileId: "child", section: "authReferences", reason: "deleted-source" },
    { profileId: "child", section: "appearance", reason: "deleted-source" },
    { profileId: "child", section: "permissionRequests", reason: "deleted-source" },
    { profileId: "child", section: "pluginConfiguration", reason: "deleted-source" },
    { profileId: "child", section: "instructions", reason: "deleted-source" },
    { profileId: "child", section: "skills", reason: "deleted-source" },
    { profileId: "child", section: "context", reason: "deleted-source" },
  ]);

  const deletedPermissions = deleteProfileDefinition(profiles, "permission-source");
  const permissionFallback = resolveProfile({ ...input, profiles: deletedPermissions });
  expect(permissionFallback.sections.permissionRequests.values).toEqual({
    deniedDirectories: ["/system"],
    rules: [],
  });
  expect(permissionFallback.sections.permissionRequests.provenance["/rules"]).toEqual({
    kind: "builtin",
    profileId: null,
    revision: "builtin-1",
    state: "value",
  });
  expect(permissionFallback.warnings).toEqual([
    { profileId: "permission-source", section: "permissionRequests", reason: "deleted-source" },
  ]);
  expect(permissionFallback.sections.appearance).toEqual(resolveProfile(input).sections.appearance);
  expect(permissionFallback.sections.pluginConfiguration).toEqual(
    admitted.sections.pluginConfiguration,
  );
  expect(admitted.sections.permissionRequests.values["rules"]).toEqual([
    { id: "read", enabled: false, directory: "/child" },
  ]);
  const preservedDraft = resolveProfile({
    ...input,
    profiles: deletedPermissions,
    draft: {
      revision: "after-deletion",
      sections: {
        ...input.draft?.sections,
        permissionRequests: {
          local: {
            deniedDirectories: ["/draft-denied"],
            rules: {
              operations: [
                { kind: "override", id: "read", values: { directory: "/draft" } },
                { kind: "enable", id: "read", enabled: true },
              ],
            },
          },
        },
      },
    },
  });
  expect(preservedDraft.draftError).toBeUndefined();
  expect(preservedDraft.sections.permissionRequests.values).toEqual({
    deniedDirectories: ["/draft-denied"],
    rules: [],
  });
  expect(preservedDraft.sections.appearance.values).toEqual(
    permissionFallback.sections.appearance.values,
  );
  expect(preservedDraft.sections.appearance.provenance["/layout/scale"]?.revision).toBe(
    "after-deletion",
  );
  expect(preservedDraft.warnings).toEqual(permissionFallback.warnings);
  const replacedDraft = resolveProfile({
    ...input,
    profiles: deletedPermissions,
    draft: {
      revision: "replacement",
      sections: {
        permissionRequests: {
          local: { rules: [{ id: "chosen", enabled: false, directory: "/chosen" }] },
        },
      },
    },
  });
  expect(replacedDraft.draftError).toBeUndefined();
  expect(replacedDraft.sections.permissionRequests.values["rules"]).toEqual([
    { id: "chosen", enabled: false, directory: "/chosen" },
  ]);
  const unrelatedDraft = resolveProfile({
    ...input,
    profiles: deletedPermissions,
    draft: {
      revision: "unrelated",
      sections: {
        permissionRequests: {
          local: { rules: { operations: [{ kind: "enable", id: "unrelated", enabled: true }] } },
        },
      },
    },
  });
  expect(unrelatedDraft.draftError).toContain("invalid enable at /rules/unrelated");
  expect(unrelatedDraft.sections.permissionRequests.values["rules"]).toEqual([]);
  const malformedOrphan = resolveProfile({
    ...input,
    profiles: deletedPermissions,
    draft: {
      revision: "malformed",
      sections: {
        permissionRequests: {
          local: {
            rules: {
              operations: [{ kind: "override", id: "read", values: { deniedDirectores: [] } }],
            },
          },
        },
      },
    },
  });
  expect(malformedOrphan.draftError).toContain("unknown core field /rules/read/deniedDirectores");
  const ordinaryMissing = new Map(profiles);
  ordinaryMissing.set(
    "permission-source",
    available("permission-source", { permissionRequests: { local: { rules: [] } } }),
  );
  expect(() => resolveProfile({ ...input, profiles: ordinaryMissing })).toThrow(
    "invalid enable at /rules/read",
  );
  const transitiveDeletion = new Map(deletedPermissions);
  transitiveDeletion.set(
    "downstream",
    available("downstream", {
      permissionRequests: {
        source: { kind: "follow", profileId: "child", section: "permissionRequests" },
        local: { rules: { operations: [{ kind: "enable", id: "read", enabled: true }] } },
      },
    }),
  );
  expect(
    resolveProfile({ ...savedOnly, profiles: transitiveDeletion, profileId: "downstream" }).sections
      .permissionRequests.values["rules"],
  ).toEqual([]);
  for (const status of ["corrupt", "unreadable"] as const) {
    const unavailable = new Map(deletedPermissions);
    unavailable.set("permission-source", { status });
    expect(() => resolveProfile({ ...input, profiles: unavailable })).toThrow(
      `profile permission-source is ${status}`,
    );
  }

  // Absent inherits, null stays a value, and removal remains distinct through a snapshot.
  const saved = resolveProfile(savedOnly);
  expect(saved.sections.appearance.values["font"]).toBe("system");
  expect(saved.sections.appearance.values["accent"]).toBe("blue");
  const badDraft = resolveProfile({
    ...input,
    draft: {
      revision: "bad",
      sections: { permissionRequests: { local: { deniedDirectores: ["/typo"] } } },
    },
  });
  expect(badDraft.draftError).toContain("unknown core field /deniedDirectores");
  expect(badDraft.sections).toEqual(saved.sections);
  expect(profiles.get("child")).toEqual(savedChild);

  const cycle = new Map(profiles);
  cycle.set(
    "theme-source",
    available("theme-source", {
      appearance: { source: { kind: "follow", profileId: "child", section: "appearance" } },
    }),
  );
  expect(() => resolveProfile({ ...savedOnly, profiles: cycle })).toThrow(
    "section inheritance cycle",
  );
  expect(
    resolveProfile({
      ...input,
      draft: {
        revision: "cycle",
        sections: {
          appearance: { source: { kind: "follow", profileId: "child", section: "appearance" } },
        },
      },
    }).sections,
  ).toEqual(saved.sections);

  for (const status of ["corrupt", "unreadable"] as const) {
    const unavailable = new Map(reusedName);
    unavailable.set("theme-source", { status });
    expect(() => resolveProfile({ ...input, profiles: unavailable })).toThrow(
      `profile theme-source is ${status}`,
    );
  }
  const missing = new Map(profiles);
  missing.delete("theme-source");
  expect(() => resolveProfile({ ...input, profiles: missing })).toThrow(
    "profile theme-source is missing",
  );
  for (const binding of ["credential", "model"] as const) {
    expect(() =>
      resolveProfile({
        ...input,
        profiles: reusedName,
        bindings: { ...input.bindings, [binding]: new Set(["unrelated-account"]) },
      }),
    ).toThrow(`unavailable ${binding} binding`);
  }
  expect(
    resolveProfile({
      ...input,
      draft: {
        revision: "missing",
        sections: { authReferences: { local: { credentialReference: REMOVE } } },
      },
    }).draftError,
  ).toContain("required field missing at /credentialReference");
  expect(afterDeletion.sections.authReferences.values).toEqual({
    credentialReference: "default-credential",
    modelReference: "default-model",
  });

  for (const local of [
    { deniedDirectores: [] },
    { actualGrants: ["write"] },
    {
      rules: [
        { id: "same", enabled: true, directory: "/a" },
        { id: "same", enabled: true, directory: "/b" },
      ],
    },
    { rules: { operations: [{ kind: "enable", id: "missing", enabled: true }] } },
    { rules: { operations: [{ kind: "override", id: "missing", values: { directory: "/new" } }] } },
  ]) {
    expect(
      resolveProfile({
        ...input,
        draft: { revision: "invalid", sections: { permissionRequests: { local } } },
      }).draftError,
    ).toBeDefined();
  }
  const stateLeak = new Map(profiles);
  stateLeak.set(
    "child",
    available("child", { sessions: { local: { history: [] } } } as ProfileDefinition["sections"]),
  );
  expect(() => resolveProfile({ ...input, profiles: stateLeak })).toThrow(
    "unknown core section sessions",
  );
  expect(
    resolveProfile({
      ...input,
      draft: {
        revision: "replace",
        sections: {
          permissionRequests: {
            local: { rules: [{ id: "only", enabled: false, directory: "/safe" }] },
          },
        },
      },
    }).sections.permissionRequests.values["rules"],
  ).toEqual([{ id: "only", enabled: false, directory: "/safe" }]);
});

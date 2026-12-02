import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import {
  REMOVE,
  snapshotSection,
  type ProfileDefinition,
  type ProfileEntry,
  type SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  openPrivateProfileCatalog,
  openPrivateProfileStore,
} from "../../../../packages/runtime/src/profiles/private-store.ts";
import { openSessionViewStore } from "../../../../packages/runtime/src/storage/session-views.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { RuntimeSubmissionAdmission } from "../../../../packages/runtime/src/sessions/admission.ts";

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

function input(profiles: ReadonlyMap<string, ProfileEntry> = new Map()) {
  return {
    profiles,
    schemas,
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: { credentialReference: "credential-a", modelReference: "model-a" },
        appearance: { theme: "default" },
        permissionRequests: { deniedDirectories: [], rules: [] },
        pluginConfiguration: {},
      },
    },
    bindings: {
      credential: new Set(["credential-a", "credential-b"]),
      model: new Set(["model-a", "model-b"]),
    },
  };
}

function editPlugin(
  catalog: ReturnType<typeof openPrivateProfileCatalog>,
  clientId: string,
  writer: string,
) {
  const draft = catalog.openDraft(clientId, "profile-b");
  const current = draft.sections.pluginConfiguration;
  catalog.updateDraft(clientId, "profile-b", {
    ...draft.sections,
    pluginConfiguration: {
      ...(current?.source === undefined ? {} : { source: current.source }),
      local: { removed: REMOVE, writer },
    },
  });
}

function editAppearance(
  catalog: ReturnType<typeof openPrivateProfileCatalog>,
  clientId: string,
  profileId: string,
  theme: string,
) {
  const draft = catalog.openDraft(clientId, profileId);
  catalog.updateDraft(clientId, profileId, {
    ...draft.sections,
    appearance: { local: { theme } },
  });
}

it.each(["save", "delete"] as const)(
  "single profile reads preserve concurrent revision conflicts on %s",
  (operation) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-conflict-"));
    const workspaceDirectory = join(temporary, "workspace");
    const stateDirectory = join(temporary, "private-state");
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    try {
      const options = { stateDirectory, workspaceDirectory };
      const writer = openPrivateProfileStore(options);
      const original: ProfileDefinition = {
        id: "profile-a",
        displayName: "Original",
        revision: "a",
        sections: {},
      };
      expect(writer.create(original, [])).toEqual([]);
      const reader = openPrivateProfileStore(options);
      expect(reader.loadProfile(original.id)).toMatchObject({
        status: "available",
        definition: { revision: "a" },
      });
      const published = { ...original, displayName: "Published", revision: "b" };
      expect(writer.save(published, [])).toEqual([]);
      // Fresh reads must not replace the first revision used for optimistic writes.
      expect(reader.loadProfile(original.id)).toMatchObject({
        status: "available",
        definition: { revision: "b" },
      });
      const rejected =
        operation === "save"
          ? reader.save({ ...original, revision: "c" }, [])
          : reader.delete(original.id);
      expect(rejected).toEqual(operation === "save" ? [original.id] : false);
      expect(openPrivateProfileStore(options).loadProfile(original.id)).toEqual({
        status: "available",
        definition: published,
      });
      const fresh = openPrivateProfileStore(options);
      fresh.loadProfile(original.id);
      const accepted =
        operation === "save"
          ? fresh.save({ ...published, revision: "c" }, [])
          : fresh.delete(original.id);
      expect(accepted).toEqual(operation === "save" ? [] : true);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

it.each(["available", "deleted"] as const)(
  "single profile reads reject colliding Unicode identities for %s records",
  (status) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-identity-"));
    const workspaceDirectory = join(temporary, "workspace");
    const stateDirectory = join(temporary, "private-state");
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    try {
      const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
      const profile: ProfileDefinition = {
        id: "\uFFFD",
        displayName: "Replacement",
        revision: "a",
        sections: {},
      };
      expect(store.create(profile, [])).toEqual([]);
      if (status === "deleted") store.delete(profile.id);
      expect(store.loadProfile(profile.id)?.status).toBe(status);
      expect(() => store.loadProfile("\uD800")).toThrow(/identity/u);
      expect(() => store.loadProfile("\uDC00")).toThrow(/identity/u);
      const saved = store.savedProfileReadMap();
      expect(saved.get(profile.id)?.status).toBe(status);
      expect(saved.get("\uD800")).toEqual({ status: "corrupt" });
      expect(saved.get("\uDC00")).toEqual({ status: "corrupt" });
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

it("single profile reads remain fresh and fail closed on corrupt records", () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-read-"));
  const workspaceDirectory = join(temporary, "workspace");
  const stateDirectory = join(temporary, "private-state");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  try {
    const catalog = openPrivateProfileCatalog({
      ...input(),
      stateDirectory,
      workspaceDirectory,
    });
    expect(catalog.createProfile("profile-a", "A").status).toBe("created");
    expect(catalog.createProfile("profile-b", "B").status).toBe("created");
    const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
    const path = join(
      stateDirectory,
      "profiles",
      `${createHash("sha256").update("profile-a").digest("hex")}.json`,
    );
    const original = readFileSync(path, "utf8");
    const updated = JSON.parse(original);
    updated.definition.displayName = "Edited externally";
    writeFileSync(path, JSON.stringify(updated));
    expect(store.loadProfile("profile-a")).toMatchObject({
      status: "available",
      definition: { displayName: "Edited externally" },
    });
    writeFileSync(path, "{");
    expect(() => store.loadProfile("profile-a")).toThrow(/JSON/u);
    expect(store.loadProfile("profile-b")).toMatchObject({ status: "available" });
    writeFileSync(path, original);
    expect(store.loadProfile("profile-a")).toMatchObject({
      status: "available",
      definition: { displayName: "A" },
    });
    writeFileSync(path, JSON.stringify({ ...updated, id: "profile-b" }));
    expect(() => store.loadProfile("profile-a")).toThrow(/identity/u);
    writeFileSync(path, original);
    catalog.deleteProfile("profile-a");
    expect(store.loadProfile("profile-a")).toEqual({ status: "deleted" });
    expect(store.loadProfile("missing")).toBeUndefined();
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("private state reopens profiles and session views without replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-state-"));
  const workspaceDirectory = join(temporary, "workspace");
  const stateDirectory = join(temporary, "private-state");
  const databasePath = join(temporary, "journal.sqlite");
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  try {
    expect(() =>
      openPrivateProfileStore({
        stateDirectory: join(workspaceDirectory, ".private-state"),
        workspaceDirectory,
      }),
    ).toThrow(/outside the workspace/u);

    journal = await openJournal(databasePath);
    const catalog = openPrivateProfileCatalog({
      ...input(),
      stateDirectory,
      workspaceDirectory,
    });
    const createdA = catalog.createProfile("profile-a", "A", {
      authReferences: {
        local: { credentialReference: "credential-a", modelReference: "model-a" },
      },
      appearance: { local: { theme: "day" } },
      permissionRequests: {
        local: {
          deniedDirectories: ["/private"],
          rules: [
            { id: "read", enabled: true, directory: "/workspace" },
            { id: "secret", enabled: true, directory: "/private" },
          ],
        },
      },
      pluginConfiguration: {
        local: {
          retained: {
            pluginValue: "opaque",
            __sypi_private_profile_value_v1__: "literal user data",
          },
          removed: { enabled: true },
        },
      },
    });
    expect(createdA.status).toBe("created");

    const parent = catalog.resolve("seed", "profile-a");
    const createdB = catalog.createProfile("profile-b", "B", {
      authReferences: {
        source: { kind: "follow", profileId: "profile-a", section: "authReferences" },
      },
      appearance: {
        source: { kind: "snapshot", section: snapshotSection(parent.sections.appearance) },
      },
      permissionRequests: {
        source: { kind: "follow", profileId: "profile-a", section: "permissionRequests" },
        local: {
          rules: {
            operations: [
              { kind: "remove", id: "secret" },
              { kind: "enable", id: "read", enabled: false },
            ],
          },
        },
      },
      pluginConfiguration: {
        source: { kind: "follow", profileId: "profile-a", section: "pluginConfiguration" },
        local: { removed: REMOVE },
      },
    });
    expect(createdB.status).toBe("created");
    expect(catalog.createProfile("profile-deleted", "Temporary").status).toBe("created");
    catalog.deleteProfile("profile-deleted");

    const scope: JournalScope = {
      identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
      clientId: "client-1",
      submissionId: "submission-1",
    };
    const admission = await new RuntimeSubmissionAdmission({ profiles: catalog, journal }).admit({
      scope,
      profileId: "profile-b",
      message: { text: "captured profile settings" },
    });
    expect(admission.status).toBe("admitted");
    if (admission.status !== "admitted") throw new Error("profile admission was not captured");
    const admittedProfile = admission.admission.profile;

    editPlugin(catalog, "editor-b", "first");
    expect(catalog.saveDraft("editor-b", "profile-b").status).toBe("saved");
    const draftA = catalog.openDraft("editor-a", "profile-a");
    catalog.updateDraft("editor-a", "profile-a", {
      ...draftA.sections,
      authReferences: {
        local: { credentialReference: "credential-b", modelReference: "model-b" },
      },
      appearance: { local: { theme: "night" } },
    });
    expect(catalog.saveDraft("editor-a", "profile-a").status).toBe("saved");
    expect(admittedProfile.profile.sections.authReferences.values["credentialReference"]).toBe(
      "credential-a",
    );

    const currentB = catalog.resolve("reader", "profile-b");
    expect(currentB.sections.authReferences.values["credentialReference"]).toBe("credential-b");
    expect(currentB.sections.appearance.values["theme"]).toBe("day");
    expect(currentB.sections.permissionRequests.values["deniedDirectories"]).toEqual(["/private"]);
    expect(currentB.sections.permissionRequests.values["rules"]).toEqual([
      { id: "read", enabled: false, directory: "/workspace" },
    ]);
    expect(currentB.sections.pluginConfiguration.values["removed"]).toBeUndefined();
    expect(currentB.sections.pluginConfiguration.values["retained"]).toEqual({
      pluginValue: "opaque",
      __sypi_private_profile_value_v1__: "literal user data",
    });
    expect(
      catalog
        .listProfiles()
        .map(({ id }) => id)
        .toSorted(),
    ).toEqual(["profile-a", "profile-b"]);
    expect(catalog.loadProfile("profile-b")).toMatchObject({
      status: "available",
      definition: { id: "profile-b" },
    });

    const intent = await journal.recordIntent(scope, "effect-1", { kind: "external-write" });
    const canonical = await journal.readSubmission(scope);
    expect(canonical?.recovery).toBe("outcome-unknown");
    if (!canonical) throw new Error("SQLite admission disappeared");
    const viewStore = openSessionViewStore({ stateDirectory, workspaceDirectory });
    expect(
      viewStore.saveSessionView({
        identity: scope.identity,
        clientId: scope.clientId,
        submissionId: scope.submissionId,
        profileId: admission.admission.profileId,
        sequence: admission.admission.sequence,
        status: "reconciliation-required",
        journal: canonical,
      }),
    ).toBe("saved");
    expect(intent.sequence).toBe("2");
    const journalSequence = await journal.lastSequence();

    const winner = openPrivateProfileCatalog({
      ...input(),
      stateDirectory,
      workspaceDirectory,
    });
    const stale = openPrivateProfileCatalog({
      ...input(),
      stateDirectory,
      workspaceDirectory,
    });
    editPlugin(winner, "winner", "winner");
    editPlugin(stale, "stale", "stale");
    expect(winner.saveDraft("winner", "profile-b").status).toBe("saved");
    expect(stale.saveDraft("stale", "profile-b")).toEqual({
      status: "conflict",
      changedProfileIds: ["profile-b"],
    });
    expect(stale.hasUnsavedChanges("stale", "profile-b")).toBe(true);
    expect(
      openPrivateProfileStore({ stateDirectory, workspaceDirectory }).loadProfile("profile-b")
        ?.status,
    ).toBe("available");

    await journal.close();
    journal = undefined;
    journal = await openJournal(databasePath);
    const reopened = openPrivateProfileCatalog({
      ...input(),
      stateDirectory,
      workspaceDirectory,
    });
    expect(reopened.resolve("reader", "profile-b").sections.appearance.values["theme"]).toBe("day");
    expect(
      reopened.resolve("reader", "profile-b").sections.authReferences.values["credentialReference"],
    ).toBe("credential-b");
    expect(
      reopened.resolve("reader", "profile-b").sections.pluginConfiguration.values["writer"],
    ).toBe("winner");
    expect(reopened.loadProfile("profile-deleted")?.status).toBe("deleted");
    expect(reopened.createProfile("profile-deleted", "Reused").status).toBe("invalid");
    const restoredViews = openSessionViewStore({
      stateDirectory,
      workspaceDirectory,
    }).loadSessionView(scope.identity);
    expect(restoredViews).toHaveLength(1);
    expect(restoredViews[0]).toMatchObject({
      identity: scope.identity,
      clientId: scope.clientId,
      submissionId: scope.submissionId,
      profileId: "profile-b",
      sequence: "1",
      status: "reconciliation-required",
      effectStatus: "outcome-unknown",
      effects: [{ effectId: "effect-1", recovery: "outcome-unknown", resultSequence: null }],
    });
    expect(await journal.readSubmission(scope)).toMatchObject({
      admissionSequence: "1",
      recovery: "outcome-unknown",
    });
    expect(await journal.lastSequence()).toBe(journalSequence);

    const recovered = await new RuntimeSubmissionAdmission({ profiles: reopened, journal }).admit({
      scope,
      profileId: "profile-b",
      message: { text: "captured profile settings" },
    });
    expect(recovered.status).toBe("reconciliation-required");
    expect(await journal.lastSequence()).toBe(journalSequence);

    const profileFile = `${createHash("sha256").update("profile-a").digest("hex")}.json`;
    if (!readdirSync(join(stateDirectory, "profiles")).includes(profileFile))
      throw new Error("private profile file was not written");
    const corruptPath = join(stateDirectory, "profiles", profileFile);
    const malformed = "{malformed private profile";
    writeFileSync(corruptPath, malformed, { mode: 0o600 });
    expect(() =>
      openPrivateProfileCatalog({
        ...input(),
        stateDirectory,
        workspaceDirectory,
      }),
    ).toThrow(/JSON|private profile/u);
    expect(readFileSync(corruptPath, "utf8")).toBe(malformed);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("reopened profile writers never reuse revisions accepted by a stale draft", () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-revisions-"));
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  try {
    const revisionStateDirectory = join(temporary, "revision-state");
    const revisionStore = openPrivateProfileStore({
      stateDirectory: revisionStateDirectory,
      workspaceDirectory,
    });
    for (const revision of [1, 2, 3, 4]) {
      const legacyProfile: ProfileDefinition = {
        id: `legacy-${revision}`,
        displayName: `Legacy ${revision}`,
        revision: `saved:${revision}`,
        sections: {},
      };
      if (revisionStore.create(legacyProfile, []).length > 0)
        throw new Error("legacy profile seed conflicted");
    }
    const staleLegacy = openPrivateProfileCatalog({
      ...input(),
      stateDirectory: revisionStateDirectory,
      workspaceDirectory,
    });
    editAppearance(staleLegacy, "stale-legacy", "legacy-4", "stale");
    // test-lint-allow vacuous-universal: iterates a fixed two-theme literal.
    for (const [index, theme] of ["reopen-one", "reopen-two"].entries()) {
      const writer = openPrivateProfileCatalog({
        ...input(),
        stateDirectory: revisionStateDirectory,
        workspaceDirectory,
      });
      const clientId = `writer-${index}`;
      editAppearance(writer, clientId, "legacy-4", theme);
      expect(writer.saveDraft(clientId, "legacy-4").status).toBe("saved");
    }
    expect(staleLegacy.saveDraft("stale-legacy", "legacy-4")).toEqual({
      status: "conflict",
      changedProfileIds: ["legacy-4"],
    });
    expect(staleLegacy.hasUnsavedChanges("stale-legacy", "legacy-4")).toBe(true);
    const currentLegacy = openPrivateProfileCatalog({
      ...input(),
      stateDirectory: revisionStateDirectory,
      workspaceDirectory,
    });
    editAppearance(currentLegacy, "current-control", "legacy-4", "current-control");
    expect(currentLegacy.saveDraft("current-control", "legacy-4").status).toBe("saved");
    expect(currentLegacy.resolve("reader", "legacy-4").sections.appearance.values["theme"]).toBe(
      "current-control",
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

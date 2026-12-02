import { randomUUID } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { openPrivateProfileCatalog } from "../../../../packages/runtime/src/profiles/private-store.ts";
import type { SectionSchemas } from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  canonicalSkillProjectIdentity,
  resolveEffectiveSkillSettings,
  SkillSettingsStore,
} from "../../../../packages/runtime/src/skills/settings.ts";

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

function profileCatalog(stateDirectory: string, workspaceDirectory: string) {
  return openPrivateProfileCatalog({
    profiles: new Map(),
    schemas,
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: { credentialReference: "credential", modelReference: "model" },
        appearance: { theme: "light" },
        permissionRequests: { deniedDirectories: [], rules: [] },
        pluginConfiguration: {},
      },
    },
    bindings: {
      credential: new Set(["credential"]),
      model: new Set(["model"]),
    },
    stateDirectory,
    workspaceDirectory,
  });
}

it("Skill settings persist explicit project overrides and inherited selections", () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-skill-settings-"));
  const workspaceA = join(temporary, "workspace-a");
  const workspaceB = join(temporary, "workspace-b");
  const stateA = join(temporary, "state-a");
  const stateB = join(temporary, "state-b");
  const sharedRoot = join(temporary, "shared-settings");
  for (const directory of [workspaceA, workspaceB, stateA, stateB, sharedRoot])
    mkdirSync(directory, { mode: 0o700 });

  try {
    const projectA = canonicalSkillProjectIdentity(workspaceA);
    const projectB = canonicalSkillProjectIdentity(workspaceB);
    const storeA = new SkillSettingsStore({
      rootDirectory: sharedRoot,
      workspaceDirectory: workspaceA,
    });
    const storeB = new SkillSettingsStore({
      rootDirectory: sharedRoot,
      workspaceDirectory: workspaceB,
    });
    expect(
      storeA.update("global", projectA, 0, {
        selectedSkillIds: ["reader"],
        enabled: { reader: true },
      }),
    ).toMatchObject({ status: "updated", snapshot: { revision: 1 } });

    const profileId = randomUUID();
    const profilesA = profileCatalog(stateA, workspaceA);
    expect(
      profilesA.createProfile(profileId, "Reader", {
        skills: { local: { selectedSkillIds: ["reader"] } },
      }).status,
    ).toBe("created");
    expect(profilesA.createProfile("reader-child", "Reader child").status).toBe("created");
    profilesA.openDraft("reader-editor", "reader-child");
    expect(profilesA.setSkillsFollowSource("reader-editor", "reader-child", profileId)).toEqual({
      status: "updated",
    });
    expect(profilesA.saveDraft("reader-editor", "reader-child").status).toBe("saved");

    expect(profilesA.createProfile("empty-child", "Empty child").status).toBe("created");
    profilesA.openDraft("empty-editor", "empty-child");
    expect(profilesA.setSkillsFollowSource("empty-editor", "empty-child", profileId)).toEqual({
      status: "updated",
    });
    const followedEmptyDraft = profilesA.getDraft("empty-editor", "empty-child");
    if (!followedEmptyDraft) throw new Error("empty child draft was not available");
    profilesA.updateDraft("empty-editor", "empty-child", {
      ...followedEmptyDraft.sections,
      skills: { ...followedEmptyDraft.sections.skills, local: { selectedSkillIds: [] } },
    });
    expect(profilesA.saveDraft("empty-editor", "empty-child").status).toBe("saved");
    profilesA.openDraft("empty-editor", "empty-child");
    expect(profilesA.freezeFollowedSkills("empty-editor", "empty-child").status).toBe("frozen");
    expect(profilesA.saveDraft("empty-editor", "empty-child").status).toBe("saved");
    profilesA.openDraft("empty-editor", "empty-child");
    expect(profilesA.detachSkillsSource("empty-editor", "empty-child").status).toBe("detached");
    expect(profilesA.saveDraft("empty-editor", "empty-child").status).toBe("saved");
    expect(profilesA.createProfile("plain-profile", "Plain").status).toBe("created");
    const reopenedProfilesA = profileCatalog(stateA, workspaceA);

    const projectOverride = storeA.update("project", projectA, 1, {
      selectedSkillIds: [],
      enabled: { reader: false },
    });
    expect(projectOverride).toMatchObject({ status: "updated", snapshot: { revision: 2 } });
    const childAdmission = reopenedProfilesA.admit("owner", "reader-child");
    if (childAdmission.status !== "admitted")
      throw new Error("saved child profile was not resolved");
    const sourceRevision = childAdmission.snapshot.revisions.find(
      (revision) => revision.profileId === profileId && revision.status === "available",
    );
    if (!sourceRevision || sourceRevision.status !== "available")
      throw new Error("followed profile revision was not captured");
    const childSelection = resolveEffectiveSkillSettings({
      snapshot: storeA.read(),
      workspaceIdentity: projectA,
      profileId: "reader-child",
      profileRevision: sourceRevision.revision,
      profileSkills: childAdmission.snapshot.profile.sections.skills,
    });
    expect(childSelection).toMatchObject({
      selectedSkillIds: ["reader"],
      disabledSkillIds: ["reader"],
      selectionSource: { kind: "profile", profileId },
      enablement: { reader: { enabled: false, source: "project" } },
    });
    const emptyAdmission = reopenedProfilesA.admit("owner", "empty-child");
    if (emptyAdmission.status !== "admitted")
      throw new Error("empty child profile was not resolved");
    const emptyRevision = emptyAdmission.snapshot.revisions.find(
      (revision) => revision.profileId === "empty-child" && revision.status === "available",
    );
    if (!emptyRevision || emptyRevision.status !== "available")
      throw new Error("empty child profile revision was not captured");
    expect(
      resolveEffectiveSkillSettings({
        snapshot: storeA.read(),
        workspaceIdentity: projectA,
        profileId: "empty-child",
        profileRevision: emptyRevision.revision,
        profileSkills: emptyAdmission.snapshot.profile.sections.skills,
      }),
    ).toMatchObject({
      selectedSkillIds: [],
      selectionSource: { kind: "profile", profileId: "empty-child" },
    });

    const plainAdmission = reopenedProfilesA.admit("owner", "plain-profile");
    if (plainAdmission.status !== "admitted") throw new Error("plain profile was not resolved");
    const plainRevision = plainAdmission.snapshot.revisions.find(
      (revision) => revision.profileId === "plain-profile" && revision.status === "available",
    );
    if (!plainRevision || plainRevision.status !== "available")
      throw new Error("plain profile revision was not captured");
    const plainSelection = () =>
      resolveEffectiveSkillSettings({
        snapshot: storeA.read(),
        workspaceIdentity: projectA,
        profileId: "plain-profile",
        profileRevision: plainRevision.revision,
        profileSkills: plainAdmission.snapshot.profile.sections.skills,
        availabilitySkillIds: ["reader"],
      });
    expect(plainSelection()).toMatchObject({
      selectedSkillIds: [],
      selectionSource: { kind: "project" },
      enablement: { reader: { enabled: false, source: "project" } },
    });

    expect(storeA.clear("project", projectA, 2, { selectedSkillIds: true })).toMatchObject({
      status: "updated",
      snapshot: { revision: 3 },
    });
    expect(plainSelection()).toMatchObject({
      selectedSkillIds: ["reader"],
      selectionSource: { kind: "global" },
      disabledSkillIds: ["reader"],
    });
    expect(storeA.clear("project", projectA, 3, { enabledSkillIds: ["reader"] })).toMatchObject({
      status: "updated",
      snapshot: { revision: 4 },
    });
    expect(plainSelection()).toMatchObject({
      enabledSkillIds: ["reader"],
      enablement: { reader: { enabled: true, source: "global" } },
    });

    const isolatedProfilesB = profileCatalog(stateB, workspaceB);
    expect(
      isolatedProfilesB.createProfile(profileId, "Reader", {
        skills: { local: { selectedSkillIds: ["helper"] } },
      }).status,
    ).toBe("created");
    const sameIdB = isolatedProfilesB.admit("owner", profileId);
    if (sameIdB.status !== "admitted") throw new Error("other runtime profile was not resolved");
    expect(sameIdB.snapshot.profile.sections.skills.values["selectedSkillIds"]).toEqual(["helper"]);
    expect(storeB.read().revision).toBe(4);
    expect(storeB.update("global", projectB, 3, { selectedSkillIds: ["helper"] })).toEqual({
      status: "conflict",
      revision: 4,
    });
    expect(storeA.read().global.selectedSkillIds).toEqual(["reader"]);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("Skill settings refuse corrupt and unsafe files without resetting them", () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-skill-settings-private-"));
  const workspace = join(temporary, "workspace");
  const sharedRoot = join(temporary, "shared-settings");
  mkdirSync(workspace, { mode: 0o700 });
  mkdirSync(sharedRoot, { mode: 0o700 });
  const store = new SkillSettingsStore({
    rootDirectory: sharedRoot,
    workspaceDirectory: workspace,
  });
  const settingsPath = join(sharedRoot, "skills", "settings.json");
  try {
    expect(
      store.update("global", canonicalSkillProjectIdentity(workspace), 0, {
        selectedSkillIds: ["reader"],
      }).status,
    ).toBe("updated");
    const validBytes = readFileSync(settingsPath);

    writeFileSync(settingsPath, "{ malformed");
    const malformedBytes = readFileSync(settingsPath);
    expect(() => store.read()).toThrow(SyntaxError);
    expect(readFileSync(settingsPath)).toEqual(malformedBytes);

    writeFileSync(settingsPath, validBytes);
    chmodSync(settingsPath, 0o644);
    expect(() => store.read()).toThrow(/mode 0600/u);
    chmodSync(settingsPath, 0o600);

    const unsafeRoot = join(temporary, "unsafe-root");
    mkdirSync(unsafeRoot, { mode: 0o700 });
    chmodSync(unsafeRoot, 0o755);
    expect(
      () => new SkillSettingsStore({ rootDirectory: unsafeRoot, workspaceDirectory: workspace }),
    ).toThrow(/mode 0700/u);

    const target = join(temporary, "foreign-settings.json");
    writeFileSync(target, validBytes, { mode: 0o600 });
    unlinkSync(settingsPath);
    symlinkSync(target, settingsPath);
    expect(() => store.read()).toThrow(/ELOOP/u);
    expect(readFileSync(target)).toEqual(validBytes);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

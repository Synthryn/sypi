import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  exportCoreProfile,
  importedCoreProfileSections,
  parsePortableCoreProfile,
  previewCoreProfileImport,
} from "../../../../packages/runtime/src/profiles/import-export.ts";
import { OPTIONAL_APPEARANCE_SCHEMA_FIELDS } from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import { openPrivateProfileCatalog } from "../../../../packages/runtime/src/profiles/private-store.ts";
import { REMOVE, type SectionSchemas } from "../../../../packages/runtime/src/profiles/resolve.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import {
  resolveEffectiveSkillSettings,
  type SkillSettingsSnapshot,
} from "../../../../packages/runtime/src/skills/settings.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";

it("sidebar valid private layout saves and portable v1 omits it explicitly", () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: {
        kind: "object",
        fields: { theme: { kind: "string", required: true }, ...OPTIONAL_APPEARANCE_SCHEMA_FIELDS },
      },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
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
  expect(catalog.createProfile("private-layout", "Private", {}).status).toBe("created");
  catalog.openDraft("editor", "private-layout");
  const sidebar = {
    version: 1,
    rails: { left: { width: 16, collapsed: false }, right: { width: 40, collapsed: true } },
    modules: [
      { key: "core.runtime-context", visible: true, side: "right", position: 0, expanded: false },
    ],
  } as const;
  catalog.updateDraft("editor", "private-layout", { appearance: { local: { sidebar } } });
  expect(catalog.saveDraft("editor", "private-layout").status).toBe("saved");
  expect(catalog.resolve("reader", "private-layout").sections.appearance.values["sidebar"]).toEqual(
    sidebar,
  );
  const exported = exportCoreProfile(catalog.resolve("reader", "private-layout"));
  expect(exported.omittedPrivateFields).toEqual(["appearance.sidebar"]);
  expect(exported.document.appearance).toEqual({ theme: "light" });
  expect(() =>
    parsePortableCoreProfile({
      ...exported.document,
      appearance: { ...exported.document.appearance, sidebar },
    }),
  ).toThrow("invalid portable core profile");
  expect(
    catalog.createProfile("imported", "Imported", importedCoreProfileSections(exported.document))
      .status,
  ).toBe("created");
  expect(catalog.resolve("reader", "imported").sections.appearance.values).toEqual({
    theme: "light",
  });
  expect(previewCoreProfileImport(exported.document).omittedPrivateFields).toEqual([]);
  for (const width of [-10, 15, 41, 1000.5, 20.5]) {
    const invalidSidebar = {
      ...sidebar,
      rails: { ...sidebar.rails, left: { width, collapsed: false } },
    };
    expect(() =>
      parsePortableCoreProfile({
        ...exported.document,
        appearance: { ...exported.document.appearance, sidebar: invalidSidebar },
      }),
    ).toThrow("invalid portable core profile");
    expect(
      catalog.createProfile(`invalid-${width}`, "Invalid import", {
        ...importedCoreProfileSections(exported.document),
        appearance: { local: { theme: "light", sidebar: invalidSidebar } },
      }),
    ).toEqual({ status: "invalid", error: "invalid-sidebar" });
  }
});

it("portable core profiles remain independent and exclude local authority", () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-transfer-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const destinationStateDirectory = join(temporary, "destination-state");
  const destinationWorkspaceDirectory = join(temporary, "destination-workspace");
  mkdirSync(destinationStateDirectory, { mode: 0o700 });
  mkdirSync(destinationWorkspaceDirectory, { mode: 0o700 });
  const schemas: SectionSchemas = {
    authReferences: {
      kind: "object",
      fields: {
        credentialReference: { kind: "string", binding: "credential" },
        modelReference: { kind: "string", binding: "model" },
      },
    },
    appearance: {
      kind: "object",
      fields: { theme: { kind: "string", required: true }, ...OPTIONAL_APPEARANCE_SCHEMA_FIELDS },
    },
    permissionRequests: { kind: "object", fields: {} },
    pluginConfiguration: { kind: "namespaces" },
  };
  const input = {
    profiles: new Map(),
    schemas,
    stateDirectory,
    workspaceDirectory,
    builtin: {
      revision: "builtin",
      sections: {
        authReferences: { credentialReference: "local-account", modelReference: "local-model" },
        appearance: { theme: "light", spacing: "comfortable" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(["local-account"]), model: new Set(["local-model"]) },
  };
  try {
    const catalog = openPrivateProfileCatalog(input);
    expect(
      catalog.createProfile("parent", "Shared", {
        appearance: { local: { theme: "dark", spacing: REMOVE, colors: { ink: "#123456" } } },
        instructions: { local: { text: "Explain changes clearly." } },
        skills: { local: { selectedSkillIds: ["safe-skill"] } },
        pluginConfiguration: {
          local: { unknown: { secret: "synthetic-transfer-canary", path: "/private/local" } },
        },
      }).status,
    ).toBe("created");
    expect(
      catalog.createProfile("child", "Shared", {
        appearance: { source: { kind: "follow", profileId: "parent", section: "appearance" } },
        instructions: { source: { kind: "follow", profileId: "parent", section: "instructions" } },
        skills: { source: { kind: "follow", profileId: "parent", section: "skills" } },
      }).status,
    ).toBe("created");
    catalog.openDraft("editor", "child");
    const admission = catalog.admit("editor", "child");
    if (admission.status !== "admitted") throw new Error("expected admission");
    const exported = exportCoreProfile(admission.snapshot.profile, ["synthetic-transfer-canary"]);
    expect(exported.document.appearance).toEqual({ theme: "dark", colors: { ink: "#123456" } });
    expect(exported.document.skills).toEqual({ selectedSkillIds: ["safe-skill"] });
    const serialized = JSON.stringify(exported);
    for (const forbidden of [
      "local-account",
      "local-model",
      "synthetic-transfer-canary",
      "/private/local",
      "parent",
      "provenance",
    ])
      expect(serialized).not.toContain(forbidden);
    expect(exported.warnings).toContain("plugin-mcp-dependencies-unsupported");
    const destinationInput = {
      ...input,
      stateDirectory: destinationStateDirectory,
      workspaceDirectory: destinationWorkspaceDirectory,
    };
    const destination = openPrivateProfileCatalog(destinationInput);
    expect(destination.listProfiles()).toEqual([]);
    const skillSettings: SkillSettingsSnapshot = {
      schemaVersion: 1,
      revision: 1,
      global: { selectedSkillIds: ["global-skill"], enabled: {} },
      projects: { [destinationWorkspaceDirectory]: { selectedSkillIds: ["project-skill"] } },
    };
    const ids = [randomUUID(), randomUUID()];
    for (const id of ids)
      expect(
        destination.createProfile(id, "Shared", importedCoreProfileSections(exported.document))
          .status,
      ).toBe("created");
    catalog.deleteProfile("parent");
    expect(
      catalog.createProfile("replacement", "Shared", { appearance: { local: { theme: "light" } } })
        .status,
    ).toBe("created");
    const reopened = openPrivateProfileCatalog(destinationInput);
    expect(reopened.loadProfile("parent")).toBeUndefined();
    expect(reopened.loadProfile("child")).toBeUndefined();
    for (const id of ids) {
      const imported = reopened.resolve("reader", id);
      const entry = reopened.loadProfile(id);
      if (entry?.status !== "available") throw new Error("expected imported profile");
      for (const [section, field] of [
        ["appearance", "/theme"],
        ["instructions", "/text"],
      ] as const)
        expect(imported.sections[section].provenance[field]).toEqual({
          kind: "saved",
          profileId: id,
          revision: entry.definition.revision,
          state: "value",
        });
      expect(JSON.stringify(imported.sections)).not.toContain('"profileId":"parent"');
      expect(JSON.stringify(imported.sections)).not.toContain('"profileId":"child"');
      expect(imported.sections.appearance.values).not.toHaveProperty("spacing");
      expect(imported.sections.appearance.values).toEqual(exported.document.appearance);
      expect(imported.sections.authReferences.values).toEqual({});
      expect(imported.sections.skills.values).toEqual({ selectedSkillIds: [] });
      const effectiveSkills = resolveEffectiveSkillSettings({
        snapshot: skillSettings,
        workspaceIdentity: destinationWorkspaceDirectory,
        profileId: id,
        profileRevision: entry.definition.revision,
        profileSkills: imported.sections.skills,
      });
      expect(effectiveSkills.selectedSkillIds).toEqual([]);
      expect(effectiveSkills.enabledSkillIds).toEqual([]);
      expect(effectiveSkills.selectionSource).toEqual({
        kind: "profile",
        profileId: id,
        revision: entry.definition.revision,
      });
      expect(imported.sections.pluginConfiguration.values).toEqual({});
      expect(imported.sections.instructions.values["text"]).toBe("Explain changes clearly.");
    }
    expect(admission.snapshot.profile.sections.appearance.values["theme"]).toBe("dark");
    expect(catalog.admit("editor", "child").status).toBe("conflict");
    expect(catalog.resolve("reader", "child").warnings).toContainEqual({
      profileId: "parent",
      section: "appearance",
      reason: "deleted-source",
    });
    const fallbackAdmission = catalog.admit("fallback", "child");
    if (fallbackAdmission.status !== "admitted")
      throw new Error("expected permitted fallback admission");
    const fallbackExport = exportCoreProfile(fallbackAdmission.snapshot.profile);
    expect(fallbackExport.document.appearance.theme).toBe("light");
    expect(fallbackExport.warnings).toContain("missing-follow-source");
    expect(JSON.stringify(fallbackExport)).not.toContain('"parent"');
    expect(JSON.stringify(fallbackExport)).not.toContain('"child"');
    const noSelection = exportCoreProfile(catalog.resolve("reader", "replacement"));
    expect(noSelection.document.skills).toEqual({});
    const inheritedSkillsInput = {
      snapshot: skillSettings,
      workspaceIdentity: destinationWorkspaceDirectory,
      profileId: "replacement",
      profileRevision: "control-revision",
      profileSkills: catalog.resolve("reader", "replacement").sections.skills,
    };
    const projectSkills = resolveEffectiveSkillSettings(inheritedSkillsInput);
    expect(projectSkills.selectedSkillIds).toEqual(["project-skill"]);
    expect(projectSkills.enabledSkillIds).toEqual(["project-skill"]);
    expect(projectSkills.selectionSource).toEqual({ kind: "project" });
    const globalSkills = resolveEffectiveSkillSettings({
      ...inheritedSkillsInput,
      snapshot: { ...skillSettings, projects: {} },
    });
    expect(globalSkills.selectedSkillIds).toEqual(["global-skill"]);
    expect(globalSkills.enabledSkillIds).toEqual(["global-skill"]);
    expect(globalSkills.selectionSource).toEqual({ kind: "global" });
    const empty = parsePortableCoreProfile({
      ...noSelection.document,
      skills: { selectedSkillIds: [] },
    });
    expect(empty.skills).toEqual({ selectedSkillIds: [] });
    expect(previewCoreProfileImport(empty).warnings).toContain("skills-unbound");
    for (const bad of [
      { ...empty, version: 2 },
      { ...empty, grants: [] },
      { ...empty, appearance: { theme: "dark", spacing: null } },
      { ...empty, instructions: { text: "Read /private/local/config" } },
      { ...empty, instructions: { text: "synthetic-transfer-canary" } },
      { ...empty, skills: { selectedSkillIds: ["/private/local"] } },
    ])
      expect(() => parsePortableCoreProfile(bad, ["synthetic-transfer-canary"])).toThrow(
        "invalid portable core profile",
      );
    for (const unsafe of [
      "synthetic-transfer-canary",
      "Read ~/private",
      "Read C:\\private",
      "Read file:///private",
    ]) {
      catalog.openDraft("unsafe", "replacement");
      catalog.updateDraft("unsafe", "replacement", { instructions: { local: { text: unsafe } } });
      const omitted = exportCoreProfile(catalog.resolve("unsafe", "replacement"), [
        "synthetic-transfer-canary",
      ]);
      expect(omitted.document.instructions.text).toBe("");
      expect(omitted.warnings).toContain("unsafe-instructions-omitted");
      expect(JSON.stringify(omitted)).not.toContain(unsafe);
    }
    expect(() =>
      parsePortableCoreProfile(
        { ...empty, skills: { selectedSkillIds: ["synthetic-transfer-canary"] } },
        ["synthetic-transfer-canary"],
      ),
    ).toThrow("invalid portable core profile");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("profile copy and export cannot transfer persistent consent", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-consent-copy-"));
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  try {
    const catalog = new ProfileDraftCatalog({
      profiles: new Map(),
      schemas: {
        authReferences: { kind: "object", fields: {} },
        appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
        permissionRequests: { kind: "object", fields: {} },
        pluginConfiguration: { kind: "namespaces" },
      },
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
    expect(catalog.createProfile("original", "Original", {}).status).toBe("created");
    const service = createGrantService({
      store: journal.grants,
      workspaceId: "workspace",
      notify() {},
    });
    const target = {
      approvalId: "consent-original",
      target: { operation: "read" },
      execution: { profileId: "original", runId: "run", generation: "g", configRevision: "c" },
      selectors: [
        {
          family: "file" as const,
          operations: ["read" as const],
          resource: { kind: "exact" as const, path: "src/note" },
        },
      ],
    };
    const offers = await service.offers(target);
    await service.decide(
      target.approvalId,
      target.target,
      {
        decision: "always-workspace",
        offerId: offers.defaultOfferId,
        expectedEpoch: offers.epoch,
        revision: offers.revision,
        highRiskConfirmed: false,
      },
      () => true,
    );
    expect((await service.read("original")).grants).toHaveLength(1);
    catalog.openDraft("editor", "original");
    expect(catalog.saveDraftAsCopy("editor", "original", "copied", "Copy").status).toBe("copied");
    const exported = exportCoreProfile(catalog.resolve("editor", "original"));
    expect(JSON.stringify(exported.document)).not.toContain("consent-original");
    const originalGrants = (await service.read("original")).grants;
    expect(() =>
      parsePortableCoreProfile({ ...exported.document, grants: originalGrants }),
    ).toThrow("invalid portable core profile");
    expect(
      catalog.createProfile("imported", "Imported", importedCoreProfileSections(exported.document))
        .status,
    ).toBe("created");
    expect((await service.read("copied")).grants).toEqual([]);
    expect((await service.read("imported")).grants).toEqual([]);
    expect((await service.read("original")).grants).toHaveLength(1);
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function profiles(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: "profile-a",
    displayName: "Profile A",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "day" } } },
  };
  return new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([["profile-a", { status: "available", definition }]]),
    schemas,
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: {},
        appearance: { theme: "default" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
}

it("selected Skill resources stay within captured source and read authority", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-skill-resource-"));
  const folder = join(root, "skills", "reader");
  mkdirSync(folder, { recursive: true });
  const document = "---\nname: reader\ndescription: Read notes\n---\nCaptured instructions";
  writeFileSync(join(folder, "SKILL.md"), document);
  writeFileSync(join(folder, "notes.txt"), "SCRIPTMUSTNOTEXEC [link](missing.txt)");
  mkdirSync(join(root, "outside"));
  writeFileSync(join(root, "outside", "ordinary.txt"), "ordinary control");
  symlinkSync(join(root, "outside", "ordinary.txt"), join(folder, "alias.txt"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  let revoked = false;
  let replaceAtIntent = false;
  const marker = join(root, "script-executed");
  const script = `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "executed");`;
  writeFileSync(join(folder, "support.mjs"), script);
  const boundaryJournal = {
    ...journal,
    recordIntent: async (...args: Parameters<typeof journal.recordIntent>) => {
      const result = await journal.recordIntent(...args);
      if (replaceAtIntent && args[1] === "boundary-replacement") {
        renameSync(folder, folder + "-old");
        mkdirSync(folder);
        writeFileSync(join(folder, "notes.txt"), "replacement must not be read");
      }
      return result;
    },
  };
  try {
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: root,
      profiles: profiles(),
      journal: boundaryJournal,
      selectedSkillIds: ["reader"],
      policy: {
        grants: [
          { id: "broad", directory: "skills/reader", operations: ["read"] },
          { id: "selected", directory: "skills", operations: ["read"] },
          { id: "ordinary", directory: "outside", operations: ["read"] },
        ],
      },
      owner: {
        requestEdit: async () => undefined,
        isRevoked: (id) => id === "selected" && revoked,
        isRevokedNow: (...ids) => revoked && ids.includes("selected"),
      },
    });
    const admitted = await runtime.submit({
      scope: {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        clientId: "client",
        submissionId: "submission",
      },
      profileId: "profile-a",
      message: { text: "Read selected notes" },
    });
    if (admitted.status !== "admitted" || !admitted.skillResources)
      throw new Error("Skill resources not admitted");
    const resources = admitted.skillResources;
    const read = (callId: string, path: string, skillId = "reader") =>
      resources.read({ callId, path, skillId });
    await expect(read("permitted", "notes.txt")).resolves.toMatchObject({
      status: "completed",
      text: "SCRIPTMUSTNOTEXEC [link](missing.txt)",
      skillResource: {
        skillId: "reader",
        sourceFile: join(folder, "SKILL.md"),
        resourcePath: "notes.txt",
      },
    });
    await expect(read("permitted", "notes.txt")).resolves.toMatchObject({ status: "reconcile" });
    await expect(read("script-data", "support.mjs")).resolves.toMatchObject({
      status: "completed",
      text: script,
    });
    expect(existsSync(marker)).toBe(false);
    await expect(read("unselected", "notes.txt", "other")).resolves.toMatchObject({
      status: "denied",
    });
    const ordinaryWithExtraSource: unknown = await Reflect.apply(
      admitted.tools.read.bind(admitted.tools),
      undefined,
      [
        { callId: "extra-source-control", path: "skills/reader/notes.txt" },
        {
          skillId: "unselected",
          skillDirectory: folder,
          sourceFile: join(folder, "SKILL.md"),
          grantId: "broad",
          directoryIdentity: admitted.skillInstructions.skills[0]?.source.directoryIdentity,
        },
      ],
    );
    expect(ordinaryWithExtraSource).toMatchObject({
      status: "completed",
      text: "SCRIPTMUSTNOTEXEC [link](missing.txt)",
    });
    expect(ordinaryWithExtraSource).not.toHaveProperty("skillResource");
    await expect(read("missing", "missing.txt")).resolves.toMatchObject({ status: "denied" });
    await expect(read("escape", "../../outside/ordinary.txt")).rejects.toThrow(
      "Skill resource path must not contain empty, dot, or parent segments",
    );
    await expect(read("alias", "alias.txt")).resolves.toMatchObject({ status: "denied" });
    await expect(
      admitted.tools.read({ callId: "ordinary", path: "outside/ordinary.txt" }),
    ).resolves.toMatchObject({ status: "completed", text: "ordinary control" });
    writeFileSync(join(folder, "new.md"), "changed instructions");
    renameSync(join(folder, "new.md"), join(folder, "SKILL.md"));
    await expect(read("after-edit", "notes.txt")).resolves.toMatchObject({ status: "completed" });
    expect(admitted.skillInstructions.skills[0]?.instructions).toContain("Captured instructions");
    revoked = true;
    await expect(read("revoked", "notes.txt")).resolves.toMatchObject({
      status: "denied",
      reason: "revoked",
    });
    await expect(
      admitted.tools.read({ callId: "broad-control", path: "skills/reader/notes.txt" }),
    ).resolves.toMatchObject({
      status: "completed",
      text: "SCRIPTMUSTNOTEXEC [link](missing.txt)",
    });
    revoked = false;
    replaceAtIntent = true;
    await expect(read("boundary-replacement", "notes.txt")).resolves.toEqual({
      status: "denied",
      reason: "policy",
    });
    const persisted = await journal.readSubmission(admitted.admission.scope);
    expect(
      persisted?.effects.find((effect) => effect.effectId === "boundary-replacement"),
    ).toMatchObject({ outcome: "cancelled" });
    await expect(read("replaced", "notes.txt")).resolves.toMatchObject({ status: "denied" });
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

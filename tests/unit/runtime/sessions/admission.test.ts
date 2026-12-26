import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { openPrivateProfileCatalog } from "../../../../packages/runtime/src/profiles/private-store.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  canonicalSkillProjectIdentity,
  SkillSettingsStore,
} from "../../../../packages/runtime/src/skills/settings.ts";
import { RuntimeSubmissionAdmission } from "../../../../packages/runtime/src/sessions/admission.ts";

const admissionSchemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function catalog(profileId = "profile-a"): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: profileId,
    displayName: "Profile A",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "day" } } },
  };
  const profiles = new Map<string, ProfileEntry>([
    [profileId, { status: "available", definition }],
  ]);
  return new ProfileDraftCatalog({
    profiles,
    schemas: admissionSchemas,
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

const admissionScope: JournalScope = {
  identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
  clientId: "client-1",
  submissionId: "request-1",
};

it("admission captures profiles and deduplicates client requests", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admission-candidate-"));
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  try {
    const databasePath = join(root, "journal.sqlite");
    journal = await openJournal(databasePath);
    const profiles = catalog();
    const admissions = new RuntimeSubmissionAdmission({ profiles, journal });
    const message = { text: "captured" };
    const input = { scope: admissionScope, profileId: "profile-a", message };
    const firstPending = admissions.admit(input);
    message.text = "mutated after submit";
    profiles.openDraft(admissionScope.clientId, "profile-a");
    profiles.updateDraft(admissionScope.clientId, "profile-a", {
      appearance: { local: { theme: "night" } },
    });
    const concurrentPending = admissions.admit({
      scope: admissionScope,
      profileId: "profile-a",
      message: { text: "captured" },
    });
    const [first, concurrent] = await Promise.all([firstPending, concurrentPending]);
    expect(first.status).toBe("admitted");
    if (first.status !== "admitted") throw new Error("new request was not admitted");
    expect(concurrent).toBe(first);
    expect(first.admission.message).toEqual({ text: "captured" });
    expect(first.admission.profile.profile.sections.appearance.values["theme"]).toBe("day");
    expect(
      await admissions.admit({
        scope: admissionScope,
        profileId: "profile-a",
        message: { text: "captured" },
      }),
    ).toBe(first);

    const changed = await admissions.admit({
      scope: admissionScope,
      profileId: "profile-a",
      message: { text: "changed" },
    });
    expect(changed).toEqual({ status: "conflict", reason: "payload-mismatch" });

    const otherScopes: JournalScope[] = [
      {
        ...admissionScope,
        identity: { ...admissionScope.identity, runtimeId: "runtime-2" },
      },
      {
        ...admissionScope,
        identity: { ...admissionScope.identity, historyId: "history-2" },
      },
      {
        ...admissionScope,
        identity: { ...admissionScope.identity, sessionId: "session-2" },
      },
      { ...admissionScope, clientId: "client-2" },
      { ...admissionScope, submissionId: "request-2" },
    ];
    for (const otherScope of otherScopes) {
      expect(
        (
          await admissions.admit({
            scope: otherScope,
            profileId: "profile-a",
            message: { text: "captured" },
          })
        ).status,
      ).toBe("admitted");
    }
    expect(await journal.lastSequence()).toBe("6");

    await journal.close();
    journal = await openJournal(databasePath);
    const reopened = new RuntimeSubmissionAdmission({ profiles, journal });
    const recovered = await reopened.admit({
      scope: admissionScope,
      profileId: "profile-a",
      message: { text: "captured" },
    });
    expect(recovered).toMatchObject({
      status: "reconciliation-required",
      reason: "snapshot-unavailable",
      sequence: "1",
      receipt: { recovery: "pending" },
    });
    expect("admission" in recovered).toBe(false);
    expect(
      await reopened.admit({
        scope: admissionScope,
        profileId: "profile-a",
        message: { text: "captured" },
      }),
    ).toBe(recovered);

    const changedAfterRestart = await new RuntimeSubmissionAdmission({ profiles, journal }).admit({
      scope: admissionScope,
      profileId: "profile-a",
      message: { text: "changed" },
    });
    expect(changedAfterRestart).toEqual({ status: "conflict", reason: "payload-mismatch" });
    expect(await journal.lastSequence()).toBe("6");

    const closedJournal = journal;
    await closedJournal.close();
    journal = undefined;
    let effectsStarted = 0;
    const failed = new RuntimeSubmissionAdmission({ profiles: catalog(), journal: closedJournal });
    await expect(
      failed
        .admit({
          scope: { ...admissionScope, submissionId: "request-failed" },
          profileId: "profile-a",
          message: { text: "must not start" },
        })
        .then((result) => {
          if (result.status === "admitted") effectsStarted++;
          return result;
        }),
    ).rejects.toThrow("journal worker is not open");
    expect(effectsStarted).toBe(0);
  } finally {
    await journal?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("lets go of an ended turn's message and still answers the same submission", async () => {
  setFlagsFromString("--expose-gc");
  const collect: unknown = runInNewContext("gc");
  if (typeof collect !== "function") throw new Error("gc is not available");
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admission-release-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  try {
    const admissions = new RuntimeSubmissionAdmission({ profiles: catalog(), journal });
    const submit = (submissionId: string, text = "held") =>
      admissions.admit({
        scope: { ...admissionScope, submissionId },
        profileId: "profile-a",
        message: { text },
      });
    const held = async (submissionId: string) => {
      const result = await submit(submissionId);
      if (result.status !== "admitted") throw new Error("the request was not admitted");
      return new WeakRef(result.admission);
    };
    const ended = await held("ended");
    const running = await held("running");
    admissions.forget({ ...admissionScope, submissionId: "ended" });
    await vi.waitFor(() => {
      collect();
      expect(ended.deref()).toBeUndefined();
    });
    expect(running.deref()?.message).toEqual({ text: "held" });
    expect(await submit("ended")).toMatchObject({ status: "finished", sequence: "1" });
    expect(await submit("ended", "changed")).toEqual({
      status: "conflict",
      reason: "payload-mismatch",
    });
    expect(await journal.lastSequence()).toBe("2");
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

const schemas: SectionSchemas = {
  authReferences: {
    kind: "object",
    fields: {
      credentialReference: { kind: "string", required: true, binding: "credential" },
      modelReference: { kind: "string", required: true, binding: "model" },
    },
  },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

it("failed admission retries retain the captured profile and Skill settings bundle", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admission-skills-"));
  const workspaceDirectory = join(temporary, "workspace");
  const stateDirectory = join(temporary, "state");
  const settingsRoot = join(temporary, "settings");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(settingsRoot, { mode: 0o700 });

  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  let restoreJournalAdmit: (() => void) | undefined;
  try {
    const profileCatalog = openPrivateProfileCatalog({
      profiles: new Map(),
      schemas,
      builtin: {
        revision: "builtin:1",
        sections: {
          authReferences: { credentialReference: "credential", modelReference: "model" },
          appearance: { theme: "light" },
          permissionRequests: {},
          pluginConfiguration: {},
        },
      },
      bindings: { credential: new Set(["credential"]), model: new Set(["model"]) },
      stateDirectory,
      workspaceDirectory,
    });
    const profileId = randomUUID();
    expect(
      profileCatalog.createProfile(profileId, "Default", {
        // Built-in credentials are not inherited; this schema requires explicit bindings.
        authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
        skills: { local: { selectedSkillIds: ["reader"] } },
      }).status,
    ).toBe("created");
    const settings = new SkillSettingsStore({ rootDirectory: settingsRoot, workspaceDirectory });
    const workspaceIdentity = canonicalSkillProjectIdentity(workspaceDirectory);
    expect(
      settings.update("global", workspaceIdentity, 0, { selectedSkillIds: ["reader"] }).status,
    ).toBe("updated");

    journal = await openJournal(join(temporary, "journal.sqlite"));
    const originalAdmit = journal.admit.bind(journal);
    let attempts = 0;
    const journalAdmit = vi.spyOn(journal, "admit").mockImplementation((input) => {
      attempts++;
      if (attempts === 1) return Promise.reject(new Error("controlled receipt write failure"));
      return originalAdmit(input);
    });
    restoreJournalAdmit = () => journalAdmit.mockRestore();
    const admission = new RuntimeSubmissionAdmission({ profiles: profileCatalog, journal });
    const input = {
      scope: {
        identity: {
          runtimeId: "runtime-a",
          historyId: "history-a",
          sessionId: profileId,
        },
        clientId: "client-a",
        submissionId: "submission-a",
      },
      profileId,
      message: { text: "use saved Skill guidance" },
    };
    const firstAttempt = settings.withSnapshot((snapshot) =>
      admission.admit(input, "client-a", snapshot),
    );
    await expect(firstAttempt).rejects.toThrow("controlled receipt write failure");

    const draft = profileCatalog.openDraft("editor", profileId);
    profileCatalog.updateDraft("editor", profileId, {
      ...draft.sections,
      skills: { local: { selectedSkillIds: ["helper"] } },
    });
    expect(profileCatalog.saveDraft("editor", profileId).status).toBe("saved");
    expect(
      settings.update("global", workspaceIdentity, 1, { selectedSkillIds: ["helper"] }).status,
    ).toBe("updated");

    const retry = await settings.withSnapshot((snapshot) =>
      admission.admit(input, "client-a", snapshot),
    );
    expect(retry.status).toBe("admitted");
    if (retry.status !== "admitted") throw new Error("same-scope retry was not admitted");
    expect(retry.admission.profile.profile.sections.skills.values["selectedSkillIds"]).toEqual([
      "reader",
    ]);
    expect(retry.admission.skillSettingsSnapshot).toMatchObject({
      revision: 1,
      global: { selectedSkillIds: ["reader"] },
    });

    const nextAdmission = await settings.withSnapshot((snapshot) =>
      admission.admit(
        {
          ...input,
          scope: { ...input.scope, submissionId: "submission-b" },
        },
        "client-a",
        snapshot,
      ),
    );
    expect(nextAdmission.status).toBe("admitted");
    if (nextAdmission.status !== "admitted") throw new Error("future submission was not admitted");
    expect(
      nextAdmission.admission.profile.profile.sections.skills.values["selectedSkillIds"],
    ).toEqual(["helper"]);
    expect(nextAdmission.admission.skillSettingsSnapshot).toMatchObject({
      revision: 2,
      global: { selectedSkillIds: ["helper"] },
    });
  } finally {
    restoreJournalAdmit?.();
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("selection revisions freeze queue admission before later draft changes", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-queue-selection-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  try {
    const profiles = catalog();
    const admissions = new RuntimeSubmissionAdmission({ profiles, journal });
    const input = {
      scope: admissionScope,
      profileId: "profile-a",
      message: { text: "frozen" },
      selectionRevision: "selection:1",
      currentSelectionRevision: "selection:1",
      selectionReferences: { account: "account-a", workspace: "workspace-a" },
    };
    const pending = admissions.admit(input);
    input.message.text = "mutated";
    input.selectionReferences.account = "account-b";
    profiles.openDraft(admissionScope.clientId, "profile-a");
    profiles.updateDraft(admissionScope.clientId, "profile-a", {
      appearance: { local: { theme: "night" } },
    });
    const first = await pending;
    if (first.status !== "admitted") throw new Error("queue admission failed");
    expect(first.admission.receipt.queue).toMatchObject({
      state: "queued",
      scope: admissionScope,
      admissionSequence: "1",
      enqueue: {
        profileId: "profile-a",
        message: { text: "frozen" },
        selectionRevision: "selection:1",
        references: { account: "account-a", workspace: "workspace-a" },
        profileRevisions: { "profile-a": "saved:1" },
      },
    });
    expect(
      await admissions.admit({
        ...input,
        message: { text: "frozen" },
        currentSelectionRevision: "selection:2",
      }),
    ).toBe(first);
    expect(await admissions.admit({ ...input, selectionRevision: "selection:2" })).toMatchObject({
      status: "conflict",
      reason: "payload-mismatch",
    });
    const restartedAdmissionOwner = new RuntimeSubmissionAdmission({ profiles, journal });
    expect(
      await restartedAdmissionOwner.admit({
        ...input,
        message: { text: "frozen" },
        currentSelectionRevision: "selection:2",
      }),
    ).toMatchObject({
      status: "reconciliation-required",
      receipt: { queue: first.admission.receipt.queue },
    });
    expect(
      await restartedAdmissionOwner.admit({
        ...input,
        scope: { ...admissionScope, submissionId: "stale-new" },
        currentSelectionRevision: "selection:2",
      }),
    ).toMatchObject({
      status: "conflict",
      reason: "profile-revision",
    });
    expect(await journal.lastSequence()).toBe("1");
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("profile id cannot overwrite frozen references", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-reference-collision-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  try {
    const admission = new RuntimeSubmissionAdmission({ profiles: catalog("generation"), journal });
    const result = await admission.admit({
      scope: admissionScope,
      profileId: "generation",
      message: { text: "frozen" },
      selectionRevision: "opaque-selection",
      selectionReferences: { generation: "plugin-generation", account: "account" },
    });
    expect(result.status).toBe("admitted");
    const stored = await journal.readQueue(admissionScope);
    expect(stored?.enqueue.references).toEqual({
      generation: "plugin-generation",
      account: "account",
    });
    expect(stored?.enqueue.profileRevisions).toEqual({ generation: "saved:1" });
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

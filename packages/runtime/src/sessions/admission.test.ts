import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ProfileDraftCatalog } from "../profiles/drafts.ts";
import type { ProfileDefinition, ProfileEntry, SectionSchemas } from "../profiles/resolve.ts";
import { openJournal, type JournalScope } from "../storage/journal.ts";
import { RuntimeSubmissionAdmission } from "./admission.ts";

const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function catalog(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: "profile-a",
    displayName: "Profile A",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "day" } } },
  };
  const profiles = new Map<string, ProfileEntry>([
    ["profile-a", { status: "available", definition }],
  ]);
  return new ProfileDraftCatalog({
    profiles,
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

const scope: JournalScope = {
  identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
  clientId: "client-1",
  submissionId: "request-1",
};

it("admission captures profiles and deduplicates client requests", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-admission-candidate-"));
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  try {
    const databasePath = join(root, "journal.sqlite");
    journal = await openJournal(databasePath);
    const profiles = catalog();
    const admissions = new RuntimeSubmissionAdmission({ profiles, journal });
    const message = { text: "captured" };
    const input = { scope, profileId: "profile-a", message };
    const firstPending = admissions.admit(input);
    message.text = "mutated after submit";
    profiles.openDraft(scope.clientId, "profile-a");
    profiles.updateDraft(scope.clientId, "profile-a", {
      appearance: { local: { theme: "night" } },
    });
    const concurrentPending = admissions.admit({
      scope,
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
      await admissions.admit({ scope, profileId: "profile-a", message: { text: "captured" } }),
    ).toBe(first);

    const changed = await admissions.admit({
      scope,
      profileId: "profile-a",
      message: { text: "changed" },
    });
    expect(changed).toEqual({ status: "conflict", reason: "payload-mismatch" });

    const otherScopes: JournalScope[] = [
      { ...scope, identity: { ...scope.identity, runtimeId: "runtime-2" } },
      { ...scope, identity: { ...scope.identity, historyId: "history-2" } },
      { ...scope, identity: { ...scope.identity, sessionId: "session-2" } },
      { ...scope, clientId: "client-2" },
      { ...scope, submissionId: "request-2" },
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
      scope,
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
      await reopened.admit({ scope, profileId: "profile-a", message: { text: "captured" } }),
    ).toBe(recovered);

    const changedAfterRestart = await new RuntimeSubmissionAdmission({ profiles, journal }).admit({
      scope,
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
          scope: { ...scope, submissionId: "request-failed" },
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

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import {
  type ProfileEntry,
  type SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  openPrivateProfileCatalog,
  openPrivateProfileStore,
} from "../../../../packages/runtime/src/profiles/private-store.ts";

const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function input() {
  return {
    profiles: new Map<string, ProfileEntry>(),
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
    bindings: { credential: new Set<string>(), model: new Set<string>() },
  };
}

it("rejects a stale cross-catalog save after deleting a profile", () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-deletion-"));
  const workspaceDirectory = join(temporary, "workspace");
  const stateDirectory = join(temporary, "private-state");
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  try {
    const winner = openPrivateProfileCatalog({ ...input(), stateDirectory, workspaceDirectory });
    expect(
      winner.createProfile("source", "Shared name", {
        appearance: { local: { theme: "source v1" } },
      }).status,
    ).toBe("created");
    expect(
      winner.createProfile("follower", "Follower", {
        appearance: { source: { kind: "follow", profileId: "source", section: "appearance" } },
      }).status,
    ).toBe("created");

    const stale = openPrivateProfileCatalog({ ...input(), stateDirectory, workspaceDirectory });
    const admission = stale.admit("submitter", "source");
    expect(admission.status).toBe("admitted");
    if (admission.status !== "admitted") throw new Error("profile admission was not captured");
    expect(admission.snapshot.profile.sections.appearance.values["theme"]).toBe("source v1");

    const draft = stale.openDraft("stale-editor", "source");
    stale.updateDraft("stale-editor", "source", {
      ...draft.sections,
      appearance: { ...draft.sections.appearance, local: { theme: "stale edit" } },
    });

    winner.deleteProfile("source");
    expect(stale.saveDraft("stale-editor", "source")).toEqual({
      status: "conflict",
      changedProfileIds: ["source"],
    });
    expect(stale.hasUnsavedChanges("stale-editor", "source")).toBe(true);
    expect(admission.snapshot.profile.sections.appearance.values["theme"]).toBe("source v1");

    const reopened = openPrivateProfileCatalog({ ...input(), stateDirectory, workspaceDirectory });
    const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
    expect(reopened.loadProfile("source")).toEqual({ status: "deleted" });
    expect(store.loadProfile("source")).toEqual({ status: "deleted" });
    expect(reopened.createProfile("source", "Shared name").status).toBe("invalid");
    expect(store.loadProfile("source")).toEqual({ status: "deleted" });

    expect(
      reopened.createProfile("source-v2", "Shared name", {
        appearance: { local: { theme: "new profile" } },
      }),
    ).toMatchObject({
      status: "created",
      profile: { id: "source-v2", displayName: "Shared name" },
    });
    const freshDraft = reopened.openDraft("fresh-editor", "source-v2");
    reopened.updateDraft("fresh-editor", "source-v2", {
      ...freshDraft.sections,
      appearance: { ...freshDraft.sections.appearance, local: { theme: "saved profile" } },
    });
    expect(reopened.saveDraft("fresh-editor", "source-v2").status).toBe("saved");
    expect(store.loadProfile("source-v2")?.status).toBe("available");
    expect(store.loadProfile("source")?.status).toBe("deleted");
    const future = reopened.resolve("future-reader", "follower");
    expect(future.sections.appearance.values["theme"]).toBe("default");
    expect(future.warnings).toEqual([
      { profileId: "source", section: "appearance", reason: "deleted-source" },
    ]);
    expect(admission.snapshot.profile.sections.appearance.values["theme"]).toBe("source v1");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

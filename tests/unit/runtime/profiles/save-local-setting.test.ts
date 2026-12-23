import { expect, it } from "vitest";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type { ProfileEntry } from "../../../../packages/runtime/src/profiles/resolve.ts";

function catalog(): ProfileDraftCatalog {
  const entry: ProfileEntry = {
    status: "available",
    definition: {
      id: "p",
      displayName: "P",
      revision: "saved:1",
      sections: { appearance: { local: { theme: "day" } } },
    },
  };
  return new ProfileDraftCatalog({
    profiles: new Map([["p", entry]]),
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
        appearance: { theme: "default" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
}

const UNATTENDED = { mode: "pre-approved", grantIds: ["g1"] };

it("saving one setting leaves the draft's other unsaved edits unsaved and still savable", () => {
  const profiles = catalog();
  profiles.openDraft("editor", "p");
  profiles.updateDraft("editor", "p", { appearance: { local: { theme: "night" } } });
  profiles.updateDraftName("editor", "p", "Renamed");

  expect(profiles.saveLocalSetting("p", "hostUnattended", UNATTENDED).status).toBe("saved");

  const saved = profiles.listKnownSavedProfiles()[0];
  if (!saved) throw new Error("profile missing");
  expect(saved.displayName).toBe("P");
  expect(saved.sections.appearance?.local?.["theme"]).toBe("day");
  expect(saved.sections.pluginConfiguration?.local?.["hostUnattended"]).toEqual(UNATTENDED);
  // The edits stay in the draft and still count as unsaved; the saved setting is in the draft too.
  expect(profiles.hasUnsavedChanges("editor", "p")).toBe(true);
  expect(profiles.getDraft("editor", "p")?.sections.appearance?.local?.["theme"]).toBe("night");
  expect(profiles.getDraft("editor", "p")?.sections.pluginConfiguration?.local).toMatchObject({
    hostUnattended: UNATTENDED,
  });
  expect(profiles.getDraftName("editor", "p")).toBe("Renamed");
  // Saving the draft afterwards does not conflict with the setting's own save.
  expect(profiles.saveDraft("editor", "p").status).toBe("saved");
});

it("a setting the profile cannot hold is refused and saves nothing", () => {
  const profiles = catalog();
  expect(profiles.saveLocalSetting("p", "hostUnattended", { mode: "anything" }).status).toBe(
    "invalid",
  );
  expect(profiles.listKnownSavedProfiles()[0]?.sections.pluginConfiguration).toBeUndefined();
});

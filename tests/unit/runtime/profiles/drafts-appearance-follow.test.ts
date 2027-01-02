import { expect, it } from "vitest";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";

const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string" } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

const available = (id: string, sections: ProfileDefinition["sections"]): ProfileEntry => ({
  status: "available",
  definition: { id, displayName: id, revision: `saved:${id}`, sections },
});

it("keeps the draft when following another appearance is refused for a circle", () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      ["base", available("base", { appearance: { local: { theme: "light" } } })],
      [
        "child",
        available("child", {
          appearance: { source: { kind: "follow", profileId: "base", section: "appearance" } },
        }),
      ],
      ["other", available("other", { appearance: { local: { theme: "dark" } } })],
    ]),
    schemas,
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
  const before = catalog.openDraft("editor", "base");

  expect(catalog.setAppearanceFollowSource("editor", "base", "child")).toMatchObject({
    status: "invalid",
    reason: "cycle",
  });
  expect(catalog.getDraft("editor", "base")).toEqual(before);
  expect(catalog.hasUnsavedChanges("editor", "base")).toBe(false);

  expect(catalog.setAppearanceFollowSource("editor", "base", "other")).toEqual({
    status: "updated",
  });
  expect(catalog.getDraft("editor", "base")?.sections.appearance?.source).toEqual({
    kind: "follow",
    profileId: "other",
    section: "appearance",
  });
});

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import {
  OPTIONAL_APPEARANCE_SCHEMA_FIELDS,
  type SidebarLayoutV1,
} from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import { createProfileEditorPeer } from "./catalog-peer.ts";
import {
  openPrivateProfileCatalog,
  openPrivateProfileStore,
} from "../../../../packages/runtime/src/profiles/private-store.ts";

const catalogOptions = {
  profiles: new Map(),
  schemas: {
    authReferences: { kind: "object", fields: {} },
    appearance: { kind: "object", fields: OPTIONAL_APPEARANCE_SCHEMA_FIELDS },
    permissionRequests: { kind: "object", fields: {} },
    pluginConfiguration: { kind: "namespaces" },
  },
  builtin: {
    revision: "builtin",
    sections: {
      authReferences: {},
      appearance: {},
      permissionRequests: {},
      pluginConfiguration: {},
    },
  },
  bindings: { credential: new Set<string>(), model: new Set<string>() },
} as const;

it("saves both rails and module contents through guarded profile edits without publishing unsaved changes", async () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: OPTIONAL_APPEARANCE_SCHEMA_FIELDS },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "builtin",
      sections: {
        authReferences: {},
        appearance: {},
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  expect(catalog.createProfile("layout", "Layout").status).toBe("created");
  const peer = createProfileEditorPeer(catalog, "editor");
  if (
    !peer.openProfileEditor ||
    !peer.getProfileEditorState ||
    !peer.setSidebarLayout ||
    !peer.saveProfileEditor ||
    !peer.discardProfileEditor
  )
    throw new Error("guarded editor methods missing");
  await peer.openProfileEditor("layout");
  const guard = peer.getProfileEditorState("layout")?.guard;
  if (!guard) throw new Error("editor guard missing");
  const layout: SidebarLayoutV1 = {
    version: 1,
    rails: { left: { width: 32, collapsed: true }, right: { width: 24, collapsed: false } },
    modules: [
      { key: "core.runtime-context", side: "left", visible: true, position: 0, expanded: false },
      { key: "core.approvals", side: "right", visible: true, position: 1, expanded: true },
    ],
  };
  const changed = await peer.setSidebarLayout("layout", guard, layout);
  expect(changed).toMatchObject({
    result: { status: "updated", editorState: { sidebar: { value: layout } } },
  });
  expect(
    catalog.resolve("observer", "layout").sections.appearance.values["sidebar"],
  ).toBeUndefined();
  expect(await peer.saveProfileEditor("layout", guard)).toMatchObject({
    result: { status: "conflict" },
  });
  const editedGuard = peer.getProfileEditorState("layout")?.guard;
  if (!editedGuard) throw new Error("updated guard missing");
  expect(await peer.saveProfileEditor("layout", editedGuard)).toMatchObject({
    result: { status: "saved" },
  });
  expect(catalog.resolve("observer", "layout").sections.appearance.values["sidebar"]).toEqual(
    layout,
  );
  await peer.openProfileEditor("layout");
  const reopened = peer.getProfileEditorState("layout");
  expect(reopened?.sidebar).toMatchObject({ status: "ready", value: layout });
  if (!reopened?.guard) throw new Error("reopened guard missing");
  await peer.setSidebarLayout("layout", reopened.guard, {
    ...layout,
    rails: {
      ...layout.rails,
      left: { width: 16, collapsed: false },
      right: { width: 24, collapsed: false },
    },
  });
  const discardGuard = peer.getProfileEditorState("layout")?.guard;
  if (!discardGuard) throw new Error("discard guard missing");
  await peer.discardProfileEditor("layout", discardGuard);
  expect(catalog.resolve("observer", "layout").sections.appearance.values["sidebar"]).toEqual(
    layout,
  );
});

it.each(["legacy-widths", "non-number-widths"] as const)(
  "reopens persisted %s and permits a guarded sidebar reset without losing other settings",
  async (kind) => {
    const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-rails-"));
    const options = {
      stateDirectory: join(directory, "state"),
      workspaceDirectory: join(directory, "workspace"),
    };
    mkdirSync(options.workspaceDirectory, { mode: 0o700 });
    try {
      const sidebar = {
        version: 1,
        rails: {
          left: { width: kind === "non-number-widths" ? "wide" : 1000.5, collapsed: false },
          right: { width: kind === "non-number-widths" ? null : -10, collapsed: true },
        },
        modules: [],
      };
      const sections = {
        appearance: { local: { sidebar, contrast: "high", colors: { ink: "#123456" } } },
      };
      const store = openPrivateProfileStore(options);
      expect(
        store.create({ id: "layout", displayName: "Layout", revision: "old", sections }, []),
      ).toEqual([]);
      const catalog = openPrivateProfileCatalog({ ...options, ...catalogOptions });
      const peer = createProfileEditorPeer(catalog, "editor");
      if (
        !peer.openProfileEditor ||
        !peer.getProfileEditorState ||
        !peer.setSidebarLayout ||
        !peer.saveProfileEditor
      )
        throw new Error("guarded editor methods missing");
      expect(catalog.resolve("observer", "layout").sections.appearance.values).toEqual({
        sidebar: {
          ...sidebar,
          rails: {
            left: { width: kind === "non-number-widths" ? 20 : 40, collapsed: false },
            right: { width: kind === "non-number-widths" ? 20 : 16, collapsed: true },
          },
        },
        contrast: "high",
        colors: { ink: "#123456" },
      });
      expect(catalog.readSavedSidebar("layout")).toMatchObject({
        status: "ready",
        value: {
          rails: {
            left: { width: kind === "non-number-widths" ? 20 : 40 },
            right: { width: kind === "non-number-widths" ? 20 : 16 },
          },
        },
      });
      await peer.openProfileEditor("layout");
      const opened = peer.getProfileEditorState("layout");
      if (!opened?.guard) throw new Error("repair guard missing");
      expect(opened.sidebar).toMatchObject({
        status: "ready",
        value: {
          rails: {
            left: { width: kind === "non-number-widths" ? 20 : 40 },
            right: { width: kind === "non-number-widths" ? 20 : 16 },
          },
        },
      });
      expect(
        await peer.setSidebarLayout("layout", opened.guard, sidebar as SidebarLayoutV1),
      ).toMatchObject({
        result: { status: "invalid", reason: "invalid-sidebar" },
      });
      expect(catalog.createProfile("imported", "Imported", sections)).toMatchObject({
        status: "invalid",
        error: "invalid-sidebar",
      });
      const stale = { ...opened.guard, revision: "stale" };
      expect(await peer.setSidebarLayout("layout", stale, null)).toMatchObject({
        result: { status: "conflict" },
      });
      expect(await peer.setSidebarLayout("layout", opened.guard, null)).toMatchObject({
        result: { status: "updated", editorState: { sidebar: { status: "ready", value: null } } },
      });
      const reset = peer.getProfileEditorState("layout");
      if (!reset?.guard) throw new Error("reset guard missing");
      expect(await peer.saveProfileEditor("layout", reset.guard)).toMatchObject({
        result: { status: "saved" },
      });
      const reopened = openPrivateProfileCatalog({ ...options, ...catalogOptions });
      expect(reopened.resolve("observer", "layout").sections.appearance.values).toEqual({
        contrast: "high",
        colors: { ink: "#123456" },
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it("repairs an invalid saved module key through a guarded sidebar reset", async () => {
  const catalog = new ProfileDraftCatalog({
    ...catalogOptions,
    profiles: new Map([
      [
        "layout",
        {
          status: "available",
          definition: {
            id: "layout",
            displayName: "Layout",
            revision: "saved",
            sections: {
              appearance: {
                local: {
                  contrast: "high",
                  sidebar: {
                    version: 1,
                    modules: [
                      { key: "unknown", visible: true, side: "left", position: 0, expanded: true },
                    ],
                  },
                },
              },
            },
          },
        },
      ],
    ]),
  });
  const peer = createProfileEditorPeer(catalog, "editor");
  if (
    !peer.openProfileEditor ||
    !peer.getProfileEditorState ||
    !peer.setSidebarLayout ||
    !peer.saveProfileEditor
  )
    throw new Error("guarded editor methods missing");
  await peer.openProfileEditor("layout");
  const opened = peer.getProfileEditorState("layout");
  expect(opened?.sidebar).toEqual({ status: "invalid", reason: "invalid-sidebar" });
  if (!opened?.guard) throw new Error("repair guard missing");
  expect(
    await peer.setSidebarLayout("layout", { ...opened.guard, revision: "stale" }, null),
  ).toMatchObject({
    result: { status: "conflict" },
  });
  expect(await peer.setSidebarLayout("layout", opened.guard, null)).toMatchObject({
    result: { status: "updated", editorState: { sidebar: { status: "ready" } } },
  });
  const reset = peer.getProfileEditorState("layout");
  if (!reset?.guard) throw new Error("reset guard missing");
  expect(await peer.saveProfileEditor("layout", reset.guard)).toMatchObject({
    result: { status: "saved" },
  });
  expect(catalog.resolve("observer", "layout").sections.appearance.values).toEqual({
    contrast: "high",
  });
});

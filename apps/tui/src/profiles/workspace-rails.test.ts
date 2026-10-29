import { expect, it } from "vitest";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import {
  OPTIONAL_APPEARANCE_SCHEMA_FIELDS,
  type SidebarLayoutV1,
} from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import { createProfileEditorPeer } from "./catalog-peer.ts";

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

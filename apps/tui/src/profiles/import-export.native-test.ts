import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { OPTIONAL_APPEARANCE_SCHEMA_FIELDS } from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import { importedCoreProfileSections } from "../../../../packages/runtime/src/profiles/import-export.ts";
import { createProfileEditorPeer } from "./catalog-peer.ts";
import { createProfileEditor } from "./editor.tsx";
await prepareReactSurfaces();

void test("sidebar portable preview discloses private layout omission", async () => {
  for (const viewport of [
    { columns: 120, rows: 40 },
    { columns: 80, rows: 24 },
  ]) {
    for (const privateLayout of [true, false]) {
      const catalog = new ProfileDraftCatalog({
        profiles: new Map(),
        schemas: {
          authReferences: { kind: "object", fields: {} },
          appearance: {
            kind: "object",
            fields: {
              theme: { kind: "string", required: true },
              ...OPTIONAL_APPEARANCE_SCHEMA_FIELDS,
            },
          },
          permissionRequests: { kind: "object", fields: {} },
          pluginConfiguration: { kind: "namespaces" },
        },
        builtin: {
          revision: "builtin",
          sections: {
            authReferences: {},
            appearance: { theme: "dark" },
            permissionRequests: {},
            pluginConfiguration: {},
          },
        },
        bindings: { credential: new Set(), model: new Set() },
      });
      assert.equal(
        catalog.createProfile("layout", "Layout", {
          instructions: { local: { text: "Portable instructions" } },
        }).status,
        "created",
      );
      const peer = createProfileEditorPeer(catalog, "editor");
      const open = peer.openProfileEditor,
        set = peer.setSidebarLayout,
        save = peer.saveProfileEditor;
      assert.ok(open && set && save && peer.exportProfile);
      await open("layout");
      if (privateLayout) {
        const guard = peer.getProfileEditorState?.("layout")?.guard;
        assert.ok(guard);
        await set("layout", guard, {
          version: 1,
          modules: [
            {
              key: "core.runtime-context",
              visible: false,
              side: "right",
              position: 0,
              expanded: false,
            },
          ],
        });
      }
      const guard = peer.getProfileEditorState?.("layout")?.guard;
      assert.ok(guard);
      await save("layout", guard);
      const editor = createProfileEditor({ id: "layout", label: "Layout" }, peer, () => {});
      const renderer = testRender(editor.source, {
        viewport,
        actions: editor.actions,
      });
      try {
        await renderer.user.idle();
        const bounds = renderer.screen.getByRole("button", { name: "Portable export preview" }).node
          ?.bounds;
        assert.ok(
          bounds &&
            bounds.width > 0 &&
            bounds.height > 0 &&
            bounds.column >= 0 &&
            bounds.row >= 0 &&
            bounds.column + bounds.width <= viewport.columns &&
            bounds.row + bounds.height <= viewport.rows,
        );
        assert.equal(
          (
            await renderer.user.clickTarget(
              renderer.screen.getByRole("button", { name: "Portable export preview" }),
            )
          ).ok,
          true,
        );
        await renderer.user.idle();
        assert.ok(
          renderer.screen
            .captureText()
            .includes(
              privateLayout
                ? "Private sidebar layout omitted from portable profile v1"
                : "No private sidebar layout to omit",
            ),
        );
        const exported = await peer.exportProfile("layout");
        assert.equal(exported.document.appearance.theme, "dark");
        assert.equal(exported.document.instructions.text, "Portable instructions");
        assert.equal(Object.hasOwn(exported.document.appearance, "sidebar"), false);
        const imported = importedCoreProfileSections(exported.document);
        assert.equal(Object.hasOwn(imported.appearance?.local ?? {}, "sidebar"), false);
        assert.equal(catalog.createProfile("imported", "Imported", imported).status, "created");
        const copied = catalog.resolve("observer", "imported");
        assert.equal(copied.sections.appearance.values["theme"], "dark");
        assert.equal(copied.sections.instructions.values["text"], "Portable instructions");
        assert.equal(Object.hasOwn(copied.sections.appearance.values, "sidebar"), false);
        assert.deepEqual(
          exported.omittedPrivateFields,
          privateLayout ? ["appearance.sidebar"] : [],
        );
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Close export preview" }),
        );
        await renderer.user.idle();
        assert.ok(catalog.getDraft("editor", "layout"));
      } finally {
        try {
          assert.equal(renderer.dispose().ok, true);
        } finally {
          editor.dispose();
        }
      }
    }
  }
});

import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { createProfileEditorPeer } from "./catalog-peer.ts";
import { createProfileEditor } from "./editor.tsx";
await prepareReactSurfaces();

void test("plugin order editor exposes conflicts and keeps keyboard and pointer edits in the profile draft", async () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  assert.equal(catalog.createProfile("work", "Work").status, "created");
  const peer = createProfileEditorPeer(catalog, "editor");
  const editor = createProfileEditor({ id: "work", label: "Work" }, peer, () => {});
  const renderer = testRender(editor.source, {
    viewport: { columns: 110, rows: 40 },
    actions: new Proxy(editor.actions, {
      get(target, key: string) {
        if (key === "profile.pluginConfiguration.section")
          return () => editor.showPluginConfigurationControls();
        if (key === "profile.section.toggle") return () => editor.toggleCompactSection();
        if (key === "profile.save") return () => editor.save();
        return target[key];
      },
    }),
  });
  const click = async (role: "button" | "textbox", name: string): Promise<void> => {
    const target = renderer.screen.getByRole(role, { name });
    const receipt = await renderer.user.clickTarget(target);
    assert.equal(
      receipt.ok,
      true,
      `${name}: ${receipt.ok ? "ok" : JSON.stringify(receipt.error)}\n${renderer.screen.captureText()}`,
    );
    await renderer.user.idle();
  };
  try {
    await renderer.screen.waitFor(
      () => (editor.appearancePreview()?.profileId === "work" ? editor.appearancePreview() : null),
      { attempts: 100 },
    );
    await editor.source.whenIdle();
    await renderer.user.idle();
    await click("button", "Show plugin configuration controls");
    await click("button", "Review plugin execution order");
    assert.match(renderer.screen.captureText(), /No order conflicts/u);
    const order = [
      { origin: "fixture", packageId: "second" },
      { origin: "fixture", packageId: "first" },
    ];
    await click("textbox", "Plugin order (JSON package list)");
    assert.equal((await renderer.user.fill(JSON.stringify(order))).ok, true);
    await click("button", "Apply plugin order to draft");
    assert.match(renderer.screen.captureText(), /Plugin order updated in draft/u);
    assert.deepEqual(
      JSON.parse(
        JSON.stringify(
          peer.resolveDraft("work").sections.pluginConfiguration.values["hostExecutionOrder"],
        ),
      ),
      order,
    );
    assert.equal(peer.hasUnsavedChanges("work"), true);
    const saved = catalog.admit("reader", "work");
    assert.equal(
      saved.status === "admitted" &&
        saved.snapshot.profile.sections.pluginConfiguration.values["hostExecutionOrder"],
      undefined,
    );
    assert.match(renderer.screen.captureText(), /Unavailable plugin: fixture\/second/u);
    assert.match(renderer.screen.captureText(), /No eligible hooks or observers/u);
    await click("textbox", "Plugin order (JSON package list)");
    assert.equal((await renderer.user.fill(JSON.stringify(order.toReversed()))).ok, true);
    assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
    assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
    await renderer.user.idle();
    assert.deepEqual(
      JSON.parse(
        JSON.stringify(
          peer.resolveDraft("work").sections.pluginConfiguration.values["hostExecutionOrder"],
        ),
      ),
      order.toReversed(),
    );
    await click("button", "Save ALL profile changes");
    const admitted = catalog.admit("reader", "work");
    assert.equal(admitted.status, "admitted");
    assert.deepEqual(
      admitted.status === "admitted" &&
        JSON.parse(
          JSON.stringify(
            admitted.snapshot.profile.sections.pluginConfiguration.values["hostExecutionOrder"],
          ),
        ),
      order.toReversed(),
    );
  } finally {
    assert.equal(renderer.dispose().ok, true);
    editor.dispose();
  }
});

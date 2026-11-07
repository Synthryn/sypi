import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import test from "node:test";
import type { ComponentTestRendererOptions } from "@sytui/testing";
import type { UIActionContext, UIActionHandler } from "@sytui/jsx";
import { sypiTheme } from "../presentation/theme.ts";
import { baseCommandId, dispatchRefused } from "../../../../tests/helpers/action-spy.ts";
import { mountTapped } from "../../../../tests/helpers/action-tap.ts";
import { createElement } from "react";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { OPTIONAL_APPEARANCE_SCHEMA_FIELDS } from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import { createProfileEditorPeer } from "./catalog-peer.ts";
import { RAIL_DEFAULT_WIDTH } from "../shell/workspace-rails.ts";
import {
  createProfileEditor,
  type ProfileEditorPeer,
  type ProfileAppearancePreview,
} from "./editor.tsx";
await prepareReactSurfaces();

const noop = () => {};

const viewports = [
  { columns: 120, rows: 40 },
  { columns: 80, rows: 24 },
] as const;

const SECTION_INTRO: Record<string, string> = {
  general: "Profile name and instructions.",
  layout: "Show or hide interface panels",
  tools: "Plugin configuration, Skills",
  appearance: "Choose a theme",
};

const FIELD_SECTIONS: Record<
  string,
  Parameters<ReturnType<typeof createProfileEditor>["showShellSection"]>[0]
> = {
  "Profile selected Skill IDs (JSON array)": "tools",
  "Skills follow source ID": "tools",
};

function fixture(
  change: (peer: ProfileEditorPeer) => ProfileEditorPeer = (peer) => peer,
  viewport: (typeof viewports)[number] = viewports[0],
  onText?: ComponentTestRendererOptions["onText"],
  savedSidebar?: "invalid" | "normal",
) {
  assert.ok(viewport);
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(
      savedSidebar
        ? [
            [
              "layout",
              {
                status: "available" as const,
                definition: {
                  id: "layout",
                  displayName: "Saved recovery name",
                  revision: "saved",
                  sections: {
                    instructions: { local: { text: "Saved recovery instructions" } },
                    skills: { local: { selectedSkillIds: ["saved-skill"] } },
                    appearance: {
                      local: {
                        theme: "dark",
                        contrast: "high",
                        spacing: "compact",
                        colors: { coral: "#123456" },
                        sidebar: {
                          version: 1,
                          modules: [
                            {
                              key: savedSidebar === "invalid" ? "unknown" : "core.runtime-context",
                              visible: true,
                              side: "left",
                              position: 0,
                              expanded: true,
                            },
                          ],
                        },
                      },
                    },
                  },
                },
              },
            ],
          ]
        : [],
    ),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: {
        kind: "object",
        fields: { theme: { kind: "string", required: true }, ...OPTIONAL_APPEARANCE_SCHEMA_FIELDS },
      },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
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
  if (!savedSidebar)
    assert.equal(
      catalog.createProfile("layout", "Original", {
        appearance: { local: { contrast: "high", spacing: "compact" } },
        instructions: { local: { text: "Original instructions" } },
      }).status,
      "created",
    );
  assert.equal(catalog.createProfile("other", "Other").status, "created");
  const peer = change(createProfileEditorPeer(catalog, "editor"));
  let closes = 0;
  let closedAppearance: ProfileAppearancePreview | undefined;
  const editor = createProfileEditor({ id: "layout", label: "Original" }, peer, () => {
    closedAppearance = editor.appearancePreview();
    closes++;
  });
  type Action = UIActionHandler;
  const delivered = new Map<string, { action: Action; input: UIActionContext }>();
  const registered = new Set<string>();
  const { renderer, registry } = mountTapped(
    createElement(editor.source.Component, {}),
    { viewport, theme: sypiTheme(), ...(onText ? { onText } : {}) },
    (commandId, action) => {
      registered.add(commandId);
      return (input) => {
        delivered.set(commandId, { action, input });
        return action(input);
      };
    },
  );
  function captureDispatch(
    nodeId: string | null,
    route: "keyboard" | "pointer",
    description: string,
    semanticCommandId?: string,
  ) {
    return {
      nodeId,
      route,
      description,
      semanticCommandId,
      targets: renderer.output.interaction.commandTargets,
      previous: new Map(delivered),
      mounted: registry.getHandler(semanticCommandId ?? "") !== undefined,
      mountedCommands: new Set(
        renderer.output.interaction.commandTargets
          .map((target) => target.semanticCommandId)
          .filter((id) => registry.getHandler(id) !== undefined),
      ),
      guard: peer.getProfileEditorState?.("layout")?.guard,
    };
  }
  function assertDispatch(
    receipt: Extract<
      Awaited<ReturnType<typeof renderer.user.clickTarget>>,
      { readonly ok: true }
    >["value"],
    before: ReturnType<typeof captureDispatch>,
  ) {
    const command = receipt.command;
    const matches = before.targets.filter((target) => target.commandId === command?.commandId);
    const mapped = matches[0];
    const delivery = mapped ? delivered.get(mapped.semanticCommandId) : undefined;
    const detail = JSON.stringify(
      {
        viewport,
        description: before.description,
        expectedNode: before.nodeId,
        route: receipt.route,
        handled: receipt.handled,
        hitTargetId: receipt.targetId,
        command,
        mapped,
        delivered: delivery?.input,
        mounted: before.mounted,
        guard: before.guard,
        focus: renderer.screen.queryFocused(),
      },
      (_key, item: unknown) => (typeof item === "bigint" ? String(item) : item),
    );
    assert.equal(receipt.handled, true, detail);
    assert.equal(receipt.route, before.route, detail);
    assert.ok(command, detail);
    assert.equal(matches.length, 1, detail);
    assert.ok(mapped && delivery && before.nodeId, detail);
    assert.equal(String(mapped.nodeId), before.nodeId, detail);
    assert.equal(String(command.targetId), String(mapped.nodeId), detail);
    assert.equal(String(command.actionId), String(mapped.actionId), detail);
    assert.equal(command.inputRoute, before.route, detail);
    assert.equal(delivery.input.commandId, mapped.semanticCommandId, detail);
    assert.equal(delivery.input.nodeId, String(mapped.nodeId), detail);
    assert.equal(delivery.input.actionId, String(mapped.actionId), detail);
    assert.equal(delivery.input.inputRoute, before.route, detail);
    assert.notEqual(delivery, before.previous.get(mapped.semanticCommandId), detail);
    assert.ok(before.mountedCommands.has(mapped.semanticCommandId), detail);
    if (before.semanticCommandId)
      assert.equal(mapped.semanticCommandId, before.semanticCommandId, detail);
    return {
      generatedCommandId: mapped.commandId,
      semanticCommandId: mapped.semanticCommandId,
      input: delivery.input,
      guard: before.guard,
    };
  }
  async function click(name: string) {
    if (name === "Sidebar layout") await section("layout");
    const target = renderer.screen.getByRole("button", { name });
    const bounds = target.node?.bounds;
    assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
    assert.ok(
      bounds.column >= 0 &&
        bounds.row >= 0 &&
        bounds.column + bounds.width <= viewport.columns &&
        bounds.row + bounds.height <= viewport.rows,
    );
    const before = captureDispatch(
      target.nodeId,
      "pointer",
      `click ${name}`,
      name === "Runtime context" ? "profile.sidebar.navigate" : undefined,
    );
    const result = await renderer.user.clickTarget(target);
    assert.ok(
      result.ok,
      `${viewport.columns}x${viewport.rows}: click ${name}\n${JSON.stringify(result, (_key, value: unknown) => (typeof value === "bigint" ? String(value) : value))}\n${renderer.screen.captureText()}`,
    );
    const trace = assertDispatch(result.value, before);
    await renderer.user.idle();
    if (name === "Runtime context") {
      renderer.screen.assertFocus(target.nodeId);
      assert.deepEqual(
        peer.getProfileEditorState?.("layout")?.guard,
        before.guard,
        `${viewport.columns}x${viewport.rows}: primary row selection must not mutate the draft`,
      );
    }
    return trace;
  }
  async function fill(name: string, value: string, phase = "edit profile draft") {
    await section(FIELD_SECTIONS[name] ?? "general");
    // The editor resolves its profile asynchronously; fields stay disabled until that settles.
    await waitForEditor(
      () => renderer.screen.queryByRole("textbox", { name })?.node?.state.disabled === false,
      `${phase}: ${name} becomes editable`,
    );
    const target = renderer.screen.getByRole("textbox", { name });
    const bounds = target.node?.bounds;
    const clicked = await renderer.user.clickTarget(target);
    const detail = (error?: unknown) => {
      const state = peer.getProfileEditorState?.("layout");
      return (
        JSON.stringify(
          {
            phase,
            viewport,
            field: name,
            error,
            click: clicked.ok
              ? {
                  handled: clicked.value.handled,
                  route: clicked.value.route,
                  commandId: clicked.value.command?.commandId,
                }
              : undefined,
            target: { nodeId: target.nodeId, state: target.node?.state, bounds },
            focus: renderer.screen.queryFocused(),
            guard: state?.guard,
            summary: { changedSections: state?.changedSections, nameChanged: state?.nameChanged },
          },
          (_key, item: unknown) => (typeof item === "bigint" ? String(item) : item),
        ) + `\n${renderer.screen.captureText()}`
      );
    };
    const clickDetail = detail(clicked.ok ? undefined : clicked.error);
    assert.ok(
      bounds &&
        bounds.width > 0 &&
        bounds.height > 0 &&
        bounds.column >= 0 &&
        bounds.row >= 0 &&
        bounds.column + bounds.width <= viewport.columns &&
        bounds.row + bounds.height <= viewport.rows,
      clickDetail,
    );
    assert.equal(target.node?.state.disabled, false, clickDetail);
    assert.ok(clicked.ok, clickDetail);
    assert.equal(clicked.value.handled, true, clickDetail);
    assert.equal(clicked.value.route, "pointer", clickDetail);
    assert.equal(renderer.screen.queryFocused(), target.nodeId, clickDetail);
    const typed = await renderer.user.fill(value);
    assert.ok(typed.ok, detail(typed.ok ? undefined : typed.error));
    assert.equal(typed.value.handled, true, detail());
    await renderer.user.idle();
  }
  async function rowKey(key: string, commandId: string, modifiers?: readonly "shift"[]) {
    const row = renderer.screen.getByRole("button", { name: "Runtime context" });
    renderer.screen.assertFocus(row.nodeId);
    const before = captureDispatch(row.nodeId, "keyboard", `key ${key}`, commandId);
    const result = await renderer.user.keyboard({ key, ...(modifiers ? { modifiers } : {}) });
    assert.ok(result.ok, `${viewport.columns}x${viewport.rows}: ${key}`);
    await renderer.user.idle();
    assertDispatch(result.value, before);
    const state = peer.getProfileEditorState?.("layout");
    const detail = JSON.stringify({
      viewport,
      key,
      modifiers,
      expectedCommand: commandId,
      handled: result.value.handled,
      route: result.value.route,
      command: result.value.command?.commandId,
      focus: renderer.screen.queryFocused(),
      target: row.nodeId,
      sidebar: state?.sidebar,
    });
    if (commandId !== "profile.sidebar.menu")
      assert.equal(renderer.screen.queryFocused(), row.nodeId, detail);
    else assert.ok(renderer.screen.queryByRole("dialog", { name: "Runtime context menu" }), detail);
    return state;
  }
  async function waitForEditor(ready: () => boolean, description: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let settled = false,
        flushing = false,
        changed = false;
      let unsubscribe = noop;
      const finish = (error?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        unsubscribe();
        if (error) reject(error);
        else resolve();
      };
      const observe = () => {
        if (settled) return;
        if (flushing) {
          changed = true;
          return;
        }
        flushing = true;
        changed = false;
        void renderer.user
          .flush()
          .then((result) => {
            assert.ok(result.ok, description);
            if (ready()) finish();
            return undefined;
          })
          .catch(finish)
          .finally(() => {
            flushing = false;
            if (changed && !settled) observe();
          });
      };
      const deadline = setTimeout(
        () =>
          finish(
            new Error(
              `${viewport.columns}x${viewport.rows}: ${description}\n${JSON.stringify({
                closes,
                editorState: peer.getProfileEditorState?.("layout"),
              })}\n${renderer.screen.captureText()}`,
            ),
          ),
        1_000,
      );
      unsubscribe = editor.source.subscribe(observe);
      observe();
    });
  }
  const inShell = () =>
    renderer.screen.queryByRole("button", { name: "Models & accounts" }) !== null;
  /** The Settings shell (wide viewports) shows one section at a time; compact views show them all. */
  async function section(id: Parameters<typeof editor.showShellSection>[0]) {
    if (!inShell()) return;
    // The editor ignores navigation until its profile resolves, so retry until the section paints.
    await waitForEditor(() => {
      const painted = renderer.screen.captureText().includes(SECTION_INTRO[id] ?? id);
      if (!painted) editor.showShellSection(id);
      return painted;
    }, `${id} section opens`);
  }
  /** Compact views toggle their instructions/Skills/appearance panes by button; the shell has sections. */
  async function controls(label: string, id: Parameters<typeof editor.showShellSection>[0]) {
    if (inShell()) await section(id);
    else await click(label);
  }
  return {
    catalog,
    peer,
    editor,
    renderer,
    delivered,
    mounted: (commandId: string) =>
      [...registered].some(
        (id) => baseCommandId(id) === commandId && registry.getHandler(id) !== undefined,
      ),
    click,
    section,
    controls,
    fill,
    rowKey,
    captureDispatch,
    assertDispatch,
    waitForEditor,
    closes: () => closes,
    closedAppearance: () => closedAppearance,
    dispose() {
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        editor.dispose();
      }
    },
  };
}

void test("sidebar nested close preserves whole profile draft and restores focus", async () => {
  for (const viewport of viewports) {
    const f = fixture(undefined, viewport);
    const closeDetail = (label: string, expectedFocus: string | null, receipt?: unknown) =>
      JSON.stringify(
        {
          viewport,
          label,
          expectedFocus,
          actualFocus: f.renderer.screen.queryFocused(),
          receipt,
          outerPresent: Boolean(
            f.renderer.screen.queryByRole("dialog", { name: "Sidebar layout" }),
          ),
          innerPresent: Boolean(
            f.renderer.screen.queryByRole("dialog", { name: "Runtime context menu" }),
          ),
          editorState: f.peer.getProfileEditorState?.("layout"),
        },
        (_key, item: unknown) => (typeof item === "bigint" ? String(item) : item),
      ) + `\n${f.renderer.screen.captureText()}`;
    async function escapeDialog(
      label: string,
      semanticCommandId: string,
      expectedFocus: string | null,
    ) {
      const dialog = f.renderer.screen.queryByRole("dialog", { name: label });
      assert.ok(dialog?.nodeId && expectedFocus, closeDetail(label, expectedFocus));
      const before = f.captureDispatch(
        dialog.nodeId,
        "keyboard",
        `Escape ${label}`,
        semanticCommandId,
      );
      const result = await f.renderer.user.keyboard({ key: "Escape" });
      assert.ok(result.ok, closeDetail(label, expectedFocus, result));
      let mapped: ReturnType<typeof f.assertDispatch>;
      try {
        mapped = f.assertDispatch(result.value, before);
      } catch (cause) {
        throw new Error(
          closeDetail(label, expectedFocus, {
            result,
            mappedTargets: before.targets.filter(
              (target) => target.commandId === result.value.command?.commandId,
            ),
            expectedDialog: before.nodeId,
            delivered: f.delivered.get(semanticCommandId)?.input,
          }),
          { cause },
        );
      }
      await f.renderer.user.idle();
      const detail = closeDetail(label, expectedFocus, { result, mapped });
      assert.equal(
        Boolean(f.renderer.screen.queryByRole("dialog", { name: label })),
        false,
        detail,
      );
      if (semanticCommandId === "profile.sidebar.menu.close")
        assert.ok(f.renderer.screen.queryByRole("dialog", { name: "Sidebar layout" }), detail);
      else
        assert.equal(
          Boolean(f.renderer.screen.queryByRole("dialog", { name: "Runtime context menu" })),
          false,
          detail,
        );
      assert.equal(f.renderer.screen.queryFocused(), expectedFocus, detail);
    }
    try {
      await f.renderer.user.idle();
      await f.fill("Profile name", "Renamed");
      await f.controls("Show instructions controls", "general");
      await f.fill("Profile instructions", "Draft instructions");
      await f.section("layout");
      const sidebarInvoker = f.renderer.screen.getByRole("button", {
        name: "Sidebar layout",
      }).nodeId;
      await f.click("Sidebar layout");
      await f.click("Runtime context");
      await f.rowKey("Menu", "profile.sidebar.menu");
      assert.ok(f.renderer.screen.getByRole("dialog", { name: "Runtime context menu" }));
      await f.click("Hide Runtime context");
      const guard = f.peer.getProfileEditorState?.("layout")?.guard;
      assert.ok(guard);
      const draft = f.catalog.getDraft("editor", "layout");
      assert.ok(draft);
      await f.click("Close module menu");
      const row = f.renderer.screen.getByRole("button", { name: "Runtime context" });
      assert.equal(
        f.renderer.screen.queryFocused(),
        row.nodeId,
        closeDetail("explicit module Close", row.nodeId),
      );
      await f.rowKey("Menu", "profile.sidebar.menu");
      await escapeDialog("Runtime context menu", "profile.sidebar.menu.close", row.nodeId);
      assert.deepEqual(
        f.peer.getProfileEditorState?.("layout")?.guard,
        guard,
        closeDetail("menu Escape guard", row.nodeId),
      );
      await escapeDialog("Sidebar layout", "profile.sidebar.close", sidebarInvoker);
      for (const name of ["Save ALL profile changes", "Discard ALL profile changes"])
        assert.ok(
          f.renderer.screen.getByRole("button", { name }).node?.bounds,
          f.renderer.screen.captureText(),
        );
      assert.deepEqual(f.peer.getProfileEditorState?.("layout")?.guard, guard);
      assert.equal(f.catalog.getDraft("editor", "layout"), draft);
      assert.equal(
        Boolean(f.renderer.screen.queryByRole("dialog", { name: "Unsaved profile changes" })),
        false,
      );
      assert.equal(f.catalog.getDraftName("editor", "layout"), "Renamed");
      assert.equal(
        f.catalog.resolve("editor", "layout").sections.instructions.values["text"],
        "Draft instructions",
      );
      assert.equal(f.catalog.getDraftName("observer", "layout"), "Original");
      assert.equal(f.closes(), 0);
      assert.equal(
        f.renderer.screen.queryFocused(),
        sidebarInvoker,
        closeDetail("outer Escape final focus", sidebarInvoker),
      );
      // The whole-profile summary lives under General in the Settings shell.
      await f.section("general");
      const summary = f.renderer.screen.captureText();
      for (const section of ["name", "instructions", "appearance"])
        assert.ok(summary.includes(section), summary);
    } finally {
      f.dispose();
    }
  }
});

void test("sidebar whole profile actions serialize queued edits and never reopen completed drafts", async (context) => {
  for (const viewport of viewports) {
    let rawNameCalls = 0;
    let observeAdmission = noop;
    let release: (() => void) | undefined;
    let entered: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = fixture(
      (peer) => ({
        ...peer,
        async updateDraftName(profileId, name) {
          const update = peer.updateDraftName?.bind(peer);
          assert.ok(update);
          rawNameCalls++;
          entered?.();
          await gate;
          return update(profileId, name);
        },
      }),
      viewport,
      () => {
        let resolveRoute: ((handled: boolean) => void) | undefined;
        const route = new Promise<boolean>((resolve) => {
          resolveRoute = resolve;
        });
        const resolve = resolveRoute;
        assert.ok(resolve);
        // Observe accepted controller input before its queued peer request, not before event delivery.
        queueMicrotask(() => {
          resolve(false);
          queueMicrotask(() => observeAdmission());
        });
        return route;
      },
    );
    const admissionObserved = new Promise<void>((resolve, reject) => {
      observeAdmission = () => {
        observeAdmission = noop;
        try {
          assert.equal(rawNameCalls, 0);
          void f.editor.save();
          void f.editor.discard();
          resolve();
        } catch (error) {
          reject(error);
        }
      };
    });
    try {
      await f.renderer.user.idle();
      await f.section("general");
      await f.waitForEditor(
        () =>
          f.renderer.screen.queryByRole("textbox", { name: "Profile name" })?.node?.state
            .disabled === false,
        "Profile name becomes editable",
      );
      await f.renderer.user.clickTarget(
        f.renderer.screen.getByRole("textbox", { name: "Profile name" }),
      );
      await f.renderer.user.keyboard({ key: "End" });
      const filling = f.renderer.user.type(" queued");
      let inputSettled = false;
      const inputDescription = `${viewport.columns}x${viewport.rows}: queued-name native input`;
      context.after(async () => {
        if (inputSettled) return;
        const result = await filling;
        inputSettled = true;
        assert.ok(
          result.ok,
          `${inputDescription} after fixture disposal: ${result.ok ? "" : JSON.stringify(result.error)}`,
        );
      });
      async function awaitInputGate(observerGate: Promise<void>, phase: string) {
        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            observerGate,
            filling.then(
              (result) => {
                assert.ok(
                  result.ok,
                  `${inputDescription}: ${phase}: ${result.ok ? "" : JSON.stringify(result.error)}`,
                );
                return observerGate;
              },
              (error: unknown) => {
                throw new Error(`${inputDescription}: ${phase}: input rejected`, { cause: error });
              },
            ),
            new Promise<never>((_resolve, reject) => {
              deadline = setTimeout(
                () =>
                  reject(
                    new Error(
                      `${inputDescription}: ${phase} handshake timed out; input is not cancelled\n${f.renderer.screen.captureText()}`,
                    ),
                  ),
                1_000,
              );
            }),
          ]);
        } finally {
          if (deadline !== undefined) clearTimeout(deadline);
        }
      }
      await awaitInputGate(admissionObserved, "synchronous before-peer admission");
      await awaitInputGate(started, "queued name peer entry");
      await f.editor.save();
      await f.editor.discard();
      assert.ok(f.catalog.getDraft("editor", "layout"));
      const theme = f.editor.toggleTheme();
      release?.();
      const inputResult = await filling;
      inputSettled = true;
      assert.ok(
        inputResult.ok,
        `${inputDescription}: ${inputResult.ok ? "" : JSON.stringify(inputResult.error)}`,
      );
      await theme;
      await f.renderer.user.idle();
      assert.ok(f.catalog.getDraft("editor", "layout"));
      assert.equal(f.catalog.getDraftName("observer", "layout"), "Original");
      await f.editor.save();
      await f.renderer.user.idle();
      assert.equal(f.catalog.getDraftName("observer", "layout"), "Original queued");
      assert.equal(
        f.catalog.resolve("observer", "layout").sections.appearance.values["theme"],
        "dark",
      );
      assert.equal(f.catalog.getDraft("editor", "layout"), undefined);
      assert.equal(f.closes(), 0);
      assert.equal(f.editor.appearancePreview()?.theme, "dark");
      assert.equal(f.editor.appearancePreview()?.settings.spacing, "compact");
      await f.click("Open profile editor");
      await f.controls("Show instructions controls", "general");
      await f.fill(
        "Profile instructions",
        "Instructions to discard",
        "before non-close Discard ALL after explicit entry",
      );
      const savedSkills = f.catalog.resolve("observer", "layout").sections.skills.values;
      if (viewport.columns === 80 && viewport.rows === 24) {
        await f.fill(
          "Instructions follow source ID",
          "other",
          "compact Instructions source reachability",
        );
        await f.controls("Show Skills controls", "tools");
        await f.fill(
          "Profile selected Skill IDs (JSON array)",
          '["compact-skill"]',
          "compact Skills selection reachability",
        );
        await f.fill("Skills follow source ID", "other", "compact Skills source reachability");
        await f.waitForEditor(
          () =>
            f.peer.getProfileEditorState?.("layout")?.changedSections.includes("skills") === true,
          "80x24: accepted Skills draft before section return",
        );
        assert.deepEqual(
          f.catalog.resolve("editor", "layout").sections.skills.values["selectedSkillIds"],
          ["compact-skill"],
        );
        await f.controls("Show instructions controls", "general");
        const instructionsFrame = f.renderer.screen.captureText();
        assert.ok(instructionsFrame.includes("Instructions to discard"), instructionsFrame);
        assert.ok(instructionsFrame.includes("other"), instructionsFrame);
        assert.equal(
          f.catalog.resolve("editor", "layout").sections.instructions.values["text"],
          "Instructions to discard",
        );
        await f.controls("Show Skills controls", "tools");
        const skillsFrame = f.renderer.screen.captureText();
        assert.ok(skillsFrame.includes("compact-skill"), skillsFrame);
        assert.ok(skillsFrame.includes("other"), skillsFrame);
        assert.notDeepEqual(
          f.catalog.resolve("editor", "layout").sections.skills.values,
          savedSkills,
        );
        await f.controls("Show instructions controls", "general");
        assert.equal(f.catalog.getDraftName("editor", "layout"), "Original queued");
        assert.equal(f.catalog.getDraftName("observer", "layout"), "Original queued");
      }
      await f.editor.toggleTheme();
      await f.renderer.user.idle();
      await f.fill("Profile name", "");
      await f.editor.save();
      assert.ok(f.catalog.getDraft("editor", "layout"));
      await f.editor.discard();
      await f.renderer.user.idle();
      assert.equal(f.catalog.getDraft("editor", "layout"), undefined);
      assert.equal(f.catalog.getDraftName("observer", "layout"), "Original queued");
      assert.deepEqual(f.catalog.resolve("editor", "layout").sections.skills.values, savedSkills);
      const completed = f.renderer.screen.captureText();
      assert.ok(completed.includes("Profile: Original queued"), completed);
      assert.ok(completed.includes("Original instructions"), completed);
      assert.equal(completed.includes("Instructions to discard"), false);
      assert.equal(f.editor.appearancePreview()?.theme, "dark");
      assert.equal(f.editor.appearancePreview()?.settings.contrast, "high");
      assert.equal(f.catalog.getDraft("editor", "layout"), undefined);
      for (const operation of ["save", "discard"] as const) {
        const closing = fixture(undefined, viewport);
        try {
          await closing.renderer.user.idle();
          await closing.fill("Profile name", `${operation} close`);
          await closing.editor.toggleTheme();
          await closing.renderer.user.idle();
          closing.editor.requestClose();
          const actionLabel =
            operation === "save"
              ? "Save ALL profile changes and close"
              : "Discard ALL profile changes and close";
          const closeContext = `${viewport.columns}x${viewport.rows}: ${operation} and close`;
          await closing.waitForEditor(
            () =>
              Boolean(
                closing.renderer.screen.queryByRole("dialog", {
                  name: "Unsaved profile changes",
                }) &&
                closing.renderer.screen.queryByRole("button", { name: actionLabel })?.node?.state
                  .disabled === false,
              ),
            `${closeContext}: prompt and enabled action`,
          );
          await closing.click(actionLabel);
          await closing.waitForEditor(
            () => closing.closes() === 1,
            `${closeContext}: close callback`,
          );
          assert.equal(closing.catalog.getDraft("editor", "layout"), undefined, closeContext);
          assert.equal(
            closing.catalog.getDraftName("observer", "layout"),
            operation === "save" ? "save close" : "Original",
            closeContext,
          );
          assert.equal(closing.closes(), 1, closeContext);
          assert.equal(
            closing.closedAppearance()?.theme,
            operation === "save" ? "dark" : "light",
            closeContext,
          );
          assert.equal(closing.closedAppearance()?.settings.spacing, "compact", closeContext);
          assert.equal(closing.closedAppearance()?.settings.contrast, "high", closeContext);
        } finally {
          closing.dispose();
        }
      }
    } finally {
      observeAdmission = noop;
      release?.();
      f.dispose();
    }
  }
});

void test("sidebar keyboard pointer and stale profile outcomes remain generation fenced", async (context) => {
  for (const viewport of viewports) {
    let fail = false;
    let failEntries = 0;
    let failedRequest: Parameters<NonNullable<ProfileEditorPeer["setSidebarLayout"]>> | undefined;
    let sidebarCalls = 0;
    let readbacks = 0;
    let replace = false;
    let holdName = false;
    let releaseName = noop;
    let nameEntered = noop;
    const nameStarted = new Promise<void>((resolve) => {
      nameEntered = resolve;
    });
    const nameGate = new Promise<void>((resolve) => {
      releaseName = resolve;
    });
    const f = fixture(
      (peer) => ({
        ...peer,
        async openProfileEditor(...args) {
          readbacks++;
          const open = peer.openProfileEditor?.bind(peer);
          assert.ok(open);
          return open(...args);
        },
        async updateDraftName(profileId, name) {
          const update = peer.updateDraftName?.bind(peer);
          assert.ok(update);
          const result = await update(profileId, name);
          if (holdName) {
            nameEntered();
            await nameGate;
          }
          return result;
        },
        async setSidebarLayout(...args) {
          sidebarCalls++;
          if (fail) {
            failEntries++;
            failedRequest = args;
            throw new Error("transport outcome unknown");
          }
          if (replace) {
            await peer.discardDraft(args[0]);
            peer.openDraft(args[0]);
          }
          const set = peer.setSidebarLayout;
          assert.ok(set);
          return set(...args);
        },
      }),
      viewport,
    );
    try {
      await f.renderer.user.idle();
      await f.section("layout");
      await f.waitForEditor(() => {
        const target = f.renderer.screen.queryByRole("button", { name: "Sidebar layout" });
        return target?.node?.state.disabled === false && f.mounted("profile.sidebar.open");
      }, "initial guarded editor ready before sidebar interaction");
      await f.click("Sidebar layout");
      await f.click("Runtime context");
      await f.rowKey("ArrowDown", "profile.sidebar.navigate");
      await f.rowKey("ArrowUp", "profile.sidebar.navigate");
      const afterSpace = await f.rowKey("Space", "profile.sidebar.visible");
      assert.ok(afterSpace?.sidebar.status === "ready");
      assert.equal(
        afterSpace.sidebar.value?.modules[0]?.visible,
        false,
        `${viewport.columns}x${viewport.rows}: visibility immediately after Space`,
      );
      const afterEnter = await f.rowKey("Enter", "profile.sidebar.expanded");
      assert.ok(afterEnter?.sidebar.status === "ready");
      assert.equal(
        afterEnter.sidebar.value?.modules[0]?.expanded,
        false,
        `${viewport.columns}x${viewport.rows}: expansion immediately after Enter`,
      );
      assert.equal(
        afterEnter.sidebar.value?.modules[0]?.visible,
        false,
        `${viewport.columns}x${viewport.rows}: Enter must not reverse visibility`,
      );
      const before = f.peer.getProfileEditorState?.("layout");
      assert.ok(before?.guard && before.sidebar.status === "ready");
      assert.equal(before.sidebar.value?.modules[0]?.visible, false);
      assert.equal(before.sidebar.value?.modules[0]?.expanded, false);
      await f.rowKey("Menu", "profile.sidebar.menu");
      assert.ok(f.renderer.screen.getByRole("dialog", { name: "Runtime context menu" }));
      await f.click("Close module menu");
      await f.rowKey("F10", "profile.sidebar.menu", ["shift"]);
      assert.ok(f.renderer.screen.getByRole("dialog", { name: "Runtime context menu" }));
      await f.click("Close module menu");
      const row = f.renderer.screen.getByRole("button", { name: "Runtime context" });
      f.renderer.screen.assertFocus(row.nodeId);
      const beforeSecondary = f.captureDispatch(
        row.nodeId,
        "pointer",
        "secondary row menu",
        "profile.sidebar.menu",
      );
      const secondary = await f.renderer.user.clickTarget(row, { button: "secondary" });
      assert.ok(secondary.ok);
      f.assertDispatch(secondary.value, beforeSecondary);
      await f.renderer.user.idle();
      assert.ok(f.renderer.screen.getByRole("dialog", { name: "Runtime context menu" }));
      fail = true;
      const readsBeforeFailure = readbacks;
      const callsBeforeFailure = sidebarCalls;
      const unknownAttempt = await f.click("Move right");
      const unknownFrame = f.renderer.screen.captureText();
      const unknownDetail =
        JSON.stringify(
          {
            viewport,
            failEntries,
            failedRequest,
            unknownAttempt,
            state: f.peer.getProfileEditorState?.("layout"),
            readbackControl: f.renderer.screen.queryByRole("button", { name: "Read back draft" })
              ?.node?.state,
          },
          (_key, item: unknown) => (typeof item === "bigint" ? String(item) : item),
        ) + `\n${unknownFrame}`;
      assert.equal(failEntries, 1, unknownDetail);
      assert.equal(sidebarCalls, callsBeforeFailure + 1, unknownDetail);
      assert.equal(readbacks, readsBeforeFailure, unknownDetail);
      assert.ok(unknownFrame.includes("outcome unknown"), unknownDetail);
      assert.ok(
        unknownFrame.includes("readback") && unknownFrame.includes("required"),
        unknownDetail,
      );
      assert.equal(
        f.renderer.screen.getByRole("button", { name: "Move right" }).node?.state.disabled,
        true,
        unknownDetail,
      );
      const unknownGuard = f.peer.getProfileEditorState?.("layout")?.guard;
      await f.editor.save();
      await f.editor.discard();
      assert.deepEqual(
        f.peer.getProfileEditorState?.("layout")?.guard,
        unknownGuard,
        unknownDetail,
      );
      await f.click("Close module menu");
      await f.click("Close sidebar layout");
      fail = false;
      assert.equal(
        f.renderer.screen.getByRole("button", { name: "Read back draft" }).node?.state.disabled,
        false,
        unknownDetail,
      );
      await f.click("Read back draft");
      assert.equal(readbacks, readsBeforeFailure + 1, unknownDetail);
      assert.equal(sidebarCalls, callsBeforeFailure + 1, unknownDetail);
      await f.click("Sidebar layout");
      await f.click("Runtime context menu");
      replace = true;
      await f.click("Move right");
      assert.ok(f.renderer.screen.captureText().includes("draft-replaced"));
      const replacementGuard = f.peer.getProfileEditorState?.("layout")?.guard;
      assert.ok(replacementGuard);
      assert.notEqual(replacementGuard.lifetime, before.guard.lifetime);
      await f.editor.save();
      await f.editor.discard();
      assert.deepEqual(f.peer.getProfileEditorState?.("layout")?.guard, replacementGuard);
      await f.click("Close module menu");
      await f.click("Close sidebar layout");
      await f.click("Read back draft");
      assert.deepEqual(f.peer.getProfileEditorState?.("layout")?.guard, replacementGuard);
      replace = false;
      await f.click("Open profile editor");
      await f.click("Sidebar layout");
      await f.click("Runtime context menu");
      await f.click("Move right");
      const permitted = f.peer.getProfileEditorState?.("layout")?.sidebar;
      assert.ok(permitted?.status === "ready");
      assert.equal(permitted.value?.modules[0]?.side, "right");
      await f.click("Close module menu");
      await f.click("Close sidebar layout");
      holdName = true;
      await f.section("general");
      await f.renderer.user.clickTarget(
        f.renderer.screen.getByRole("textbox", { name: "Profile name" }),
      );
      const lateInput = f.renderer.user.type(" late");
      let inputSettled = false;
      const inputDescription = `${viewport.columns}x${viewport.rows}: old-profile late-name native input`;
      context.after(async () => {
        if (inputSettled) return;
        const result = await lateInput;
        inputSettled = true;
        assert.ok(
          result.ok,
          `${inputDescription} after fixture disposal: ${result.ok ? "" : JSON.stringify(result.error)}`,
        );
      });
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          nameStarted,
          lateInput.then(
            (result) => {
              assert.ok(
                result.ok,
                `${inputDescription}: ${result.ok ? "" : JSON.stringify(result.error)}`,
              );
              return nameStarted;
            },
            (error: unknown) => {
              throw new Error(`${inputDescription}: input rejected`, { cause: error });
            },
          ),
          new Promise<never>((_resolve, reject) => {
            deadline = setTimeout(
              () =>
                reject(
                  new Error(
                    `${inputDescription}: name peer entry handshake timed out; input is not cancelled\n${f.renderer.screen.captureText()}`,
                  ),
                ),
              1_000,
            );
          }),
        ]);
      } finally {
        if (deadline !== undefined) clearTimeout(deadline);
      }
      const stale = f.delivered.get("profile.sidebar.visible");
      assert.ok(stale);
      f.editor.updateSelectedProfile({ id: "other", label: "Other" });
      releaseName();
      const inputResult = await lateInput;
      inputSettled = true;
      assert.ok(
        inputResult.ok,
        `${inputDescription}: ${inputResult.ok ? "" : JSON.stringify(inputResult.error)}`,
      );
      await f.renderer.user.idle();
      const nextGuard = f.peer.getProfileEditorState?.("other")?.guard;
      const focus = f.renderer.screen.queryFocused();
      await dispatchRefused(
        () => stale.action(stale.input),
        () => [
          f.peer.getProfileEditorState?.("other")?.guard,
          f.catalog.getDraftName("editor", "other"),
          f.catalog.getDraftName("editor", "layout"),
        ],
      );
      assert.deepEqual(f.peer.getProfileEditorState?.("other")?.guard, nextGuard);
      assert.equal(f.peer.getProfileEditorState?.("other")?.nameChanged, false);
      assert.equal(f.catalog.getDraftName("editor", "other"), "Other");
      assert.ok(f.catalog.getDraftName("editor", "layout")?.includes("late"));
      assert.equal(
        f.catalog.resolve("editor", "other").sections.appearance.values["theme"],
        "light",
      );
      assert.ok(f.renderer.screen.captureText().includes("ALL profile changes: none"));
      assert.equal(
        Boolean(f.renderer.screen.queryByRole("dialog", { name: "Sidebar layout" })),
        false,
      );
      await f.renderer.user.idle();
      assert.equal(f.renderer.screen.queryFocused(), focus);
    } finally {
      releaseName();
      f.dispose();
    }
  }
});

void test("workspace rail keyboard and pointer edits survive Save Discard and reopen", async () => {
  const f = fixture();
  async function activate(name: string) {
    const target = f.renderer.screen.getByRole("button", { name });
    for (
      let remaining = f.renderer.output.interaction.commandTargets.length + 1;
      f.renderer.screen.queryFocused() !== target.nodeId && remaining > 0;
      remaining--
    ) {
      assert.ok((await f.renderer.user.keyboard({ key: "Tab" })).ok);
    }
    f.renderer.screen.assertFocus(target.nodeId);
    const result = await f.renderer.user.keyboard({ key: "Enter" });
    assert.ok(result.ok);
    assert.equal(result.value.handled, true);
    assert.equal(result.value.route, "keyboard");
    await f.renderer.user.idle();
  }
  const rails = () => {
    const sidebar = f.peer.getProfileEditorState?.("layout")?.sidebar;
    assert.ok(sidebar?.status === "ready");
    return sidebar.value?.rails;
  };
  try {
    await f.renderer.user.idle();
    await f.section("layout");
    await f.waitForEditor(() => f.mounted("profile.sidebar.open"), "guarded sidebar ready");
    await f.click("Sidebar layout");
    await f.click("Workspace rails");
    for (const side of ["left", "right"] as const) {
      if (side === "right") await f.click("Edit right rail");
      await activate(`Collapse ${side} rail`);
      assert.equal(rails()?.[side].collapsed, true);
      await activate(`Restore ${side} rail`);
      assert.equal(rails()?.[side].collapsed, false);
      await activate(`Wider ${side} rail`);
      assert.equal(rails()?.[side].width, RAIL_DEFAULT_WIDTH[side] + 1);
      await f.click(`Wider ${side} rail`);
      assert.equal(rails()?.[side].width, RAIL_DEFAULT_WIDTH[side] + 2);
      await f.click(`Narrower ${side} rail`);
      assert.equal(rails()?.[side].width, RAIL_DEFAULT_WIDTH[side] + 1);
      await f.click(`Collapse ${side} rail`);
      assert.equal(rails()?.[side].collapsed, true);
      await f.click(`Restore ${side} rail`);
      assert.equal(rails()?.[side].collapsed, false);
    }
    await f.click("Collapse right rail");
    await f.click("Wider right rail");
    const saved = rails();
    await f.click("Close workspace rails");
    await f.click("Close sidebar layout");
    await f.click("Save ALL profile changes");
    await f.click("Open profile editor");
    assert.deepEqual(rails(), saved);
    await f.click("Sidebar layout");
    await f.click("Workspace rails");
    await f.click("Restore right rail");
    await f.click("Narrower right rail");
    await f.click("Edit left rail");
    await f.click("Collapse left rail");
    await f.click("Narrower left rail");
    assert.notDeepEqual(rails(), saved);
    await f.click("Close workspace rails");
    await f.click("Close sidebar layout");
    await f.click("Discard ALL profile changes");
    await f.click("Open profile editor");
    assert.deepEqual(rails(), saved);
  } finally {
    f.dispose();
  }
});

void test("sidebar reset recovers saved inputs without losing original instructions", async () => {
  for (const kind of ["invalid", "normal"] as const) {
    const f = fixture(undefined, viewports[0], undefined, kind);
    try {
      await f.renderer.user.idle();
      await f.section("layout");
      await f.waitForEditor(() => f.mounted("profile.sidebar.open"), "saved sidebar ready");
      assert.equal(
        f.peer.getProfileEditorState?.("layout")?.sidebar.status,
        kind === "invalid" ? "invalid" : "ready",
      );
      await f.click("Sidebar layout");
      if (kind === "normal") await f.click("Runtime context menu");
      await f.click("Reset private layout override");
      if (kind === "normal") await f.click("Close module menu");
      await f.click("Close sidebar layout");
      await f.section("general");
      assert.equal(
        f.renderer.screen.getByRole("textbox", { name: "Profile name" }).node?.value,
        "Saved recovery name",
      );
      await f.controls("Show Skills controls", "tools");
      assert.equal(
        f.renderer.screen.getByRole("textbox", { name: "Profile selected Skill IDs (JSON array)" })
          .node?.value,
        '["saved-skill"]',
      );
      await f.controls("Show appearance controls", "appearance");
      // Saved custom colours match no preset card in the Settings shell, so read the theme from the draft there.
      const darkSwitch = f.renderer.screen.queryByRole("switch", { name: "Dark appearance" });
      assert.equal(
        darkSwitch
          ? darkSwitch.node?.state.checked
          : f.catalog.resolve("editor", "layout").sections.appearance.values["theme"] === "dark",
        true,
      );
      // Only the compact editor shows the follow source input.
      const followSource = f.renderer.screen.queryByRole("textbox", {
        name: "Appearance follow source ID",
      });
      if (followSource) assert.equal(followSource.node?.value, "");
      await f.controls("Show instructions controls", "general");
      const input = f.renderer.screen.getByRole("textbox", { name: "Profile instructions" });
      assert.equal(input.node?.value, "Saved recovery instructions");
      assert.ok((await f.renderer.user.clickTarget(input)).ok);
      assert.ok((await f.renderer.user.keyboard({ key: "End" })).ok);
      assert.ok((await f.renderer.user.type(" appended")).ok);
      await f.renderer.user.idle();
      await f.click("Save ALL profile changes");
      const saved = f.catalog.resolve("observer", "layout");
      assert.equal(
        saved.sections.instructions.values["text"],
        "Saved recovery instructions appended",
      );
      assert.deepEqual(saved.sections.skills.values["selectedSkillIds"], ["saved-skill"]);
      assert.equal(saved.sections.appearance.values["contrast"], "high");
      assert.equal(saved.sections.appearance.values["spacing"], "compact");
      assert.equal(
        JSON.stringify(saved.sections.appearance.values["colors"]),
        '{"coral":"#123456"}',
      );
      assert.equal(f.catalog.getDraftName("observer", "layout"), "Saved recovery name");
      await f.click("Open profile editor");
      assert.equal(
        f.renderer.screen.getByRole("textbox", { name: "Profile instructions" }).node?.value,
        "Saved recovery instructions appended",
      );
    } finally {
      f.dispose();
    }
  }
});

void test("a rail command retained from profile A is refused after retargeting to B on Layout", async () => {
  const f = fixture(undefined, { columns: 120, rows: 48 } as unknown as (typeof viewports)[0]);
  const rails = (profileId: string) => {
    const sidebar = f.peer.getProfileEditorState?.(profileId)?.sidebar;
    assert.ok(sidebar?.status === "ready");
    return structuredClone(sidebar.value?.rails);
  };
  try {
    await f.renderer.user.idle();
    assert.ok(
      (await f.renderer.user.clickTarget(f.renderer.screen.getByRole("button", { name: "Layout" })))
        .ok,
    );
    await f.renderer.user.idle();
    await f.waitForEditor(
      () => f.mounted("profile.sidebar.rail.left.wider"),
      "Layout page rail controls ready",
    );
    assert.ok(
      (
        await f.renderer.user.clickTarget(
          f.renderer.screen.getByRole("button", { name: "Wider left rail" }),
        )
      ).ok,
    );
    await f.renderer.user.idle();
    const key = [...f.delivered.keys()].find((id) =>
      id.includes("profile.sidebar.rail.left.wider"),
    );
    assert.ok(key, "the Layout page offered a rail command");
    const stale = f.delivered.get(key);
    assert.ok(stale);

    f.editor.updateSelectedProfile({ id: "other", label: "Other" });
    assert.equal(f.editor.profileId, "other");
    await f.renderer.user.idle();
    // The Layout page stays selected for the retargeted profile.
    await f.waitForEditor(
      () => f.mounted("profile.sidebar.rail.left.wider"),
      "Layout page rail controls ready for the new profile",
    );
    const before = [rails("layout"), rails("other")];
    await dispatchRefused(
      () => stale.action(stale.input),
      () => [rails("layout"), rails("other"), f.catalog.hasUnsavedChanges("editor", "other")],
    );
    assert.deepEqual([rails("layout"), rails("other")], before);
    // Positive control: the freshly mounted control still edits the new profile.
    assert.ok(
      (
        await f.renderer.user.clickTarget(
          f.renderer.screen.getByRole("button", { name: "Wider left rail" }),
        )
      ).ok,
    );
    await f.renderer.user.idle();
    assert.notDeepEqual(rails("other"), before[1]);
    assert.deepEqual(rails("layout"), before[0]);
  } finally {
    f.dispose();
  }
});

void test("a rail command dispatched after leaving the Settings Layout page is refused", async () => {
  // The reference Settings shell needs 100 columns and 42 rows.
  const f = fixture(undefined, { columns: 120, rows: 48 } as unknown as (typeof viewports)[0]);
  const rails = () => {
    const sidebar = f.peer.getProfileEditorState?.("layout")?.sidebar;
    assert.ok(sidebar?.status === "ready");
    return structuredClone(sidebar.value?.rails);
  };
  try {
    await f.renderer.user.idle();
    const open = async (name: string) => {
      assert.ok(
        (await f.renderer.user.clickTarget(f.renderer.screen.getByRole("button", { name }))).ok,
      );
      await f.renderer.user.idle();
    };
    await open("Layout");
    await f.waitForEditor(
      () => f.mounted("profile.sidebar.rail.left.wider"),
      "Layout page rail controls ready",
    );
    await open("Wider left rail");
    const widened = rails();
    assert.equal(widened?.left.width, RAIL_DEFAULT_WIDTH.left + 1);
    const key = [...f.delivered.keys()].find((id) =>
      id.includes("profile.sidebar.rail.left.wider"),
    );
    assert.ok(key, "the Layout page delivered a rail command");
    const stale = f.delivered.get(key);
    assert.ok(stale);
    await open("Appearance");
    assert.equal(f.renderer.screen.queryByRole("button", { name: "Wider left rail" }), null);
    await dispatchRefused(
      () => stale.action(stale.input),
      () => [rails(), f.catalog.hasUnsavedChanges("editor", "layout")],
    );
    assert.deepEqual(rails(), widened);
    assert.equal(
      f.catalog.resolve("observer", "layout").sections.appearance.values["contrast"],
      "high",
    );
  } finally {
    f.dispose();
  }
});

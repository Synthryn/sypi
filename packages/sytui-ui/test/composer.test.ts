import { describe, expect, it } from "vitest";

import { cellWidth } from "@sytui/core";
import {
  createActionRegistry,
  renderElement,
  type RenderedElement,
  type UIElement,
} from "@sytui/jsx";
import { Composer, type ComposerTool, type ComposerStatus } from "../src/index.ts";
import { nodeForCommand, projectUi, requireRender } from "./helpers.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;
const ROWS = 20;

function renderAt(element: UIElement, columns: number): RenderedElement {
  return requireRender(
    renderElement(element, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns, rows: ROWS },
    }),
  );
}

function textOf(element: UIElement): string {
  const text = typeof element.props.text === "string" ? element.props.text : "";
  return text + element.children.map(textOf).join("");
}

function requireText(value: unknown): string {
  expect(typeof value).toBe("string");
  return String(value);
}

function bounded(rendered: RenderedElement, columns: number): void {
  expect(rendered.cellFrame.columns).toBe(columns);
  expect(rendered.cellFrame.rows).toBe(ROWS);
  expect(rendered.cellFrame.cells).toHaveLength(columns * ROWS);
  for (const placement of rendered.result.layout.placements) {
    const clipped = placement.clippedRect ?? { x: 0, y: 0, width: 0, height: 0 };
    expect(clipped.x).toBeGreaterThanOrEqual(0);
    expect(clipped.y).toBeGreaterThanOrEqual(0);
    expect(clipped.x + clipped.width).toBeLessThanOrEqual(columns);
    expect(clipped.y + clipped.height).toBeLessThanOrEqual(ROWS);
  }
}

function buttonNodeForCommand(scene: ReturnType<typeof projectUi>, commandId: string) {
  const node = scene.nodes.find(
    (candidate) =>
      candidate.semantics?.role === "button" &&
      candidate.bindings.some((binding) => binding.commandId === commandId),
  );
  if (node === undefined) throw new Error(`missing button ${commandId}`);
  return node;
}

function editorNodeForComposer(scene: ReturnType<typeof projectUi>) {
  const node = scene.nodes.find((candidate) => candidate.semantics?.role === "textbox");
  if (node === undefined) throw new Error("missing composer editor");
  return node;
}

describe("@sytui/ui composer", () => {
  it("composes a controlled editor with paired submit and cancel actions", async () => {
    const composer = Composer({
      label: "assistant",
      value: "draft",
      submitCommandId: "message.send",
      cancelCommandId: "message.cancel",
    });
    const scene = projectUi(composer);
    const registry = createActionRegistry();
    const seen: string[] = [];
    expect(
      registry.register("message.send", () => {
        seen.push("send");
      }),
    ).toMatchObject({ ok: true });
    expect(
      registry.register("message.cancel", () => {
        seen.push("cancel");
      }),
    ).toMatchObject({
      ok: true,
    });

    const submit = buttonNodeForCommand(scene, "message.send");
    const cancel = buttonNodeForCommand(scene, "message.cancel");
    await expect(
      registry.dispatch(scene, submit.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "message.send" } });
    await expect(
      registry.dispatch(scene, submit.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "message.send" } });
    await expect(
      registry.dispatch(scene, cancel.id, { kind: "keyboard", key: "Escape" }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "message.cancel" } });
    await expect(
      registry.dispatch(scene, cancel.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "message.cancel" } });
    expect(seen).toEqual(["send", "send", "cancel", "cancel"]);
    expect(nodeForCommand(scene, "message.send").semantics).toMatchObject({
      role: "textbox",
    });
  });

  it("does not route editor scrolling to submission", async () => {
    const composer = Composer({
      submitCommandId: "message.send",
      cancelCommandId: "message.cancel",
    });
    const scene = projectUi(composer);
    const registry = createActionRegistry();
    const seen: string[] = [];
    expect(
      registry.register("message.send", () => {
        seen.push("send");
      }),
    ).toMatchObject({ ok: true });
    expect(
      registry.register("message.cancel", () => {
        seen.push("cancel");
      }),
    ).toMatchObject({
      ok: true,
    });

    const editor = editorNodeForComposer(scene);
    expect(composer.children[0]?.props).toMatchObject({
      bindings: [
        { commandId: "message.send", pointerRoutes: [] },
        { commandId: "message.cancel", pointerRoutes: [] },
      ],
    });
    await expect(
      registry.dispatch(scene, editor.id, {
        kind: "pointer",
        gesture: "scroll",
        button: null,
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-not-found" } });
    expect(seen).toEqual([]);
  });

  it("keeps cancel available while loading and exposes status plus tool state", async () => {
    const tools: readonly ComposerTool[] = [
      { id: "search", label: "search", status: "running", detail: "looking" },
      { id: "write", label: "write", status: "queued" },
      { id: "done", label: "done", status: "success" },
    ];
    const composer = Composer({
      label: "assistant",
      loading: true,
      status: "loading",
      statusMessage: "waiting for tools",
      tools,
    });

    expect(composer.props).toMatchObject({
      semantics: {
        role: "region",
        name: "assistant",
        state: { disabled: true, expanded: true },
        description: "loading; 3 tools",
      },
    });
    expect(composer.children[1]?.props).toMatchObject({
      semantics: { name: "assistant actions", value: "loading" },
    });
    const editor = composer.children[0];
    expect(editor.props).toMatchObject({
      semantics: { role: "textbox", state: { disabled: false } },
      style: { interaction: { disabled: false, focusable: true } },
      bindings: [
        { commandId: "composer.submit", disabled: true },
        { commandId: "composer.cancel", disabled: false },
      ],
    });
    const actions = composer.children[1];
    expect(actions?.children[0]?.props).toMatchObject({
      bindings: [{ commandId: "composer.submit", disabled: true }],
    });
    expect(actions?.children[1]?.props).toMatchObject({
      bindings: [
        {
          commandId: "composer.cancel",
          disabled: false,
          keyboardRoutes: [{ keys: ["Escape"] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });
    expect(composer.children[2]?.props).toMatchObject({
      semantics: { role: "status", live: "polite" },
    });
    expect(composer.children[3]?.props).toMatchObject({
      semantics: { role: "list", value: "3 tools" },
    });
    expect(textOf(composer)).toContain("[~] search running: looking");

    const scene = projectUi(composer);
    const registry = createActionRegistry();
    const seen: string[] = [];
    expect(
      registry.register("composer.submit", () => {
        seen.push("submit");
      }),
    ).toMatchObject({
      ok: true,
    });
    expect(
      registry.register("composer.cancel", () => {
        seen.push("cancel");
      }),
    ).toMatchObject({
      ok: true,
    });
    const editorNode = editorNodeForComposer(scene);
    expect(editorNode.style.interaction).toMatchObject({ disabled: false, focusable: true });
    const editorTarget = renderAt(composer, 80).interaction.targets.find(
      (target) => target.nodeId === BigInt(editorNode.id),
    );
    expect(editorTarget).toMatchObject({ disabled: false, focusable: true });
    const cancel = buttonNodeForCommand(scene, "composer.cancel");

    await expect(
      registry.dispatch(scene, editorNode.id, { kind: "keyboard", key: "Escape" }),
    ).resolves.toMatchObject({
      ok: true,
      value: { commandId: "composer.cancel", inputRoute: "keyboard" },
    });
    await expect(
      registry.dispatch(scene, cancel.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: { commandId: "composer.cancel", inputRoute: "pointer" },
    });
    expect(seen).toEqual(["cancel", "cancel"]);
  });

  it("reports errors as an assertive status and supports successful messages", () => {
    const error = Composer({ label: "assistant", error: "request failed" });
    expect(error.children[2]?.props).toMatchObject({
      semantics: {
        role: "status",
        name: "assistant error",
        value: "request failed",
        live: "assertive",
      },
    });

    const success = Composer({
      label: "assistant",
      status: "success" satisfies ComposerStatus,
      statusMessage: "sent",
    });
    expect(success.children[2]?.props).toMatchObject({
      semantics: { role: "status", name: "assistant status", value: "sent", live: "polite" },
    });
    expect(success.children[2]?.children[0]?.props).toMatchObject({ text: "sent" });
  });

  it.each(["界", "a\u0301", "👩‍💻", "क्ष", "กำ"])(
    "keeps %s tool rows cell-safe from 1 to 20 columns",
    (sample) => {
      for (let columns = 1; columns <= 20; columns += 1) {
        const composer = Composer({
          columns,
          tools: [
            {
              id: "unicode",
              label: `${sample} tool label`,
              status: "running",
              detail: `${sample} detail`,
            },
          ],
        });
        const tools = composer.children[2];
        const row = requireText(tools?.children[0]?.children[0]?.props.text);
        expect(cellWidth(row)).toBeLessThanOrEqual(columns);
      }
    },
  );

  it.each(VIEWPORTS)("keeps the composer bounded at %i columns", (columns) => {
    const rendered = renderAt(
      Composer({
        label: "a long assistant prompt",
        value: "a message with a long unbroken token that should clip safely",
        placeholder: "write a long request",
        columns,
        tools: [
          {
            id: "inspect",
            label: "inspect files",
            status: "running",
            detail: "a long detail that must not move the actions outside the viewport",
          },
        ],
        status: "loading",
      }),
      columns,
    );
    bounded(rendered, columns);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "textbox")).toBe(true);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "list")).toBe(true);
    expect(JSON.stringify(rendered.cellFrame)).not.toContain("\u001b[");
  });
});

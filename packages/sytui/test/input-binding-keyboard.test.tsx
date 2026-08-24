/** @jsxImportSource @sytui/jsx */

import { describe, expect, it } from "vitest";
import { TextInputController } from "@sytui/controllers";
import {
  createInputInteractionArtifactSnapshot,
  type InputInteractionArtifactSnapshot,
  type InputKeyEvent,
  type InputMouseEvent,
  type InputModifier,
} from "@sytui/host-node";
import { Fragment, renderElement, type UIElement } from "@sytui/jsx";
import { Markdown } from "@sytui/ui";

import { isSytuiError, type SytuiError } from "../src/errors.ts";
import {
  createActionInteractionOptions,
  type SytuiInputBinding,
  type SytuiTextInputController,
} from "../src/input-binding.ts";
import type { SytuiInputPointerMetadata } from "../src/input-pointer.ts";
import type { SytuiCommandInvocation, UIActionContext } from "../src/public-types.ts";

function artifactsFor(element: UIElement): InputInteractionArtifactSnapshot {
  const rendered = renderElement(element, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: 20, rows: 4 },
  });
  if (!rendered.ok) throw new Error(`render failed: ${rendered.error.code}`);
  return createInputInteractionArtifactSnapshot(rendered.value.result);
}

function key(value: string, modifiers: readonly InputModifier[] = []): InputKeyEvent {
  return { key: value, modifiers, routeGeneration: "1", type: "key" };
}

function mouse(
  action: InputMouseEvent["action"],
  column: number,
  row = 0,
  modifiers: readonly InputModifier[] = [],
): InputMouseEvent {
  return {
    action,
    button: "primary",
    column,
    delta: 0,
    modifiers,
    row,
    routeGeneration: "1",
    type: "mouse",
  };
}

function requireMouseHandler(
  options: ReturnType<typeof createActionInteractionOptions>,
): NonNullable<NonNullable<typeof options>["onMouse"]> {
  const handler = options?.onMouse;
  if (handler === undefined) throw new Error("input pointer bridge was not installed");
  return handler;
}

function pointerInvocation(
  nodeId: bigint,
  phase: SytuiInputPointerMetadata["phase"],
  column: number,
  modifiers: SytuiInputPointerMetadata["modifiers"] = [],
): SytuiCommandInvocation & Readonly<{ readonly pointer: SytuiInputPointerMetadata }> {
  return {
    actionId: null,
    arguments: {},
    button: "primary",
    commandId: "editor.focus",
    gesture: phase === "move" ? "drag" : "activate",
    inputRoute: "pointer",
    pointer: { phase, column, deltaColumn: 0, row: 0, deltaRow: 0, modifiers },
    targetId: nodeId,
  };
}

function emptyAccessibility(): InputInteractionArtifactSnapshot["accessibility"] {
  return {
    spec: { contractId: "accessibility", revision: "0.4" },
    sessionGeneration: "0",
    revision: "0",
    focusedNodeId: null,
    nodes: [],
    textualProjection: [],
    liveUpdates: [],
    fullResync: false,
  };
}

function emptyArtifacts(
  commandTargets: NonNullable<InputInteractionArtifactSnapshot["commandTargets"]>,
): InputInteractionArtifactSnapshot {
  return {
    accessibility: emptyAccessibility(),
    bindings: [],
    commandTargets,
    focusOrder: [],
    focusScopes: [],
    hitRegions: [],
    parents: [],
    sceneRevision: "0",
    sessionGeneration: "0",
    targets: [],
  };
}

function requireLinkCommandTarget(
  artifacts: InputInteractionArtifactSnapshot,
): NonNullable<InputInteractionArtifactSnapshot["commandTargets"]>[number] {
  const target = artifacts.commandTargets?.find(
    (entry) => entry.semanticCommandId === "markdown.open-link",
  );
  if (target === undefined) throw new Error("Markdown link command target missing");
  return target;
}

function bridge(
  binding: SytuiInputBinding,
  artifacts: InputInteractionArtifactSnapshot,
): NonNullable<NonNullable<ReturnType<typeof createActionInteractionOptions>>["onKey"]> {
  const options = createActionInteractionOptions(
    undefined,
    undefined,
    undefined,
    [binding],
    () => artifacts,
    () => binding.nodeId,
  );
  if (options?.onKey === undefined) throw new Error("input key bridge was not installed");
  return options.onKey;
}

type ActionCommandHandler = NonNullable<
  NonNullable<ReturnType<typeof createActionInteractionOptions>>["onCommandAsync"]
>;

function requireActionCommandHandler(
  options: ReturnType<typeof createActionInteractionOptions>,
): ActionCommandHandler {
  const handler = options?.onCommandAsync;
  if (handler === undefined) throw new Error("action bridge was not installed");
  return handler;
}

function requireAsyncKeyHandler(
  options: ReturnType<typeof createActionInteractionOptions>,
): NonNullable<NonNullable<ReturnType<typeof createActionInteractionOptions>>["onKeyAsync"]> {
  const handler = options?.onKeyAsync;
  if (handler === undefined) throw new Error("async input key bridge unavailable");
  return handler;
}

function requireAsyncTextHandler(
  options: ReturnType<typeof createActionInteractionOptions>,
): NonNullable<NonNullable<ReturnType<typeof createActionInteractionOptions>>["onTextAsync"]> {
  const handler = options?.onTextAsync;
  if (handler === undefined) throw new Error("async input text bridge unavailable");
  return handler;
}

function requirePasteHandler(
  options: ReturnType<typeof createActionInteractionOptions>,
): NonNullable<NonNullable<ReturnType<typeof createActionInteractionOptions>>["onPaste"]> {
  const handler = options?.onPaste;
  if (handler === undefined) throw new Error("input paste bridge unavailable");
  return handler;
}

function requireAsyncPasteHandler(
  options: ReturnType<typeof createActionInteractionOptions>,
): NonNullable<NonNullable<ReturnType<typeof createActionInteractionOptions>>["onPasteAsync"]> {
  const handler = options?.onPasteAsync;
  if (handler === undefined) throw new Error("async input paste bridge unavailable");
  return handler;
}

function requireSytuiError(value: unknown): SytuiError {
  if (!isSytuiError(value)) throw new Error("expected a public SyTUI error");
  return value;
}

function requireInputHandlers(
  options: ReturnType<typeof createActionInteractionOptions>,
): Readonly<{
  readonly onKey: NonNullable<NonNullable<typeof options>["onKey"]>;
  readonly onText: NonNullable<NonNullable<typeof options>["onText"]>;
}> {
  const onKey = options?.onKey;
  const onText = options?.onText;
  if (onKey === undefined) throw new Error("input keyboard bridge was not installed");
  if (onText === undefined) throw new Error("input text bridge was not installed");
  return { onKey, onText };
}

function structuralPasteController(commandIds: string[]): SytuiTextInputController {
  return {
    snapshot: { focused: true },
    dispatch: (input) => {
      if (input.kind === "command") {
        commandIds.push(input.commandId);
        return {
          ok: false as const,
          error: {
            code: "controller-invalid-input",
            operation: input.commandId,
            expected: ["text within maxLength"],
            received: [input.text ?? ""],
            remedy: "shorten the pasted text",
          },
        };
      }
      return { ok: true as const, value: undefined };
    },
  };
}

describe("public input keyboard bridge", () => {
  it("maps primary clicks to grapheme-safe carets and drag selections", () => {
    const controller = new TextInputController({
      value: "A😀B",
      viewport: { width: 20, height: 1 },
    });
    const artifacts = artifactsFor(
      <input
        id={20n}
        semantics={{ name: "pointer input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const options = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [{ nodeId: 20n, controller }],
      () => artifacts,
      () => 20n,
    );
    const onMouse = requireMouseHandler(options);

    expect(onMouse(mouse("press", 0))).toBe(true);
    expect(onMouse(mouse("move", 4))).toBe(true);
    expect(onMouse(mouse("release", 4))).toBe(true);
    expect(controller.snapshot).toMatchObject({
      cursor: "A😀B".length,
      selectionStart: 0,
      selectionEnd: "A😀B".length,
      selectedText: "A😀B",
    });

    expect(onMouse(mouse("press", 2))).toBe(true);
    expect(onMouse(mouse("release", 2))).toBe(true);
    expect(controller.snapshot.cursor).toBe("A😀".length);
    expect(controller.snapshot.selectionStart).toBe("A😀".length);
    expect(controller.snapshot.selectionEnd).toBe("A😀".length);

    expect(onMouse(mouse("press", 0))).toBe(true);
    expect(onMouse(mouse("move", 999))).toBe(true);
    expect(onMouse(mouse("release", 999))).toBe(true);
    expect(controller.snapshot.selectedText).toBe("A😀B");
  });

  it("supports shift-click extension and deterministic double-click word selection", () => {
    const controller = new TextInputController({
      value: "hello world",
      viewport: { width: 20, height: 1 },
    });
    const artifacts = artifactsFor(
      <input
        id={21n}
        semantics={{ name: "word pointer input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const options = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [{ nodeId: 21n, controller }],
      () => artifacts,
      () => 21n,
    );
    const onMouse = requireMouseHandler(options);

    expect(onMouse(mouse("press", 0))).toBe(true);
    expect(onMouse(mouse("release", 0))).toBe(true);
    expect(onMouse(mouse("press", 5, 0, ["shift"]))).toBe(true);
    expect(onMouse(mouse("release", 5, 0, ["shift"]))).toBe(true);
    expect(controller.snapshot.selectedText).toBe("hello");

    expect(onMouse(mouse("press", 1))).toBe(true);
    expect(onMouse(mouse("release", 1))).toBe(true);
    expect(onMouse(mouse("press", 1))).toBe(true);
    expect(onMouse(mouse("release", 1))).toBe(true);
    expect(controller.snapshot.selectedText).toBe("hello");
  });

  it("handles pointer command metadata without treating selection as submit", async () => {
    const controller = new TextInputController({
      value: "draft text",
      viewport: { width: 20, height: 1 },
    });
    const artifacts = artifactsFor(
      <input
        id={22n}
        semantics={{ name: "command pointer input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const options = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [{ nodeId: 22n, controller }],
      () => artifacts,
      () => 22n,
    );
    const onCommand = requireActionCommandHandler(options);

    await expect(onCommand(pointerInvocation(22n, "release", 0))).resolves.toBeUndefined();
    await expect(onCommand(pointerInvocation(22n, "move", 0))).resolves.toBeUndefined();
    await expect(onCommand(pointerInvocation(22n, "move", 5))).resolves.toBeUndefined();
    await expect(onCommand(pointerInvocation(22n, "release", 5))).resolves.toBeUndefined();
    expect(controller.snapshot.selectedText).toBe("draft");
  });

  it("uses the structural input.paste command for sync and async paste routes", async () => {
    const commandIds: string[] = [];
    const controller = structuralPasteController(commandIds);
    const artifacts = artifactsFor(
      <input
        id={15n}
        semantics={{ name: "paste input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const event = { routeGeneration: "1", text: "over-limit", type: "paste" as const };
    const syncOptions = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [{ nodeId: 15n, controller }],
      () => artifacts,
      () => 15n,
    );
    expect(requirePasteHandler(syncOptions)(event)).toBe(true);

    const asyncOptions = createActionInteractionOptions(
      { onPasteAsync: () => Promise.resolve(false) },
      undefined,
      undefined,
      [{ nodeId: 15n, controller }],
      () => artifacts,
      () => 15n,
    );
    await expect(requireAsyncPasteHandler(asyncOptions)(event)).resolves.toBe(true);
    expect(commandIds).toEqual(["input.paste", "input.paste"]);
  });

  it("preserves supported modifier chords and named editing keys", () => {
    const controller = new TextInputController({ value: "abcd" });
    const artifacts = artifactsFor(
      <input
        id={1n}
        semantics={{ name: "single-line input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value="abcd"
      />,
    );
    const onKey = bridge({ nodeId: 1n, controller }, artifacts);

    expect(onKey(key("a", ["ctrl"]))).toBe(true);
    expect(controller.snapshot.cursor).toBe(0);
    expect(onKey(key("f", ["ctrl", "shift"]))).toBe(true);
    expect(controller.snapshot.cursor).toBe(1);
    expect(onKey(key("left"))).toBe(true);
    expect(controller.snapshot.cursor).toBe(0);
    expect(onKey(key("up"))).toBe(true);
    expect(onKey(key("c", ["ctrl"]))).toBe(false);
  });

  it("routes vertical movement, word editing, and shift selection", () => {
    const controller = new TextInputController({ value: "one, two 😀three" });
    const artifacts = artifactsFor(
      <input
        id={9n}
        semantics={{ name: "editor input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const onKey = bridge({ nodeId: 9n, controller }, artifacts);

    expect(onKey(key("home"))).toBe(true);
    expect(onKey(key("right", ["alt"]))).toBe(true);
    expect(controller.snapshot.cursor).toBe(3);
    expect(onKey(key("right", ["alt"]))).toBe(true);
    expect(controller.snapshot.cursor).toBe(4);
    expect(onKey(key("end"))).toBe(true);
    expect(onKey(key("backspace", ["alt"]))).toBe(true);
    expect(controller.snapshot.value).toBe("one, two 😀");

    const selected = new TextInputController({ value: "A😀B" });
    const selectedArtifacts = artifactsFor(
      <input
        id={10n}
        semantics={{ name: "selection input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={selected.snapshot.value}
      />,
    );
    const selectKey = bridge({ nodeId: 10n, controller: selected }, selectedArtifacts);
    expect(selectKey(key("home"))).toBe(true);
    expect(selectKey(key("right", ["shift"]))).toBe(true);
    expect(selected.snapshot).toMatchObject({ selectionStart: 0, selectionEnd: 1 });
  });

  it("routes Ctrl and Cmd history shortcuts without duplicating associated text", () => {
    const controller = new TextInputController();
    const artifacts = artifactsFor(
      <input
        id={11n}
        semantics={{ name: "history input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const options = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [{ nodeId: 11n, controller }],
      () => artifacts,
      () => 11n,
    );
    const handlers = requireInputHandlers(options);

    expect(handlers.onKey(key("x"))).toBe(true);
    expect(controller.snapshot.value).toBe("x");
    expect(handlers.onKey(key("z", ["ctrl"]))).toBe(true);
    expect(controller.snapshot.value).toBe("");
    expect(handlers.onKey(key("z", ["meta", "shift"]))).toBe(true);
    expect(controller.snapshot.value).toBe("x");

    const associated = { ...key("e"), text: "e\u0301" };
    expect(handlers.onKey(associated)).toBe(false);
    expect(
      handlers.onText({
        routeGeneration: "1",
        sourceKeyEvent: associated,
        text: "e\u0301",
        type: "text",
      }),
    ).toBe(true);
    expect(controller.snapshot.value).toBe("xe\u0301");
  });

  it("requires an accepted clipboard write before routing copy or cut", () => {
    const controller = new TextInputController({ value: "A😀B" });
    expect(controller.setSelection(1, "A😀".length)).toMatchObject({ ok: true });
    const copied: string[] = [];
    let acceptCut = false;
    const artifacts = artifactsFor(
      <input
        id={13n}
        semantics={{ name: "clipboard input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const onKey = bridge(
      {
        nodeId: 13n,
        controller,
        clipboard: {
          copy: (text) => {
            copied.push(text);
            return true;
          },
          cut: (text) => {
            copied.push(`cut:${text}`);
            return acceptCut;
          },
        },
      },
      artifacts,
    );

    expect(onKey(key("c", ["ctrl"]))).toBe(true);
    expect(copied).toEqual(["😀"]);
    expect(controller.snapshot).toMatchObject({ value: "A😀B", selectedText: "😀" });

    expect(onKey(key("x", ["ctrl"]))).toBe(false);
    expect(controller.snapshot).toMatchObject({ value: "A😀B", selectedText: "😀" });

    acceptCut = true;
    expect(onKey(key("x", ["ctrl"]))).toBe(true);
    expect(copied).toEqual(["😀", "cut:😀", "cut:😀"]);
    expect(controller.snapshot).toMatchObject({ value: "AB", selectedText: "" });
  });

  it("does not overwrite the clipboard for a copy with no selection", () => {
    const controller = new TextInputController({ value: "unchanged" });
    const copied: string[] = [];
    const artifacts = artifactsFor(
      <input
        id={16n}
        semantics={{ name: "empty selection input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const onKey = bridge(
      {
        nodeId: 16n,
        controller,
        clipboard: { copy: (text) => (copied.push(text), true) },
      },
      artifacts,
    );

    expect(onKey(key("c", ["ctrl"]))).toBe(true);
    expect(copied).toEqual([]);
    expect(controller.snapshot.value).toBe("unchanged");
  });

  it("consumes a cut with no selection without invoking the clipboard writer", () => {
    const controller = new TextInputController({ value: "unchanged" });
    let writes = 0;
    const artifacts = artifactsFor(
      <input
        id={18n}
        semantics={{ name: "empty cut input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const onKey = bridge(
      {
        nodeId: 18n,
        controller,
        clipboard: { cut: () => ((writes += 1), true) },
      },
      artifacts,
    );

    expect(onKey(key("x", ["ctrl"]))).toBe(true);
    expect(writes).toBe(0);
    expect(controller.snapshot.value).toBe("unchanged");
  });

  it("does not treat conflicting or repeated modifier chords as clipboard commands", () => {
    const controller = new TextInputController({ value: "A" });
    const copied: string[] = [];
    const artifacts = artifactsFor(
      <input
        id={19n}
        semantics={{ name: "modifier input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value={controller.snapshot.value}
      />,
    );
    const onKey = bridge(
      {
        nodeId: 19n,
        controller,
        clipboard: { copy: (text) => (copied.push(text), true) },
      },
      artifacts,
    );

    expect(onKey(key("c", ["ctrl", "meta"]))).toBe(false);
    expect(onKey(key("c", ["ctrl", "ctrl"]))).toBe(false);
    expect(copied).toEqual([]);
  });

  it("maps Enter to a newline only for an explicitly multiline binding", () => {
    const singleLine = new TextInputController();
    const singleLineArtifacts = artifactsFor(
      <input
        id={2n}
        semantics={{ name: "single-line input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const singleLineKey = bridge({ nodeId: 2n, controller: singleLine }, singleLineArtifacts);
    expect(singleLineKey(key("enter"))).toBe(false);
    expect(singleLine.snapshot.value).toBe("");

    const multiline = new TextInputController();
    const multilineArtifacts = artifactsFor(
      <input
        id={3n}
        multiline
        semantics={{ name: "multiline input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const multilineKey = bridge(
      { nodeId: 3n, controller: multiline, multiline: true },
      multilineArtifacts,
    );
    expect(multilineKey(key("enter"))).toBe(true);
    expect(multiline.snapshot.value).toBe("\n");
    expect(multilineKey(key("enter", ["shift"]))).toBe(true);
    expect(multiline.snapshot.value).toBe("\n\n");
    expect(multilineKey(key("enter", ["ctrl"]))).toBe(false);
    expect(multiline.snapshot.value).toBe("\n\n");
  });

  it("matches controller shortcuts through Kitty base-layout metadata", () => {
    const controller = new TextInputController({ value: "abcd" });
    const artifacts = artifactsFor(
      <input
        id={4n}
        semantics={{ name: "base-layout input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
        value="abcd"
      />,
    );
    const seen: InputKeyEvent[] = [];
    const options = createActionInteractionOptions(
      {
        onKey: (event) => {
          seen.push(event);
          return false;
        },
      },
      undefined,
      undefined,
      [{ nodeId: 4n, controller }],
      () => artifacts,
      () => 4n,
    );
    const event = {
      ...key("ф", ["ctrl"]),
      baseLayoutKey: "a",
      shiftedKey: "A",
    } satisfies InputKeyEvent;
    expect(requireInputHandlers(options).onKey(event)).toBe(true);
    expect(controller.snapshot.cursor).toBe(0);
    expect(seen).toEqual([event]);
  });

  it("leaves Kitty associated text to the host text route", () => {
    const controller = new TextInputController();
    const artifacts = artifactsFor(
      <input
        id={5n}
        semantics={{ name: "associated text input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const onKey = bridge({ nodeId: 5n, controller }, artifacts);

    expect(onKey({ ...key("&"), text: "e\u0301" })).toBe(false);
    expect(controller.snapshot.value).toBe("");
  });

  it("routes native IME commits to the composition-end command", () => {
    const controller = new TextInputController({ value: "base" });
    expect(controller.startComposition()).toMatchObject({ ok: true });
    const artifacts = artifactsFor(
      <input
        id={12n}
        semantics={{ name: "composition input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const options = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [{ nodeId: 12n, controller }],
      () => artifacts,
      () => 12n,
    );
    const onText = requireInputHandlers(options).onText;

    expect(
      onText({
        composition: "end",
        compositionCursor: 2,
        routeGeneration: "1",
        text: "日本",
        type: "text",
      }),
    ).toBe(true);
    expect(controller.snapshot).toMatchObject({ value: "base日本", composition: null });
  });

  it("absorbs bounded IME commits that exceed the controller text limit", () => {
    const controller = new TextInputController({ maxLength: 2 });
    const artifacts = artifactsFor(
      <input
        id={17n}
        semantics={{ name: "bounded composition input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const onText = requireInputHandlers(
      createActionInteractionOptions(
        undefined,
        undefined,
        undefined,
        [{ nodeId: 17n, controller }],
        () => artifacts,
        () => 17n,
      ),
    ).onText;

    expect(
      onText({
        composition: "end",
        compositionCursor: 8,
        routeGeneration: "1",
        text: "too long",
        type: "text",
      }),
    ).toBe(true);
    expect(controller.snapshot).toMatchObject({ value: "", composition: null });
  });

  it("routes a native final IME commit without a separate composition start", () => {
    const controller = new TextInputController({ value: "base" });
    const artifacts = artifactsFor(
      <input
        id={14n}
        semantics={{ name: "native composition input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const options = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [{ nodeId: 14n, controller }],
      () => artifacts,
      () => 14n,
    );
    const onText = requireInputHandlers(options).onText;

    expect(
      onText({
        composition: "end",
        compositionCursor: 2,
        routeGeneration: "1",
        text: "日本",
        type: "text",
      }),
    ).toBe(true);
    expect(controller.snapshot).toMatchObject({ value: "base日本", composition: null });
  });

  it("preserves Kitty shifted characters and treats empty text as a key event", () => {
    const controller = new TextInputController();
    const artifacts = artifactsFor(
      <input
        id={6n}
        semantics={{ name: "layout input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const onKey = bridge({ nodeId: 6n, controller }, artifacts);

    expect(onKey({ ...key("&"), baseLayoutKey: "1" })).toBe(true);
    expect(onKey({ ...key("a", ["shift"]), shiftedKey: "A", baseLayoutKey: "a" })).toBe(true);
    expect(onKey({ ...key("left"), text: "" })).toBe(true);
    expect(controller.snapshot.value).toBe("&A");
  });

  it("pins associated Kitty text to the key-event focus across an async focus change", async () => {
    const first = new TextInputController();
    const second = new TextInputController();
    const artifacts = artifactsFor(
      <Fragment>
        <input
          id={7n}
          semantics={{ name: "first input", role: "textbox" }}
          style={{ interaction: { focusable: true } }}
        />
        <input
          id={8n}
          semantics={{ name: "second input", role: "textbox" }}
          style={{ interaction: { focusable: true } }}
        />
      </Fragment>,
    );
    let focusedNodeId = 7n;
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const options = createActionInteractionOptions(
      {
        onKeyAsync: () => {
          entered.resolve();
          focusedNodeId = 8n;
          return resume.promise.then(() => false);
        },
        onTextAsync: () => Promise.resolve(false),
      },
      undefined,
      undefined,
      [
        { nodeId: 7n, controller: first },
        { nodeId: 8n, controller: second },
      ],
      () => artifacts,
      () => focusedNodeId,
    );
    const event = { ...key("x"), text: "x" };
    const pending = requireAsyncKeyHandler(options)(event);
    await entered.promise;
    resume.resolve();
    expect(await pending).toBe(false);
    expect(
      await requireAsyncTextHandler(options)({
        type: "text",
        text: "x",
        routeGeneration: "1",
        sourceKeyEvent: event,
      }),
    ).toBe(true);
    expect(first.snapshot.value).toBe("x");
    expect(second.snapshot.value).toBe("");
  });

  it("projects complete keyboard and pointer route details to action handlers", async () => {
    const contexts: UIActionContext[] = [];
    const invocations: SytuiCommandInvocation[] = [];
    const options = createActionInteractionOptions(
      {
        onCommand: (invocation) => {
          invocations.push(invocation);
        },
      },
      {
        probe: (context) => {
          contexts.push(context);
        },
      },
      undefined,
      [],
      () => null,
      () => null,
    );
    const onCommandAsync = requireActionCommandHandler(options);

    await onCommandAsync({
      actionId: "7",
      arguments: {},
      button: undefined,
      commandId: "probe",
      gesture: undefined,
      inputRoute: "keyboard",
      key: "k",
      modifiers: ["control"],
      sequence: [{ key: "k", modifiers: ["control"] }],
      targetId: 1n,
    });
    await onCommandAsync({
      actionId: "8",
      arguments: {},
      button: "secondary",
      commandId: "probe",
      gesture: "context",
      inputRoute: "pointer",
      pointer: {
        deltaColumn: 0,
        deltaRow: 0,
        modifiers: ["shift"],
        phase: "press",
        column: 12,
        row: 3,
      },
      targetId: 1n,
    });
    await onCommandAsync({
      actionId: "9",
      arguments: {},
      button: "primary",
      commandId: "probe",
      gesture: "drag",
      inputRoute: "pointer",
      pointer: {
        deltaColumn: 2,
        deltaRow: -1,
        modifiers: ["control", "meta"],
        phase: "move",
        column: 14,
        row: 2,
      },
      targetId: 1n,
    });
    await onCommandAsync({
      actionId: "10",
      arguments: {},
      button: null,
      commandId: "probe",
      gesture: "scroll",
      inputRoute: "pointer",
      pointer: {
        deltaColumn: 0,
        deltaRow: -3,
        modifiers: ["alt"],
        phase: "wheel",
        column: 14,
        row: 2,
      },
      targetId: 1n,
    });

    expect(contexts).toEqual([
      {
        actionId: "7",
        commandId: "probe",
        inputRoute: "keyboard",
        key: "k",
        modifiers: ["control"],
        nodeId: "1",
        sequence: [{ key: "k", modifiers: ["control"] }],
      },
      {
        actionId: "8",
        button: "secondary",
        commandId: "probe",
        gesture: "context",
        inputRoute: "pointer",
        nodeId: "1",
        pointer: {
          dx: 0,
          dy: 0,
          modifiers: ["shift"],
          phase: "press",
          x: 12,
          y: 3,
        },
      },
      {
        actionId: "9",
        button: "primary",
        commandId: "probe",
        gesture: "drag",
        inputRoute: "pointer",
        nodeId: "1",
        pointer: {
          dx: 2,
          dy: -1,
          modifiers: ["control", "meta"],
          phase: "move",
          x: 14,
          y: 2,
        },
      },
      {
        actionId: "10",
        button: null,
        commandId: "probe",
        gesture: "scroll",
        inputRoute: "pointer",
        nodeId: "1",
        pointer: {
          axis: "vertical",
          deltaColumn: 0,
          deltaRow: -3,
          dx: 0,
          dy: -3,
          modifiers: ["alt"],
          phase: "wheel",
          wheel: {
            axis: "vertical",
            delta: -3,
            deltaColumn: 0,
            deltaRow: -3,
            direction: "up",
          },
          x: 14,
          y: 2,
        },
      },
    ]);
    expect(invocations).toHaveLength(4);
    expect(invocations[3]?.pointer).toEqual({
      axis: "vertical",
      column: 14,
      deltaColumn: 0,
      deltaRow: -3,
      modifiers: ["alt"],
      phase: "wheel",
      row: 2,
    });
  });

  it("captures the pointer target before an async observer can replace artifacts", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const contexts: UIActionContext[] = [];
    let artifacts: InputInteractionArtifactSnapshot = emptyArtifacts([
      { actionId: 7n, commandId: "probe", nodeId: 7n, semanticCommandId: "probe" },
    ]);
    const options = createActionInteractionOptions(
      {
        onCommandAsync: async () => {
          entered.resolve();
          await release.promise;
        },
      },
      {
        probe: (context) => {
          contexts.push(context);
        },
      },
      undefined,
      [],
      () => artifacts,
      () => null,
    );
    const onCommandAsync = requireActionCommandHandler(options);
    const pending = onCommandAsync({
      actionId: null,
      arguments: {},
      button: "primary",
      commandId: "probe",
      gesture: "activate",
      inputRoute: "pointer",
      pointer: {
        deltaColumn: 0,
        deltaRow: 0,
        modifiers: [],
        phase: "release",
        column: 2,
        row: 1,
      },
      targetId: 7n,
    });
    await entered.promise;
    artifacts = emptyArtifacts([
      { actionId: 8n, commandId: "probe", nodeId: 8n, semanticCommandId: "replacement" },
    ]);
    release.resolve();

    await expect(pending).resolves.toBeUndefined();
    expect(contexts).toEqual([
      expect.objectContaining({ actionId: "7", commandId: "probe", nodeId: "7" }),
    ]);
  });

  it("forwards validated Markdown link metadata without opening it", async () => {
    const artifacts = artifactsFor(Markdown({ source: "[docs](https://example.test/docs)" }));
    const target = requireLinkCommandTarget(artifacts);
    const contexts: UIActionContext[] = [];
    const options = createActionInteractionOptions(
      undefined,
      {
        "markdown.open-link": (context) => {
          contexts.push(context);
        },
      },
      undefined,
      [],
      () => artifacts,
      () => null,
    );
    await requireActionCommandHandler(options)({
      actionId: target.actionId.toString(10),
      arguments: {},
      button: "primary",
      commandId: target.commandId,
      gesture: "activate",
      inputRoute: "pointer",
      pointer: {
        deltaColumn: 0,
        deltaRow: 0,
        modifiers: [],
        phase: "release",
        column: 1,
        row: 0,
      },
      targetId: target.nodeId,
    });

    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.link).toEqual({
      display: "docs",
      uri: "https://example.test/docs",
    });
    expect(Object.isFrozen(contexts[0]?.link)).toBe(true);
  });

  it("drops a stale link target instead of routing it to another link", async () => {
    let current = artifactsFor(Markdown({ source: "[old](https://example.test/old)" }));
    const target = requireLinkCommandTarget(current);
    const contexts: UIActionContext[] = [];
    const options = createActionInteractionOptions(
      undefined,
      {
        "markdown.open-link": (context) => {
          contexts.push(context);
        },
      },
      undefined,
      [],
      () => current,
      () => null,
    );
    current = artifactsFor(Markdown({ source: "[new](https://example.test/new)" }));

    await requireActionCommandHandler(options)({
      actionId: target.actionId.toString(10),
      arguments: {},
      button: "primary",
      commandId: target.commandId,
      gesture: "activate",
      inputRoute: "pointer",
      targetId: target.nodeId,
    });

    expect(contexts).toHaveLength(0);
  });

  it("fails missing action handlers unless unmanaged commands are opted in", async () => {
    const invocation = {
      actionId: "9",
      arguments: {},
      button: undefined,
      commandId: "document.save",
      gesture: undefined,
      inputRoute: "keyboard" as const,
      key: "s",
      modifiers: ["control"] as const,
      sequence: [{ key: "s", modifiers: ["control"] as const }],
      targetId: 1n,
    };
    const omitted = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [],
      () => null,
      () => null,
    );
    const omittedFailure = await Promise.resolve(
      requireActionCommandHandler(omitted)(invocation),
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(requireSytuiError(omittedFailure).code).toBe("SYTUI_APP_ACTION_HANDLER_MISSING");

    const options = createActionInteractionOptions(
      undefined,
      {},
      undefined,
      [],
      () => null,
      () => null,
    );
    const handler = requireActionCommandHandler(options);
    const failure = await Promise.resolve(handler(invocation)).then(
      () => null,
      (error: unknown) => error,
    );
    const publicFailure = requireSytuiError(failure);
    expect(publicFailure.code).toBe("SYTUI_APP_ACTION_HANDLER_MISSING");
    expect(publicFailure.remedy).toContain("allow-unmanaged");
    expect(publicFailure.cause).toBe("document.save");
    const unmanaged = createActionInteractionOptions(
      undefined,
      {},
      "allow-unmanaged",
      [],
      () => null,
      () => null,
    );
    await expect(requireActionCommandHandler(unmanaged)(invocation)).resolves.toBeUndefined();

    expect(
      createActionInteractionOptions(
        undefined,
        undefined,
        "allow-unmanaged",
        [],
        () => null,
        () => null,
      ),
    ).toBeUndefined();
  });
});

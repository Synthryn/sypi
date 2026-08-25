import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";
import { captureFrameText, testRender } from "@sytui/testing";
import { createAgentConsoleApp, createAgentConsoleModel } from "../src/index.ts";
import {
  MAX_PENDING_STREAM_BYTES,
  STREAM_OVERFLOW_MARKER,
  TRANSCRIPT_MAX_ENTRIES,
} from "../src/model.ts";
import manifestFile from "../sytui.manifest.json" with { type: "json" };
import packageFile from "../package.json" with { type: "json" };

const VIEWPORTS = Object.freeze([
  Object.freeze({ columns: 20, rows: 16 }),
  Object.freeze({ columns: 40, rows: 16 }),
  Object.freeze({ columns: 80, rows: 24 }),
  Object.freeze({ columns: 120, rows: 32 }),
]);

class TestInput extends EventEmitter {
  readonly isTTY = true;
  readonly columns = 80;
  readonly rows = 32;
  isRaw = false;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.isRaw = enabled;
    return this;
  }
}

class TestOutput extends EventEmitter {
  readonly isTTY = true;
  readonly columns = 80;
  readonly rows = 32;
  readonly writes: Uint8Array[] = [];

  write(bytes: Uint8Array): boolean {
    this.writes.push(Uint8Array.from(bytes));
    return true;
  }
}

describe("agent console consumer", () => {
  it("keeps the packed surface on public SyTUI roots", () => {
    expect(manifestFile.publicImports).toEqual(["@sytui/testing", "sytui", "sytui/ui"]);
    expect(JSON.stringify(packageFile).toLowerCase()).not.toContain("sypi");
    expect(JSON.stringify(manifestFile).toLowerCase()).not.toContain("sypi");
  });

  it("normalizes one-byte and burst stream delivery to the same entries", () => {
    const oneByte = createAgentConsoleModel();
    for (const character of "first\nsecond\npartial") oneByte.appendStreamChunk(character);
    oneByte.flushStream();

    const burst = createAgentConsoleModel();
    burst.appendStreamChunk("first\nsecond\npartial");
    burst.flushStream();

    expect(oneByte.controllers.transcript.snapshot.entries).toEqual(
      burst.controllers.transcript.snapshot.entries,
    );
    expect(oneByte.source.getSnapshot().status).toBe("streaming");
    oneByte.dispose();
    burst.dispose();
  });

  it("classifies streamed patch rows as diff transcript state", () => {
    const model = createAgentConsoleModel();
    model.appendStreamChunk("@@ -1 +1 @@\n-old\n+new\n");

    expect(model.controllers.transcript.snapshot.entries.slice(-3)).toMatchObject([
      { content: "@@ -1 +1 @@", kind: "diff" },
      { content: "-old", kind: "diff" },
      { content: "+new", kind: "diff" },
    ]);
    model.dispose();
  });

  it("marks oversized newline-free lines for one-byte and burst delivery", () => {
    const oversized = "x".repeat(MAX_PENDING_STREAM_BYTES * 4);
    const oneByte = createAgentConsoleModel();
    for (const character of oversized) oneByte.appendStreamChunk(character);
    oneByte.flushStream();

    const burst = createAgentConsoleModel();
    burst.appendStreamChunk(oversized);
    burst.flushStream();

    expect(oneByte.controllers.transcript.snapshot.entries).toEqual(
      burst.controllers.transcript.snapshot.entries,
    );
    const marker = oneByte.controllers.transcript.snapshot.entries.at(-1);
    expect(marker).toMatchObject({
      content: STREAM_OVERFLOW_MARKER,
      kind: "plain",
      role: "error",
    });
    expect(oneByte.controllers.transcript.snapshot.entries).toHaveLength(3);
    expect(oneByte.controllers.transcript.snapshot.bytes).toBeLessThanOrEqual(
      oneByte.controllers.transcript.snapshot.maxBytes,
    );
    expect(burst.controllers.transcript.snapshot.bytes).toBeLessThanOrEqual(
      burst.controllers.transcript.snapshot.maxBytes,
    );
    const renderer = testRender(
      oneByte.source,
      rendererOptions(oneByte, { columns: 120, rows: 32 }),
    );
    expect(renderer.screen.text).toContain(STREAM_OVERFLOW_MARKER);
    expect(renderer.dispose().ok).toBe(true);

    oneByte.appendStreamChunk("recovered\n");
    burst.appendStreamChunk("recovered\n");
    expect(oneByte.controllers.transcript.snapshot.entries.at(-1)?.content).toBe("recovered");
    expect(burst.controllers.transcript.snapshot.entries.at(-1)?.content).toBe("recovered");
    oneByte.dispose();
    burst.dispose();
  });

  it("consumes an oversized line once and preserves the following line", () => {
    const chunk = `${"x".repeat(MAX_PENDING_STREAM_BYTES * 2)}\nrecovered\n`;
    const oneByte = createAgentConsoleModel();
    for (const character of chunk) oneByte.appendStreamChunk(character);

    const burst = createAgentConsoleModel();
    burst.appendStreamChunk(chunk);

    expect(oneByte.controllers.transcript.snapshot.entries).toEqual(
      burst.controllers.transcript.snapshot.entries,
    );
    expect(oneByte.controllers.transcript.snapshot.entries.at(-2)).toMatchObject({
      content: STREAM_OVERFLOW_MARKER,
      kind: "plain",
      role: "error",
    });
    expect(oneByte.controllers.transcript.snapshot.entries.at(-1)).toMatchObject({
      content: "recovered",
      role: "assistant",
    });
    oneByte.dispose();
    burst.dispose();
  });

  it("resets an overflow receipt at flush and replacement boundaries", () => {
    const model = createAgentConsoleModel();
    const oversized = "x".repeat(MAX_PENDING_STREAM_BYTES + 1);

    model.appendStreamChunk(oversized);
    expect(
      model.controllers.transcript.snapshot.entries.filter(
        (entry) => entry.content === STREAM_OVERFLOW_MARKER,
      ),
    ).toHaveLength(1);

    model.flushStream();
    model.flushStream();
    expect(
      model.controllers.transcript.snapshot.entries.filter(
        (entry) => entry.content === STREAM_OVERFLOW_MARKER,
      ),
    ).toHaveLength(1);

    model.appendStreamChunk("replacement");
    model.flushStream();
    model.appendStreamChunk("next\n");

    expect(model.controllers.transcript.snapshot.entries.slice(-2)).toMatchObject([
      { content: "replacement", role: "assistant" },
      { content: "next", role: "assistant" },
    ]);
    expect(
      model.controllers.transcript.snapshot.entries.filter(
        (entry) => entry.content === STREAM_OVERFLOW_MARKER,
      ),
    ).toHaveLength(1);
    model.dispose();
  });

  it("counts a surrogate pair split across chunks once", () => {
    const oneByte = createAgentConsoleModel();
    oneByte.appendStreamChunk("prefix\ud83d");
    oneByte.appendStreamChunk("\ude00tail\n");

    const burst = createAgentConsoleModel();
    burst.appendStreamChunk("prefix\u{1F600}tail\n");

    expect(oneByte.controllers.transcript.snapshot.entries).toEqual(
      burst.controllers.transcript.snapshot.entries,
    );
    expect(oneByte.controllers.transcript.snapshot.entries.at(-1)?.content).toBe(
      "prefix\u{1F600}tail",
    );
    oneByte.dispose();
    burst.dispose();
  });

  it("disposes the transcript with the model and rejects post-dispose appends", () => {
    const model = createAgentConsoleModel();
    let notifications = 0;
    let sourceNotifications = 0;
    model.controllers.transcript.subscribe(() => {
      notifications += 1;
    });
    model.source.subscribe(() => {
      sourceNotifications += 1;
    });
    const beforeDispose = model.controllers.transcript.snapshot;

    model.dispose();

    const append = model.controllers.transcript.append({
      id: "after-dispose",
      content: "discarded",
      kind: "plain",
      role: "assistant",
    });
    expect(append).toMatchObject({ ok: false, error: { code: "controller-disposed" } });
    expect(model.controllers.transcript.snapshot).toBe(beforeDispose);
    expect(notifications).toBe(0);
    expect(sourceNotifications).toBe(0);

    const dispatches = [
      model.controllers.dialog.dispatch({ kind: "command", commandId: "dialog.close" }),
      model.controllers.editor.dispatch({ kind: "command", commandId: "input.insert", text: "x" }),
      model.controllers.palette.dispatch({ kind: "command", commandId: "selection.next" }),
      model.controllers.paletteQuery.dispatch({
        kind: "command",
        commandId: "input.insert",
        text: "x",
      }),
      model.controllers.activity.dispatch({
        kind: "command",
        commandId: "virtualization.scroll",
        amount: 1,
      }),
    ];
    for (const result of dispatches) {
      expect(result).toMatchObject({ ok: false, error: { code: "controller-disposed" } });
    }

    const oversizedAppend = model.controllers.transcript.append({
      id: "after-dispose-oversized",
      content: "x".repeat(16 * 1024 * 1024),
      kind: "plain",
      role: "assistant",
    });
    expect(oversizedAppend.ok).toBe(false);
    expect(model.controllers.transcript.snapshot).toBe(beforeDispose);
  });

  it("disposes pending and overflowing stream state without publishing a tail", () => {
    const model = createAgentConsoleModel();
    model.appendStreamChunk("pending");
    model.appendStreamChunk("x".repeat(MAX_PENDING_STREAM_BYTES + 1));
    const beforeDispose = model.controllers.transcript.snapshot;

    model.dispose();
    model.flushStream();
    model.appendStreamChunk("discarded\n");

    expect(model.controllers.transcript.snapshot).toBe(beforeDispose);
    expect(model.controllers.transcript.snapshot.entries.at(-1)).toMatchObject({
      content: STREAM_OVERFLOW_MARKER,
      role: "error",
    });
  });

  it("observes named controller mutations through the public controller set", async () => {
    const model = createAgentConsoleModel();
    const events: string[] = [];
    let sourceNotifications = 0;
    const removeObservation = model.controllerSet.subscribe((name) => {
      events.push(name);
    });
    const removeSourceObservation = model.source.subscribe(() => {
      sourceNotifications += 1;
    });

    const result = model.controllerSet.dispatch("activity", {
      kind: "command",
      commandId: "virtualization.scroll",
      amount: 4,
    });

    expect(result.ok).toBe(true);
    expect(events).toEqual(["activity"]);
    expect(model.controllerSet.snapshot("activity")).toBe(model.controllers.activity.snapshot);
    expect(model.controllers.activity.snapshot.offset).toBe(4);
    await Promise.resolve();
    expect(sourceNotifications).toBe(1);

    removeObservation();
    removeSourceObservation();
    model.dispose();
    expect(model.controllerSet.disposed).toBe(true);
  });

  it("keeps a 10k logical transcript bounded in the rendered tree", () => {
    const model = createAgentConsoleModel();
    const lines = Array.from({ length: 10_000 }, (_, index) => `event ${index}\n`).join("");
    model.appendStreamChunk(lines);
    model.flushStream();

    expect(model.controllers.transcript.snapshot.entries).toHaveLength(10_000);
    const renderer = testRender(model.source, rendererOptions(model));
    expect(renderer.scene.nodes.length).toBeLessThan(240);
    expect(renderer.screen.text).toMatch(/event 99\d+/u);
    expect(renderer.screen.text).not.toContain("event 0");
    expect(renderer.screen.getByRole("log", { name: "agent transcript" })).toMatchObject({
      role: "log",
      name: "agent transcript",
    });
    expect(renderer.dispose().ok).toBe(true);
    model.dispose();
  });

  it("reports transcript eviction instead of silently losing the stream tail", () => {
    const model = createAgentConsoleModel();
    const lines = Array.from(
      { length: TRANSCRIPT_MAX_ENTRIES + 32 },
      (_, index) => `event ${index}\n`,
    ).join("");
    model.appendStreamChunk(lines);

    expect(model.source.getSnapshot().streamEntries).toBe(TRANSCRIPT_MAX_ENTRIES);
    expect(model.source.getSnapshot().streamTrimmed).toBeGreaterThan(0);
    const renderer = testRender(model.source, rendererOptions(model));
    expect(renderer.screen.text).toContain("older entries omitted");
    expect(renderer.dispose().ok).toBe(true);
    model.dispose();
  });

  it("keeps a stable public surface across 20, 40, 80, and 120 columns", async () => {
    const model = createAgentConsoleModel();
    const renderer = testRender(model.source, rendererOptions(model, VIEWPORTS[0]));
    const snapshots: Record<string, string> = {};

    for (const viewport of VIEWPORTS) {
      const resized = await renderer.user.resize(viewport);
      expect(resized.ok).toBe(true);
      snapshots[`${viewport.columns}x${viewport.rows}`] = captureFrameText(renderer.frame)
        .split("\n")
        .slice(0, 4)
        .join("\n");
      expect(renderer.frame.columns).toBe(viewport.columns);
      expect(renderer.frame.rows).toBe(viewport.rows);
    }

    expect(snapshots).toMatchSnapshot();
    expect(renderer.dispose().ok).toBe(true);
    model.dispose();
  });

  it("uses keyboard and pointer bindings for modal state", async () => {
    const model = createAgentConsoleModel();
    const renderer = testRender(model.source, rendererOptions(model));

    const keyboard = await renderer.user.keyboard("Enter");
    expect(keyboard.ok).toBe(true);
    await renderer.user.idle();
    expect(model.source.getSnapshot().paletteOpen).toBe(true);
    expect(renderer.screen.getByRole("dialog", { name: "command palette" })).toMatchObject({
      role: "dialog",
      name: "command palette",
    });

    const close = await renderer.user.keyboard("Escape");
    expect(close.ok).toBe(true);
    await renderer.user.idle();
    expect(model.source.getSnapshot().paletteOpen).toBe(false);

    const buttonRegion = renderer.output.interaction.hitRegions.find(
      (region) => region.targetId === 6n,
    );
    const region = requireValue(buttonRegion, "confirmation button was not hit-testable");
    const pointer = await renderer.user.click(region.rect.column, region.rect.row);
    expect(pointer.ok).toBe(true);
    await renderer.user.idle();
    expect(model.controllers.dialog.snapshot.open).toBe(true);
    expect(renderer.screen.getByRole("dialog", { name: "confirm run" })).toMatchObject({
      role: "dialog",
      name: "confirm run",
    });

    expect(renderer.dispose().ok).toBe(true);
    model.dispose();
  });

  it("moves the activity window for navigation actions", async () => {
    const model = createAgentConsoleModel();
    const renderer = testRender(model.source, rendererOptions(model, { columns: 80, rows: 32 }));

    const rowNode = renderer.screen.getByRole("row", { name: "row 101" });
    const rowNodeId = BigInt(requireValue(rowNode.nodeId, "active run jobs row was not rendered"));
    const table = requireValue(
      renderer.output.interaction.hitRegions.find((region) =>
        matchesNodeId(region.ownerId, region.targetId, rowNodeId),
      ),
      "active run jobs row was not hit-testable",
    );
    await renderer.user.click(table.rect.column, table.rect.row);
    const initialFrame = captureFrameText(renderer.frame);

    expect((await renderer.user.keyboard("ArrowDown")).ok).toBe(true);
    await renderer.user.idle();
    expect(model.controllers.activity.snapshot.offset).toBe(1);
    expect(captureFrameText(renderer.frame)).not.toBe(initialFrame);

    expect((await renderer.user.keyboard("ArrowUp")).ok).toBe(true);
    expect(model.controllers.activity.snapshot.offset).toBe(0);
    expect((await renderer.user.keyboard("End")).ok).toBe(true);
    expect(model.controllers.activity.snapshot.offset).toBe(9_992);
    expect((await renderer.user.keyboard("Home")).ok).toBe(true);
    expect(model.controllers.activity.snapshot.offset).toBe(0);

    await model.actions["virtualization.scroll"]({
      actionId: "virtualization.scroll",
      commandId: "virtualization.scroll",
      inputRoute: "programmatic",
      nodeId: "14",
    });
    expect(model.controllers.activity.snapshot.offset).toBe(1);
    await model.actions["selection.scroll"]({
      actionId: "selection.scroll",
      button: null,
      commandId: "selection.scroll",
      gesture: "scroll",
      inputRoute: "pointer",
      nodeId: "15",
    });
    expect(model.controllers.activity.snapshot.offset).toBe(4);

    expect(renderer.dispose().ok).toBe(true);
    model.dispose();
  });

  it("updates state and the frame for table, palette, and editor commands", async () => {
    const model = createAgentConsoleModel();
    const renderer = testRender(model.source, rendererOptions(model, { columns: 80, rows: 32 }));

    const rowNode = renderer.screen.getByRole("row", { name: "row 102" });
    const rowNodeId = BigInt(requireValue(rowNode.nodeId, "tests job row was not rendered"));
    const row = requireValue(
      renderer.output.interaction.hitRegions.find((region) =>
        matchesNodeId(region.ownerId, region.targetId, rowNodeId),
      ),
      "tests job row was not hit-testable",
    );
    const beforeRowSelect = captureFrameText(renderer.frame);
    expect((await renderer.user.click(row.rect.column, row.rect.row)).ok).toBe(true);
    await renderer.user.idle();
    expect(model.source.getSnapshot().selectedActivity).toBe(102);
    expect(captureFrameText(renderer.frame)).not.toBe(beforeRowSelect);

    const editorNode = renderer.screen.getByRole("textbox", { name: "run note" });
    const editorNodeId = BigInt(
      requireValue(editorNode.nodeId, "run note node was not identified"),
    );
    const editor = requireValue(
      renderer.output.interaction.hitRegions.find((region) =>
        matchesNodeId(region.ownerId, region.targetId, editorNodeId),
      ),
      "run note editor was not hit-testable",
    );
    await renderer.user.click(editor.rect.column, editor.rect.row);
    expect((await renderer.user.keyboard("Control+S")).ok).toBe(true);
    await renderer.user.idle();
    expect(model.source.getSnapshot().status).toBe("saved");
    expect((await renderer.user.keyboard("Escape")).ok).toBe(true);
    await renderer.user.idle();
    expect(model.source.getSnapshot().status).toBe("ready");

    const paletteButton = requireValue(
      renderer.output.interaction.hitRegions.find((region) => region.targetId === 5n),
      "command palette button was not hit-testable",
    );
    expect((await renderer.user.click(paletteButton.rect.column, paletteButton.rect.row)).ok).toBe(
      true,
    );
    await renderer.user.idle();
    expect(model.source.getSnapshot().paletteOpen).toBe(true);
    expect((await renderer.user.click(1, 3)).ok).toBe(true);
    await renderer.user.idle();
    expect(model.source.getSnapshot()).toMatchObject({ paletteOpen: false, status: "saved" });

    expect(renderer.dispose().ok).toBe(true);
    model.dispose();
  });

  it("keeps selection, cut, undo, redo, and IME state in the public editor controller", () => {
    const model = createAgentConsoleModel();
    const editor = model.controllers.editor;

    expect(editor.setValue("A\u{1F600}B")).toMatchObject({ ok: true });
    expect(editor.setSelection(1, "A\u{1F600}".length)).toMatchObject({ ok: true });
    let clipboard = "";
    expect(
      editor.cut((text) => {
        clipboard = text;
        return true;
      }),
    ).toMatchObject({ ok: true, value: { value: "AB" } });
    expect(clipboard).toBe("\u{1F600}");
    expect(editor.dispatch({ kind: "command", commandId: "input.undo" })).toMatchObject({
      ok: true,
      value: { snapshot: { value: "A\u{1F600}B", selectedText: "\u{1F600}" } },
    });
    expect(editor.dispatch({ kind: "command", commandId: "input.redo" })).toMatchObject({
      ok: true,
      value: { snapshot: { value: "AB" } },
    });

    expect(editor.setValue("hello")).toMatchObject({ ok: true });
    expect(editor.setSelection(0, 5)).toMatchObject({ ok: true });
    expect(editor.startComposition("再入力", 3)).toMatchObject({
      ok: true,
      value: { value: "再入力", composition: { text: "再入力", cursor: 3 } },
    });
    expect(editor.cancelComposition()).toMatchObject({
      ok: true,
      value: { value: "hello", composition: null },
    });
    model.dispose();
  });

  it("keeps selected IME and clipboard edits isolated from an overflowing stream", () => {
    const model = createAgentConsoleModel();
    const editor = model.controllers.editor;

    expect(editor.setValue("hello")).toMatchObject({ ok: true });
    expect(editor.setSelection(0, 5)).toMatchObject({ ok: true });
    expect(editor.startComposition("再入力", 3)).toMatchObject({
      ok: true,
      value: { value: "再入力", composition: { text: "再入力", cursor: 3 } },
    });
    expect(editor.updateComposition("再入力", 2)).toMatchObject({
      ok: true,
      value: { value: "再入力", composition: { text: "再入力", cursor: 2 } },
    });
    expect(editor.endComposition()).toMatchObject({
      ok: true,
      value: { value: "再入力", composition: null },
    });

    expect(editor.setValue("A\u{1F600}B")).toMatchObject({ ok: true });
    expect(editor.setSelection(1, "A\u{1F600}".length)).toMatchObject({ ok: true });
    expect(editor.copy()).toMatchObject({ ok: true, value: "\u{1F600}" });
    expect(
      editor.cut((text) => {
        expect(text).toBe("\u{1F600}");
        return true;
      }),
    ).toMatchObject({ ok: true, value: { value: "AB" } });

    model.appendStreamChunk(`${"x".repeat(MAX_PENDING_STREAM_BYTES + 1)}\nrecovered\n`);
    model.flushStream();
    expect(model.controllers.transcript.snapshot.entries.slice(-2)).toMatchObject([
      { content: STREAM_OVERFLOW_MARKER, role: "error" },
      { content: "recovered", role: "assistant" },
    ]);
    expect(model.source.getSnapshot().streamTrimmed).toBe(0);
    model.dispose();
  });

  it("routes an injected clipboard seam through the attached editor", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const copied: string[] = [];
    const app = createAgentConsoleApp({
      clipboard: {
        copy: (text) => {
          copied.push(`copy:${text}`);
          return true;
        },
        cut: (text) => {
          copied.push(`cut:${text}`);
          return true;
        },
      },
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input,
        output,
      },
    });

    await app.app.start();
    const node = app.app.interaction.artifacts?.accessibility.nodes.find(
      (candidate) => candidate.name === "run note",
    );
    const nodeId = BigInt(requireValue(node?.id, "run note accessibility node was not rendered"));
    const region = requireValue(
      app.app.interaction.artifacts?.hitRegions.find((candidate) =>
        matchesNodeId(candidate.ownerId, candidate.targetId, nodeId),
      ),
      "run note editor was not hit-testable",
    );
    for (const action of ["press", "release"] as const) {
      const result = await app.app.interaction.dispatchAsync({
        action,
        button: "primary",
        column: region.rect.column,
        delta: 0,
        modifiers: [],
        row: region.rect.row,
        routeGeneration: "1",
        type: "mouse",
      });
      expect(result.ok).toBe(true);
    }
    await app.app.whenIdle();

    const editor = app.model.controllers.editor;
    expect(editor.snapshot.focused).toBe(true);
    expect(editor.setValue("A\u{1F600}B")).toMatchObject({ ok: true });
    expect(editor.setSelection(1, "A\u{1F600}".length)).toMatchObject({ ok: true });
    await app.app.whenIdle();
    await expect(
      app.app.interaction.dispatchAsync({
        key: "c",
        modifiers: ["ctrl"],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(copied).toEqual(["copy:\u{1F600}"]);

    await expect(
      app.app.interaction.dispatchAsync({
        key: "x",
        modifiers: ["ctrl"],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(copied).toEqual(["copy:\u{1F600}", "cut:\u{1F600}"]);
    expect(editor.snapshot.value).toBe("AB");
    await app.close();
  });
});

function requireValue<Value>(value: Value | undefined, message: string): Value {
  return (
    value ??
    (() => {
      throw new Error(message);
    })()
  );
}

function matchesNodeId(ownerId: bigint, targetId: bigint, nodeId: bigint): boolean {
  return ownerId === nodeId || targetId === nodeId;
}

function rendererOptions(
  model: ReturnType<typeof createAgentConsoleModel>,
  viewport = { columns: 80, rows: 24 },
) {
  return {
    actions: model.actions,
    viewport,
  };
}

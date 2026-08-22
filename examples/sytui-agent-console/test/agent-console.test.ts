import { describe, expect, it } from "vitest";
import { captureFrameText, testRender } from "@sytui/testing";
import { createAgentConsoleModel } from "../src/index.ts";
import manifestFile from "../sytui.manifest.json" with { type: "json" };
import packageFile from "../package.json" with { type: "json" };

const VIEWPORTS = Object.freeze([
  Object.freeze({ columns: 20, rows: 16 }),
  Object.freeze({ columns: 40, rows: 16 }),
  Object.freeze({ columns: 80, rows: 24 }),
  Object.freeze({ columns: 120, rows: 32 }),
]);

describe("agent console consumer", () => {
  it("keeps the packed surface on public SyTUI roots", () => {
    expect(manifestFile.publicImports).toEqual(["@sytui/testing", "@sytui/ui", "sytui"]);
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

  it("disposes the transcript with the model and rejects post-dispose appends", () => {
    const model = createAgentConsoleModel();
    let notifications = 0;
    model.controllers.transcript.subscribe(() => {
      notifications += 1;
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

    const oversizedAppend = model.controllers.transcript.append({
      id: "after-dispose-oversized",
      content: "x".repeat(16 * 1024 * 1024),
      kind: "plain",
      role: "assistant",
    });
    expect(oversizedAppend.ok).toBe(false);
    expect(model.controllers.transcript.snapshot).toBe(beforeDispose);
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
});

function requireValue<Value>(value: Value | undefined, message: string): Value {
  return (
    value ??
    (() => {
      throw new Error(message);
    })()
  );
}

function rendererOptions(
  model: ReturnType<typeof createAgentConsoleModel>,
  viewport = { columns: 80, rows: 24 },
) {
  return {
    actions: model.actions,
    inputBindings: [{ nodeId: 16n, controller: model.controllers.editor, multiline: true }],
    viewport,
  };
}

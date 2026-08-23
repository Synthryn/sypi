import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { captureFrameText, testRender } from "@sytui/testing";
import { createShowcaseApp, createShowcaseModel, SHOWCASE_THEME } from "../src/index.ts";
import type {
  SytuiHitRegion,
  SytuiInputStream,
  SytuiInteractionArtifacts,
  SytuiOutputStream,
  UIActionContext,
} from "sytui";
import manifestFile from "../sytui.manifest.json" with { type: "json" };
import packageFile from "../package.json" with { type: "json" };

const VIEWPORTS = Object.freeze([
  Object.freeze({ columns: 20, rows: 16 }),
  Object.freeze({ columns: 40, rows: 16 }),
  Object.freeze({ columns: 80, rows: 24 }),
  Object.freeze({ columns: 120, rows: 32 }),
]);

describe("SyTUI showcase consumer", () => {
  it("uses only the public runtime roots", () => {
    expect(manifestFile.publicImports).toEqual(["@sytui/testing", "sytui", "sytui/ui"]);
    expect(JSON.stringify(packageFile).toLowerCase()).not.toContain("sypi");
  });

  it("renders the catalogue at every supported showcase width", async () => {
    const model = createShowcaseModel();
    const renderer = testRender(model.source, {
      viewport: VIEWPORTS[0],
      actions: model.actions,
      theme: SHOWCASE_THEME,
    });
    try {
      for (const viewport of VIEWPORTS) {
        const resized = await renderer.user.resize(viewport);
        expect(resized.ok).toBe(true);
        expect(renderer.frame.columns).toBe(viewport.columns);
        expect(renderer.frame.rows).toBe(viewport.rows);
      }
      expect(renderer.screen.getByRole("chart", { name: "runtime chart" })).toBeDefined();
      expect(renderer.screen.getByRole("grid", { name: "job table" })).toBeDefined();
      expect(renderer.screen.getByRole("log", { name: "runtime log" })).toBeDefined();
      expect(renderer.screen.getByRole("progressbar", { name: "release progress" })).toBeDefined();
      expect(renderer.screen.getByRole("document", { name: "styled status line" })).toBeDefined();
      expect(renderer.screen.getByRole("status", { name: "generic status preview" })).toBeDefined();
      expect(captureFrameText(renderer.frame)).toContain("surfaces");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("shares command actions between pointer and keyboard routes", async () => {
    const model = createShowcaseModel();
    const renderer = testRender(model.source, {
      viewport: { columns: 20, rows: 16 },
      actions: model.actions,
      theme: SHOWCASE_THEME,
    });
    try {
      const drawerButton = regionForRole(renderer, "button", "open catalogue navigation");
      expect((await renderer.user.click(drawerButton.column, drawerButton.row)).ok).toBe(true);
      await renderer.user.idle();
      expect(model.source.getSnapshot().drawerOpen).toBe(true);
      expect((await renderer.user.keyboard("Escape")).ok).toBe(true);
      await renderer.user.idle();
      expect(model.source.getSnapshot().drawerOpen).toBe(false);
      const keyboard = await renderer.user.keyboard("Enter");
      expect(keyboard.ok).toBe(true);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("makes standalone overlay samples reachable and dismissible", async () => {
    const model = createShowcaseModel();
    const renderer = testRender(model.source, {
      viewport: { columns: 120, rows: 80 },
      actions: model.actions,
      theme: SHOWCASE_THEME,
    });
    try {
      await invokeShowcaseAction(model, "showcase.sample-dialog.open");
      await renderer.user.idle();
      expect(
        renderer.screen.getByRole("dialog", { name: "standalone dialog sample" }),
      ).toBeDefined();
      await invokeShowcaseAction(model, "showcase.sample-dialog.close");
      await renderer.user.idle();

      await invokeShowcaseAction(model, "showcase.sample-drawer.open");
      await renderer.user.idle();
      expect(renderer.screen.getByRole("menu", { name: "standalone drawer sample" })).toBeDefined();
      await invokeShowcaseAction(model, "showcase.sample-drawer.close");
      await renderer.user.idle();
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("discovers an attached public input without numeric IDs or manual bindings", async () => {
    const showcase = createShowcaseApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        output: new TestOutput(),
      },
    });
    try {
      await showcase.app.start();
      const inputRegion = displayNameRegion(showcase.app.interaction.artifacts);
      for (const action of ["press", "release"] as const) {
        await expect(
          showcase.app.interaction.dispatchAsync({
            action,
            button: "primary",
            column: inputRegion.rect.column,
            delta: 0,
            modifiers: [],
            row: inputRegion.rect.row,
            routeGeneration: "1",
            type: "mouse",
          }),
        ).resolves.toMatchObject({ ok: true });
      }
      expect(showcase.model.controllers.displayName.snapshot.focused).toBe(true);
      await expect(
        showcase.app.interaction.dispatchAsync({
          routeGeneration: "1",
          text: " team",
          type: "text",
        }),
      ).resolves.toMatchObject({ ok: true, value: { handled: true } });
      await showcase.app.whenIdle();
      expect(showcase.model.controllers.displayName.snapshot.value).toContain("team");
    } finally {
      await showcase.close();
    }
  });
});

async function invokeShowcaseAction(
  model: ReturnType<typeof createShowcaseModel>,
  commandId: string,
): Promise<void> {
  const action = model.actions[commandId];
  if (action === undefined) throw new Error(`missing showcase action ${commandId}`);
  const context: UIActionContext = {
    actionId: commandId,
    commandId,
    inputRoute: "programmatic",
    nodeId: "showcase-test",
  };
  await action(context);
}

class TestInput extends EventEmitter implements SytuiInputStream {
  readonly columns = 80;
  readonly isTTY = true;
  readonly rows = 64;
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

function displayNameRegion(artifacts: SytuiInteractionArtifacts | null): SytuiHitRegion {
  if (artifacts === null) throw new Error("showcase did not publish interaction artifacts");
  const inputNode = artifacts.accessibility.nodes.find(
    (node) => node.role === "textbox" && node.name === "display name",
  );
  if (inputNode?.id === undefined) throw new Error("attached input was not projected");
  const inputId = BigInt(inputNode.id);
  const inputRegion = artifacts.hitRegions.find((region) => region.targetId === inputId);
  if (inputRegion === undefined) throw new Error("attached input was not hit-testable");
  return inputRegion;
}

class TestOutput extends EventEmitter implements SytuiOutputStream {
  readonly columns = 80;
  readonly isTTY = true;
  readonly rows = 64;

  write(_bytes: Uint8Array): boolean {
    return true;
  }
}

function regionForRole(
  renderer: ReturnType<typeof testRender>,
  role: string,
  name: string,
): { readonly column: number; readonly row: number } {
  const node = renderer.screen.getByRole(role, { name });
  const nodeId = BigInt(requireNodeId(node.nodeId, `${role} ${name}`));
  const region = renderer.output.interaction.hitRegions.find(
    (candidate) => candidate.targetId === nodeId || candidate.ownerId === nodeId,
  );
  if (region === undefined) throw new Error(`missing hit region for ${role} ${name}`);
  return { column: region.rect.column, row: region.rect.row };
}

function requireNodeId(value: string | undefined, label: string): string {
  if (value === undefined) throw new Error(`missing node ID for ${label}`);
  return value;
}

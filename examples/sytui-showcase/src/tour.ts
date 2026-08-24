import { EventEmitter } from "node:events";
import { createShowcaseApp, type ShowcaseApp } from "./index.ts";
import type { SytuiInputStream, SytuiOutputStream } from "sytui";

const ROUTE_GENERATION = "1";

export interface ShowcaseTourReport {
  readonly steps: readonly string[];
  readonly framesWritten: number;
}

/**
 * Runs a deterministic public-facade tour without claiming a physical terminal.
 * The same pointer, keyboard, resize, and lifecycle routes used by a real host
 * are dispatched against injected streams, making the output suitable for CI.
 */
export async function runInteractionTour(): Promise<ShowcaseTourReport> {
  const output = new TourOutput();
  const showcase = createShowcaseApp({
    advanced: {
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      input: new TourInput(),
      output,
    },
  });
  const steps: string[] = [];
  try {
    await showcase.app.start();
    steps.push("start: alternate screen and initial frame");

    const resize = await showcase.app.interaction.dispatchAsync({
      columns: 20,
      rows: 16,
      routeGeneration: ROUTE_GENERATION,
      type: "resize",
    });
    if (!resize.ok) throw new Error("tour resize was rejected");
    await showcase.app.whenIdle();
    await showcase.app.invalidate();
    await showcase.app.whenIdle();
    steps.push("resize: compact 20x16 viewport");

    await clickAccessibleButton(showcase, "open catalogue navigation");
    if (!showcase.model.source.getSnapshot().drawerOpen) {
      throw new Error("tour navigation drawer did not open from a pointer activation");
    }
    steps.push("pointer: open navigation drawer");

    await dispatchKey(showcase, "Escape");
    if (showcase.model.source.getSnapshot().drawerOpen) {
      throw new Error("tour navigation drawer did not close from Escape");
    }
    steps.push("keyboard: dismiss navigation drawer");

    await invokeAction(showcase, "showcase.toast.open");
    if (!showcase.model.source.getSnapshot().toastOpen) {
      throw new Error("tour dialog did not open from a public action");
    }
    steps.push("action: open toast");

    await invokeAction(showcase, "showcase.toast.close");
    if (showcase.model.source.getSnapshot().toastOpen) {
      throw new Error("tour dialog did not close from a public action");
    }
    steps.push("action: close toast");
    return Object.freeze({ steps: Object.freeze(steps), framesWritten: output.framesWritten });
  } finally {
    await showcase.close();
  }
}

async function clickAccessibleButton(showcase: ShowcaseApp, name: string): Promise<void> {
  const node = showcase.app.interaction.artifacts?.accessibility.nodes.find(
    (candidate) => candidate.role === "button" && candidate.name === name,
  );
  if (node?.id === undefined) throw new Error(`tour button is not accessible: ${name}`);
  const nodeId = BigInt(node.id);
  const region = showcase.app.interaction.artifacts?.hitRegions.find(
    (candidate) => candidate.ownerId === nodeId || candidate.targetId === nodeId,
  );
  if (region === undefined) throw new Error(`tour button is not hit-testable: ${name}`);
  for (const action of ["press", "release"] as const) {
    const result = await showcase.app.interaction.dispatchAsync({
      action,
      button: "primary",
      column: region.rect.column,
      delta: 0,
      modifiers: [],
      row: region.rect.row,
      routeGeneration: ROUTE_GENERATION,
      type: "mouse",
    });
    if (!result.ok) throw new Error(`tour pointer ${action} was rejected for ${name}`);
  }
  await showcase.app.whenIdle();
}

async function dispatchKey(showcase: ShowcaseApp, key: string): Promise<void> {
  const result = await showcase.app.interaction.dispatchAsync({
    key,
    modifiers: [],
    routeGeneration: ROUTE_GENERATION,
    type: "key",
  });
  if (!result.ok) throw new Error(`tour keyboard input was rejected: ${key}`);
  await showcase.app.whenIdle();
}

async function invokeAction(showcase: ShowcaseApp, commandId: string): Promise<void> {
  const action = showcase.model.actions[commandId];
  if (action === undefined) throw new Error(`tour action is missing: ${commandId}`);
  await action({
    actionId: commandId,
    commandId,
    inputRoute: "programmatic",
    nodeId: "showcase-tour",
  });
  await showcase.app.whenIdle();
}

class TourInput extends EventEmitter implements SytuiInputStream {
  readonly columns = 80;
  readonly isTTY = true;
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

class TourOutput extends EventEmitter implements SytuiOutputStream {
  readonly columns = 80;
  readonly isTTY = true;
  readonly rows = 32;
  framesWritten = 0;

  write(_bytes: Uint8Array): boolean {
    this.framesWritten += 1;
    return true;
  }
}

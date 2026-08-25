import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";
import { Button } from "@sytui/ui";

import { createApp, staticSource, type SytuiInteractionArtifacts } from "../src/index.ts";

const resourceProfile = {
  profileId: "public-artifacts-test",
  revision: "0.1" as const,
  memoryBytes: 1_048_576,
  stackBytes: 65_536,
  executionMicros: 100_000,
  hostCallMicros: 10_000,
  messageBytes: 1_048_576,
  sceneNodes: 256,
  sceneDepth: 32,
  pendingTasks: 8,
  eventsPerSecond: 100,
  outputBytes: 1_048_576,
  terminalOperations: 4_096,
  writeBoundaries: 4_096,
  persistentStateBytes: 0,
  restartsPerMinute: 3,
};

class TestInput extends EventEmitter {
  readonly isTTY = true;
  readonly columns = 20;
  readonly rows = 4;
  isRaw = false;

  setRawMode(enabled: boolean): this {
    this.isRaw = enabled;
    return this;
  }

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }
}

class TestOutput extends EventEmitter {
  readonly isTTY = true;
  readonly columns = 20;
  readonly rows = 4;

  write(): boolean {
    return true;
  }
}

function requireArtifacts(value: SytuiInteractionArtifacts | null): SytuiInteractionArtifacts {
  if (value === null) throw new Error("interaction artifacts missing");
  return value;
}

describe("public interaction artifacts", () => {
  it("publishes a detached immutable snapshot", async () => {
    const app = createApp({
      source: staticSource(Button({ id: 41n, commandId: "artifact.activate", children: "ready" })),
      advanced: {
        input: new TestInput(),
        output: new TestOutput(),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        resourceProfile,
      },
    });

    await app.start();
    const first = requireArtifacts(app.interaction.artifacts);
    const second = requireArtifacts(app.interaction.artifacts);

    expect(second).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.accessibility)).toBe(true);
    expect(Object.isFrozen(first.bindings)).toBe(true);
    expect(Object.isFrozen(first.hitRegions)).toBe(true);
    expect(Object.getPrototypeOf(first)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(first.accessibility)).toBe(Object.prototype);
    await app.close();
  });
});

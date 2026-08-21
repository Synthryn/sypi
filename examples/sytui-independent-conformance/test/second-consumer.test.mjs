import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { createApp, createSytuiRenderRoot } from "sytui";

import { createCounterSource } from "../dist/second-consumer.js";

const { CommandRegistry, EventDispatcher, FocusManager, HitTester } = await import("@sytui/core");
const {
  Dialog,
  DialogController,
  Input,
  List,
  ListController,
  Popover,
  Stack,
  Table,
  TableController,
  Tabs,
  TabsController,
  Text,
  TextInputController,
} = await import("@sytui/ui");

const RESOURCE_PROFILE = {
  profileId: "second-consumer",
  revision: "0.1",
  memoryBytes: 1_048_576,
  stackBytes: 65_536,
  executionMicros: 100_000,
  hostCallMicros: 10_000,
  messageBytes: 1_048_576,
  sceneNodes: 128,
  sceneDepth: 16,
  pendingTasks: 8,
  eventsPerSecond: 100,
  outputBytes: 1_048_576,
  terminalOperations: 4_096,
  writeBoundaries: 4_096,
  persistentStateBytes: 0,
  restartsPerMinute: 3,
};

function incrementCounter(source, invocation) {
  if (invocation.commandId === "counter.increment") source.increment();
}

class FakeInput extends EventEmitter {
  isTTY = true;
  isRaw = false;
  rawModeCalls = [];

  pause() {
    return this;
  }

  resume() {
    return this;
  }

  setRawMode(enabled) {
    this.isRaw = enabled;
    this.rawModeCalls.push(enabled);
    return this;
  }
}

class FakeOutput extends EventEmitter {
  isTTY = true;
  columns = 24;
  rows = 8;
  writes = [];

  write(bytes) {
    this.writes.push(...bytes);
    return true;
  }
}

function isPointerRegion(candidate) {
  return (
    candidate.visible &&
    candidate.pointerEvents === "auto" &&
    candidate.rect.width > 0 &&
    candidate.rect.height > 0
  );
}

function mouseReport(region, release = false) {
  const suffix = release ? "m" : "M";
  return `\u001b[<0;${region.rect.column + 1};${region.rect.row + 1}${suffix}`;
}

test("mounts an independent TSX consumer and keeps keyboard and mouse parity", async () => {
  const source = createCounterSource();
  const input = new FakeInput();
  const output = new FakeOutput();
  const runtime = createApp({
    environment: {
      inputIsTTY: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-256color",
    },
    input,
    interactionOptions: {
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onCommand: (invocation) => incrementCounter(source, invocation),
    },
    output,
    resourceProfile: RESOURCE_PROFILE,
    source,
    render: { defaultViewport: { columns: 24, rows: 8 } },
  });

  await runtime.app.start();
  assert.equal(source.getSnapshot().count, 0);
  assert.equal(runtime.app.snapshot.framesWritten, 1);
  assert.ok(output.writes.length > 0);

  const keyboardStep = runtime.app.app.step();
  input.emit("data", Uint8Array.from([0x0d]));
  const keyboard = await keyboardStep;
  assert.equal(keyboard.outcome, "events");
  await runtime.app.whenIdle();
  assert.equal(source.getSnapshot().count, 1);

  const region = runtime.interaction.artifacts?.hitRegions.find(isPointerRegion);
  assert.ok(region);
  const mouseStep = runtime.app.app.step();
  input.emit(
    "data",
    new TextEncoder().encode(`${mouseReport(region)}${mouseReport(region, true)}`),
  );
  const mouse = await mouseStep;
  assert.equal(mouse.outcome, "events");
  await runtime.app.whenIdle();
  assert.equal(source.getSnapshot().count, 2);

  output.columns = 20;
  output.rows = 7;
  const framesBeforeResize = runtime.app.snapshot.framesWritten;
  const resizeStep = runtime.app.app.step();
  output.emit("resize");
  const resize = await resizeStep;
  assert.equal(resize.outcome, "events");
  await runtime.app.whenIdle();
  assert.deepEqual(runtime.interaction.snapshot.viewport, { columns: 20, rows: 7 });
  assert.equal(runtime.app.snapshot.framesWritten, framesBeforeResize + 1);

  const framesBeforeRepaint = runtime.app.snapshot.framesWritten;
  source.increment();
  await runtime.app.whenIdle();
  assert.equal(runtime.app.snapshot.framesWritten, framesBeforeRepaint + 1);

  await runtime.app.close();
  assert.equal(runtime.app.snapshot.state, "closed");
  assert.deepEqual(input.rawModeCalls, [true, false]);
  assert.equal(input.listenerCount("data"), 0);
  assert.equal(output.listenerCount("resize"), 0);
});

test("renders controller-backed public widgets for a second consumer", () => {
  const tabs = new TabsController({
    items: [
      { id: "summary", label: "summary" },
      { id: "output", label: "output" },
    ],
  });
  const list = new ListController({
    items: [
      { id: "one", label: "one" },
      { id: "two", label: "two" },
    ],
  });
  const table = new TableController({ items: [{ id: "job", label: "job" }] });
  const input = new TextInputController({ value: "filter" });
  const dialog = new DialogController();
  const popover = new DialogController();
  assert.equal(dialog.open("public-button").ok, true);
  assert.equal(popover.open("public-button").ok, true);

  const rendered = createSytuiRenderRoot({
    defaultViewport: { columns: 48, rows: 16 },
  })(
    Stack({
      children: [
        Tabs({
          id: "public-tabs",
          controller: tabs,
          items: [
            { id: "summary", label: "summary" },
            { id: "output", label: "output" },
          ],
        }),
        Input({ id: "public-input", controller: input, label: "filter" }),
        List({
          id: "public-list",
          controller: list,
          label: "files",
          items: [
            { id: "one", label: "one" },
            { id: "two", label: "two" },
          ],
        }),
        Table({
          id: "public-table",
          controller: table,
          label: "jobs",
          columns: [{ id: "name", label: "name" }],
          rows: [{ id: "job", cells: ["build"] }],
        }),
        Dialog({
          id: "public-dialog",
          controller: dialog,
          label: "confirm",
          children: Text({ text: "continue" }),
        }),
        Popover({
          id: "public-popover",
          controller: popover,
          label: "commands",
          children: Text({ text: "run" }),
        }),
      ],
    }),
    {
      events: [],
      interaction: {
        focusedNodeId: null,
        terminalFocused: true,
        viewport: { columns: 48, rows: 16 },
      },
      previousFrame: null,
      reason: "initial",
    },
  );
  const semanticNames = new Set(
    rendered.artifacts.accessibility.nodes.map((node) => node.name).filter(Boolean),
  );
  for (const name of ["tabs", "filter", "files", "jobs", "confirm", "commands"])
    assert.equal(semanticNames.has(name), true, name);
  assert.equal(
    rendered.artifacts.accessibility.nodes.some((node) => node.value === "filter"),
    true,
  );
  assert.equal(
    rendered.artifacts.focusScopes.some((scope) => scope.modal === true),
    true,
  );
});

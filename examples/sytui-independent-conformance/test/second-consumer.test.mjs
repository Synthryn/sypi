import assert from "node:assert/strict";
import { test } from "node:test";

import { createApp, InputInteractionHost, InputParser } from "@sytui/host-node";
import { renderElement } from "@sytui/jsx";

import { createCounterRenderer, createCounterSource } from "../dist/second-consumer.js";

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

const HASH = "a".repeat(64);
const ROUTE = {
  routeId: "second-consumer-route",
  routeGeneration: "1",
  observedAt: "1",
  topology: [
    {
      kind: "terminal",
      name: "second-consumer-terminal",
      version: "0.1",
      configurationHash: HASH,
    },
  ],
};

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

function isPointerRegion(candidate) {
  return (
    candidate.visible &&
    candidate.pointerEvents === "auto" &&
    candidate.rect.width > 0 &&
    candidate.rect.height > 0
  );
}

function parsedInput(...chunks) {
  const parser = new InputParser({ routeGeneration: ROUTE.routeGeneration });
  return chunks.flatMap((chunk, index) => parser.feed(chunk, { atMs: index + 1 }));
}

function mouseReport(region, release = false) {
  const suffix = release ? "m" : "M";
  return `\u001b[<0;${region.rect.column + 1};${region.rect.row + 1}${suffix}`;
}

function fixture(events) {
  const acceptedRoute = {
    kind: "posix-tty",
    route: ROUTE,
    profile: { kind: "posix-tty", revision: "0.1", terminfoProfile: "xterm-256color" },
    open: {
      kind: "open-posix-tty",
      revision: "0.1",
      routeId: ROUTE.routeId,
      routeGeneration: ROUTE.routeGeneration,
      profile: { kind: "posix-tty", revision: "0.1", terminfoProfile: "xterm-256color" },
    },
    teardown: {
      kind: "close-posix-tty-handle",
      revision: "0.1",
      routeId: ROUTE.routeId,
      routeGeneration: ROUTE.routeGeneration,
    },
  };
  const snapshot = {
    acceptedRoute,
    capabilities: { capabilities: { routeGeneration: "1", evidence: [] } },
    session: { mode: { epoch: "1" } },
  };
  const reads = [...events, { outcome: "eof" }];
  const writes = [];
  const host = {
    snapshot,
    open: async () => snapshot,
    read: async () => ({
      outcome: "events",
      events: reads.shift() ?? [],
    }),
    write: async (transaction) => {
      writes.push(transaction);
      return { session: { outcome: "completed" } };
    },
    close: async () => ({ outcome: "closed" }),
  };
  return { host, writes };
}

test("mounts an independent TSX consumer and keeps keyboard and mouse parity", async () => {
  const source = createCounterSource();
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  const hostEvents = parsedInput("\r");
  const fixtureState = fixture([hostEvents]);
  const interaction = new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onCommand: (invocation) => incrementCounter(source, invocation),
  });
  const app = createApp({
    host: fixtureState.host,
    interaction,
    profile: { kind: "plain" },
    resourceProfile: RESOURCE_PROFILE,
    source,
    renderRoot: createCounterRenderer(),
  });

  await app.start();
  assert.equal(source.getSnapshot().count, 0);
  assert.equal(app.snapshot.framesWritten, 1);

  await app.app.step();
  await app.whenIdle();
  assert.equal(source.getSnapshot().count, 1);
  assert.ok(fixtureState.writes.some((transaction) => transaction.targetFrameId === "2"));

  const region = interaction.artifacts?.hitRegions.find(isPointerRegion);
  assert.ok(region);
  const mouseEvents = parsedInput(mouseReport(region), mouseReport(region, true));
  fixtureState.host.read = async () => ({
    outcome: "events",
    events: mouseEvents,
  });
  await app.app.step();
  await app.whenIdle();
  assert.equal(source.getSnapshot().count, 2);

  await app.close();
  assert.equal(app.snapshot.state, "closed");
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

  const rendered = renderElement(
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
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 48, rows: 16 },
    },
  );
  assert.ok(rendered.ok);
  const semanticNames = new Set(
    rendered.value.result.accessibility.nodes.map((node) => node.name).filter(Boolean),
  );
  for (const name of ["tabs", "filter", "files", "jobs", "confirm", "commands"])
    assert.equal(semanticNames.has(name), true, name);
  assert.equal(
    rendered.value.scene.nodes.some((node) => node.props.value === "filter"),
    true,
  );
  assert.equal(
    rendered.value.result.focusScopes.some((scope) => scope.modal === true),
    true,
  );
});

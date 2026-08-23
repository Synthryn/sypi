import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAgentConsoleApp } from "../dist/index.js";

const ROUTE_GENERATION = "1";
const VIEWPORT = Object.freeze({ columns: 80, rows: 32 });

class FakeInput extends EventEmitter {
  columns = VIEWPORT.columns;
  rows = VIEWPORT.rows;
  isTTY = true;
  isRaw = false;
  paused = false;
  rawCalls = [];

  pause() {
    this.paused = true;
    return this;
  }

  resume() {
    this.paused = false;
    return this;
  }

  setRawMode(enabled) {
    this.rawCalls.push(enabled);
    this.isRaw = enabled;
    return this;
  }
}

class FakeOutput extends EventEmitter {
  columns = VIEWPORT.columns;
  rows = VIEWPORT.rows;
  isTTY = true;
  writes = [];

  write(bytes) {
    this.writes.push(Uint8Array.from(bytes));
    return true;
  }

  text() {
    return new TextDecoder().decode(concatBytes(this.writes));
  }
}

class FakeTerminal {
  constructor() {
    this.input = new FakeInput();
    this.output = new FakeOutput();
  }

  async waitForDataListener() {
    for (let attempt = 0; attempt < 32; attempt += 1) {
      if (this.input.listenerCount("data") === 1) return;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error("fake terminal input listener did not attach");
  }

  send(value) {
    this.input.emit("data", typeof value === "string" ? Buffer.from(value) : value);
  }

  resize(columns, rows) {
    this.input.columns = columns;
    this.input.rows = rows;
    this.output.columns = columns;
    this.output.rows = rows;
    this.output.emit("resize");
  }

  eof() {
    this.input.emit("end");
  }
}

void test("keeps the public app path interactive and restores the terminal", async () => {
  const terminal = new FakeTerminal();
  let app;
  const readEvents = [];
  const create = () =>
    createAgentConsoleApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: terminal.input,
        output: terminal.output,
        onRead: (receipt) => {
          readEvents.push(...receipt.events);
          closeOnQ(app, receipt.events);
        },
      },
    });

  app = create();
  await app.app.start();
  assert.equal(app.app.snapshot.state, "active");
  assert.deepEqual(app.app.interaction.snapshot.viewport, VIEWPORT);
  assert.equal(terminal.output.text().includes("\u001b[?1049h"), true);

  app.model.appendStreamChunk("streamed ");
  app.model.appendStreamChunk("output\n");
  app.model.flushStream();
  assert.equal(
    app.model.controllers.transcript.snapshot.entries.at(-1)?.content,
    "streamed output",
  );

  const editor = await clickAccessible(app, "run note");
  assert.equal(editor.ok, true);
  await dispatch(app, { type: "text", text: " note", routeGeneration: ROUTE_GENERATION });
  await dispatch(app, {
    type: "paste",
    text: "\nfrom paste",
    routeGeneration: ROUTE_GENERATION,
  });
  assert.match(app.model.controllers.editor.snapshot.value, /from paste/u);

  await clickOwner(app, 5n);
  assert.equal(app.model.source.getSnapshot().paletteOpen, true);
  const paletteSearch = await clickAccessible(app, "command search");
  assert.equal(paletteSearch.ok, true);
  await dispatch(app, {
    type: "text",
    text: "save",
    routeGeneration: ROUTE_GENERATION,
  });
  assert.equal(app.model.controllers.paletteQuery.snapshot.value, "save");
  assert.equal(
    app.app.interaction.artifacts?.accessibility.nodes.some((node) => node.name === "save note"),
    true,
  );
  await app.model.actions["command-palette.execute"]({
    actionId: "command.save",
    commandId: "command-palette.execute",
    inputRoute: "programmatic",
    nodeId: "command.save",
  });
  await app.app.whenIdle();
  assert.equal(app.model.source.getSnapshot().paletteOpen, false);

  await clickOwner(app, 6n);
  assert.equal(app.model.controllers.dialog.snapshot.open, true);
  await dispatch(app, {
    type: "key",
    key: "Escape",
    modifiers: [],
    routeGeneration: ROUTE_GENERATION,
  });
  assert.equal(app.model.controllers.dialog.snapshot.open, false);

  await clickOwner(app, 6n);
  await clickOwner(app, 32n);
  assert.equal(app.model.controllers.dialog.snapshot.open, false);
  assert.equal(app.model.source.getSnapshot().status, "saved");

  const running = app.app.run();
  await terminal.waitForDataListener();
  terminal.resize(40, 8);
  terminal.send("q");
  const receipt = await running;
  assert.equal(receipt.outcome, "closed");
  assert.equal(readEvents.some(isResizeEvent), true);
  assert.equal(readEvents.some(isQTextEvent), true);
  assert.equal(app.app.snapshot.state, "closed");
  assert.deepEqual(terminal.input.rawCalls, [true, false]);
  assert.equal(terminal.input.listenerCount("data"), 0);
  assert.equal(terminal.output.listenerCount("resize"), 0);
  assert.equal(terminal.output.text().includes("\u001b[?1049l"), true);
  assert.equal((await app.close()).outcome, "closed");
});

for (const scenario of [
  { name: "q", input: "q", outcome: "closed" },
  { name: "Ctrl-C", input: "\u0003", outcome: "closed" },
  { name: "EOF", input: null, outcome: "eof" },
]) {
  void test(`closes and restores after ${scenario.name}`, async () => {
    const terminal = new FakeTerminal();
    let app;
    const readEvents = [];
    app = createAgentConsoleApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: terminal.input,
        output: terminal.output,
        onRead: (receipt) => {
          readEvents.push(...receipt.events);
          closeOnQ(app, receipt.events);
        },
      },
    });
    await app.app.start();
    const running = app.app.run();
    await terminal.waitForDataListener();
    sendScenarioInput(terminal, scenario.input);
    const receipt = await running;

    assert.equal(receipt.outcome, scenario.outcome);
    assert.equal(readEvents.length, 1);
    assert.equal(app.app.snapshot.state, "closed");
    assert.deepEqual(terminal.input.rawCalls, [true, false]);
    assert.equal(terminal.input.listenerCount("data"), 0);
    assert.equal(terminal.output.listenerCount("resize"), 0);
    assert.equal(terminal.output.text().includes("\u001b[?1049l"), true);
    assert.equal((await app.close()).outcome, "closed");
  });
}

async function dispatch(app, event) {
  const result = await app.app.interaction.dispatchAsync(event);
  if (!result.ok) throw new Error(result.error.remedy);
  await app.app.whenIdle();
  return result;
}

async function clickOwner(app, ownerId) {
  const artifacts = app.app.interaction.artifacts;
  const region = artifacts?.hitRegions.find((candidate) => candidate.ownerId === ownerId);
  if (region === undefined) throw new Error(`missing hit region for ${ownerId.toString()}`);
  const input = {
    button: "primary",
    column: region.rect.column,
    delta: 0,
    modifiers: [],
    row: region.rect.row,
  };
  await dispatch(app, {
    ...input,
    action: "press",
    type: "mouse",
    routeGeneration: ROUTE_GENERATION,
  });
  return dispatch(app, {
    ...input,
    action: "release",
    type: "mouse",
    routeGeneration: ROUTE_GENERATION,
  });
}

async function clickAccessible(app, name) {
  const artifacts = app.app.interaction.artifacts;
  const node = artifacts?.accessibility.nodes.find((candidate) => candidate.name === name);
  if (node === undefined) throw new Error(`missing accessibility node ${name}`);
  const nodeId = BigInt(node.id);
  const region = artifacts?.hitRegions.find(
    (candidate) => candidate.ownerId === nodeId || candidate.targetId === nodeId,
  );
  if (region === undefined) throw new Error(`missing hit region for ${name}`);
  const input = {
    button: "primary",
    column: region.rect.column,
    delta: 0,
    modifiers: [],
    row: region.rect.row,
  };
  await dispatch(app, {
    ...input,
    action: "press",
    type: "mouse",
    routeGeneration: ROUTE_GENERATION,
  });
  return dispatch(app, {
    ...input,
    action: "release",
    type: "mouse",
    routeGeneration: ROUTE_GENERATION,
  });
}

function concatBytes(chunks) {
  const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function closeOnQ(app, events) {
  if (!events.some((event) => event.type === "text" && event.text === "q")) return;
  const close = app?.app.close();
  if (close !== undefined) void close.catch(() => undefined);
}

function isResizeEvent(event) {
  return event.type === "resize";
}

function isQTextEvent(event) {
  return event.type === "text" && event.text === "q";
}

function sendScenarioInput(terminal, input) {
  if (input === null) terminal.eof();
  else terminal.send(input);
}

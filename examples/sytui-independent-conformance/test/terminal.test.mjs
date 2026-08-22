import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { createShellTerminal, main, runShellTerminal } from "../dist/demo.js";

class FakeInput extends EventEmitter {
  isTTY = true;
  isRaw = false;
  rawModeCalls = [];
  resumeCalls = 0;
  pauseCalls = 0;
  onResume = null;

  pause() {
    this.pauseCalls += 1;
    return this;
  }

  resume() {
    this.resumeCalls += 1;
    this.onResume?.();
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
  columns = 80;
  rows = 24;
  writes = [];

  write(bytes) {
    this.writes.push(...bytes);
    return true;
  }
}

const INTERACTIVE_ENVIRONMENT = { noColor: false, term: "xterm-256color" };

function waitFor(predicate) {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(
      () => reject(new Error("timed out waiting for terminal app")),
      2_000,
    );
    const check = () => {
      if (predicate()) {
        clearTimeout(deadline);
        resolve();
        return;
      }
      setImmediate(check);
    };
    check();
  });
}

function findHitRegion(rendered, targetId) {
  const nodes = new Map(rendered.scene.nodes.map((node) => [node.id.toString(), node]));
  const pending = [targetId.toString()];
  const visited = new Set();
  while (pending.length > 0) {
    const nodeId = pending.shift();
    if (nodeId === undefined || visited.has(nodeId)) continue;
    visited.add(nodeId);
    const region = rendered.hitRegions.find(
      (candidate) =>
        candidate.targetId === BigInt(nodeId) &&
        candidate.rect.width > 0 &&
        candidate.rect.height > 0,
    );
    if (region !== undefined) return region;
    const node = nodes.get(nodeId);
    if (node !== undefined) pending.push(...node.children.map((childId) => childId.toString()));
  }
  return undefined;
}

function mouseReport(region, release = false) {
  const suffix = release ? "m" : "M";
  return `\u001b[<0;${region.rect.column + 1};${region.rect.row + 1}${suffix}`;
}

function outputText(output) {
  return new TextDecoder().decode(Uint8Array.from(output.writes));
}

function countOccurrences(value, needle) {
  let count = 0;
  let offset = 0;
  while (true) {
    const found = value.indexOf(needle, offset);
    if (found < 0) return count;
    count += 1;
    offset = found + needle.length;
  }
}

function assertTerminalRestored(input, output) {
  const bytes = outputText(output);
  assert.deepEqual(input.rawModeCalls, [true, false]);
  assert.equal(input.listenerCount("data"), 0);
  assert.equal(input.listenerCount("end"), 0);
  assert.equal(input.listenerCount("error"), 0);
  assert.equal(input.listenerCount("close"), 0);
  assert.equal(output.listenerCount("resize"), 0);
  for (const sequence of [
    "\u001b[?1049h",
    "\u001b[?1002h",
    "\u001b[?1006h",
    "\u001b[?2004h",
    "\u001b[?25l",
    "\u001b[?2004l",
    "\u001b[?1006l",
    "\u001b[?1002l",
    "\u001b[?1049l",
  ]) {
    if (sequence === "\u001b[?25l") {
      assert.ok(countOccurrences(bytes, sequence) >= 1, sequence);
    } else {
      assert.equal(countOccurrences(bytes, sequence), 1, sequence);
    }
  }
  assert.ok(countOccurrences(bytes, "\u001b[?25h") >= 1, "cursor is restored");
}

function errorMessage(error) {
  return error?.message ?? "";
}

function terminalReady(input, output) {
  return input.isRaw && output.writes.length > 0;
}

test("mounts the shell through the source-backed app facade", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    environment: INTERACTIVE_ENVIRONMENT,
    input,
    output,
    rawMode: true,
  });

  const snapshot = terminal.app.source.getSnapshot();
  assert.deepEqual(snapshot, terminal.shell.snapshot());
  assert.deepEqual(terminal.app.source.render(snapshot), snapshot);

  const started = await terminal.app.start();
  assert.equal(started.state, "active");
  assert.equal(terminal.app.snapshot.framesWritten, 1);
  await terminal.app.close();
  assert.equal(terminal.app.snapshot.state, "closed");
});

test("repaints one frame for a programmatic shell mutation", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    environment: INTERACTIVE_ENVIRONMENT,
    input,
    output,
    rawMode: true,
  });

  await terminal.app.start();
  assert.equal(terminal.app.snapshot.framesWritten, 1);

  const opened = await terminal.shell.openModal();
  assert.equal(opened.ok, true);
  await terminal.app.whenIdle();

  assert.equal(terminal.shell.snapshot().dialogOpen, true);
  assert.equal(terminal.app.snapshot.framesWritten, 2);
  await terminal.app.close();
});

test("repaints source state while the terminal read remains pending", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    environment: INTERACTIVE_ENVIRONMENT,
    input,
    output,
    rawMode: true,
  });
  const running = terminal.app.run();

  await waitFor(() => terminal.app.snapshot.state === "active");
  const before = terminal.app.snapshot;
  const changed = terminal.shell.setDataState({ kind: "loading", message: "loading jobs" });
  assert.equal(changed.ok, true);
  await terminal.app.whenIdle();

  assert.equal(terminal.app.snapshot.framesWritten, before.framesWritten + 1);
  assert.equal(terminal.app.snapshot.inputEvents, before.inputEvents);
  assert.equal(terminal.shell.snapshot().dataState.kind, "loading");
  const rendered = terminal.shell.render({ columns: 80, rows: 24 });
  assert.equal(rendered.ok, true);
  assert.ok(rendered.value.lines.some((line) => line.includes("loading jobs")));

  input.emit("end");
  const receipt = await running;
  assert.equal(receipt.outcome, "eof");
  assert.equal(terminal.app.snapshot.state, "closed");
});

test("runs the authored shell through stdio, parser, host, and frame writer", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    environment: INTERACTIVE_ENVIRONMENT,
    input,
    output,
    rawMode: true,
  });
  const running = terminal.app.run();

  await waitFor(() => terminal.app.snapshot.state === "active");
  assert.equal(terminal.app.snapshot.framesWritten, 1);
  assert.equal(input.isRaw, true);
  assert.ok(output.writes.length > 0);
  assert.ok(outputText(output).includes("\u001b[2J"));

  input.emit("data", "\t");
  await waitFor(() => terminal.app.snapshot.framesWritten === 2);
  assert.equal(terminal.shell.snapshot().tabIndex, 1);

  output.emit("resize", { columns: 40, rows: 12 });
  await waitFor(() => terminal.app.snapshot.framesWritten === 3);
  assert.deepEqual(terminal.shell.snapshot().viewport, { columns: 40, rows: 12 });

  input.emit("end");
  const receipt = await running;
  assert.equal(receipt.outcome, "eof");
  assert.equal(terminal.app.snapshot.state, "closed");
  assert.deepEqual(input.rawModeCalls, [true, false]);
  assert.equal(input.listenerCount("data"), 0);
  assert.ok(output.writes.length > 1);
});

test("does not arm terminal modes on redirected output", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  output.isTTY = undefined;
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    input,
    output,
    rawMode: true,
  });
  const running = terminal.app.run();

  await waitFor(() => terminal.app.snapshot.state === "active");
  input.emit("end");
  const receipt = await running;
  assert.equal(receipt.outcome, "eof");
  assert.deepEqual(input.rawModeCalls, []);
  const bytes = outputText(output);
  for (const sequence of [
    "\u001b[?1049h",
    "\u001b[?1002h",
    "\u001b[?1006h",
    "\u001b[?2004h",
    "\u001b[?25l",
    "\u001b[?2004l",
    "\u001b[?1006l",
    "\u001b[?1002l",
    "\u001b[?1049l",
  ]) {
    assert.equal(countOccurrences(bytes, sequence), 0, sequence);
  }
  assert.equal(bytes.includes("\u001b"), false);
  assert.equal(input.listenerCount("data"), 0);
});

test("uses host-derived ASCII and no-color defaults for TERM=dumb", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    environment: {
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "dumb",
    },
    input,
    output,
    rawMode: true,
  });
  const running = terminal.app.run();

  await waitFor(() => terminal.app.snapshot.state === "active");
  const rendered = terminal.shell.render({ columns: 80, rows: 24 });
  assert.equal(rendered.ok, true);
  assert.deepEqual(rendered.value.styleEnvironment, {
    ascii: true,
    colorDepth: "monochrome",
    colorScheme: "dark",
    mouse: false,
    noColor: true,
    reducedMotion: false,
  });
  assert.ok(rendered.value.lines.some((line) => line.includes("·")));
  assert.deepEqual(
    [
      ...new Set(
        rendered.value.frame.styles.map((style) => `${style.foreground}:${style.background}`),
      ),
    ],
    ["default:default"],
  );

  input.emit("end");
  const receipt = await running;
  assert.equal(receipt.outcome, "eof");
  assert.deepEqual(input.rawModeCalls, []);
  assert.equal(outputText(output).includes("\u001b"), false);
});

test("uses the output viewport for the initial frame", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  output.columns = 20;
  output.rows = 12;
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    environment: INTERACTIVE_ENVIRONMENT,
    input,
    output,
    rawMode: true,
  });
  const running = terminal.app.run();

  await waitFor(() => terminal.app.snapshot.state === "active");
  assert.deepEqual(terminal.shell.snapshot().viewport, { columns: 20, rows: 12 });
  input.emit("end");
  await running;
});

test("keeps mouse, modal focus, text cursor, resize, and EOF on one host", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    environment: INTERACTIVE_ENVIRONMENT,
    input,
    output,
    rawMode: true,
  });
  assert.equal(terminal.interaction, terminal.shell.interaction);
  const running = terminal.app.run();

  await waitFor(() => terminal.app.snapshot.state === "active");
  const initial = terminal.shell.render({ columns: 80, rows: 24 });
  assert.equal(initial.ok, true);
  const openNode = initial.value.scene.nodes.find((node) => node.semantics?.name === "open run");
  assert.ok(openNode);
  const openRegion = findHitRegion(initial.value, openNode.id);
  assert.ok(openRegion);

  input.emit("data", `${mouseReport(openRegion)}${mouseReport(openRegion, true)}`);
  await waitFor(() => terminal.app.snapshot.framesWritten === 2);
  assert.equal(terminal.shell.snapshot().dialogOpen, true);
  const modalFocus = terminal.shell.snapshot().focusedNodeId;
  assert.equal(modalFocus, initial.value.targets.dialog);

  input.emit("data", "\t");
  await new Promise((resolve) => setImmediate(resolve));
  const afterTabFrames = terminal.app.snapshot.framesWritten;
  assert.ok(afterTabFrames >= 2);
  assert.equal(terminal.shell.snapshot().tabIndex, 0);
  assert.equal(terminal.shell.snapshot().focusedNodeId, modalFocus);

  const modal = terminal.shell.render({ columns: 80, rows: 24 });
  assert.equal(modal.ok, true);
  const modalRegion = findHitRegion(modal.value, modal.value.targets.dialog);
  assert.ok(modalRegion);
  input.emit("data", `${mouseReport(modalRegion)}${mouseReport(modalRegion, true)}`);
  await waitFor(() => terminal.app.snapshot.framesWritten > afterTabFrames);
  assert.equal(terminal.shell.snapshot().dialogOpen, false);
  assert.equal(terminal.shell.snapshot().focusedNodeId, openNode.id);
  const afterModalFrames = terminal.app.snapshot.framesWritten;

  const afterModal = terminal.shell.render({ columns: 80, rows: 24 });
  assert.equal(afterModal.ok, true);
  const searchRegion = findHitRegion(afterModal.value, afterModal.value.targets.search);
  assert.ok(searchRegion);
  input.emit("data", `${mouseReport(searchRegion)}${mouseReport(searchRegion, true)}`);
  await waitFor(() => terminal.app.snapshot.framesWritten > afterModalFrames);
  const afterSearchFrames = terminal.app.snapshot.framesWritten;
  input.emit("data", "r");
  await waitFor(() => terminal.app.snapshot.framesWritten > afterSearchFrames);
  assert.equal(terminal.shell.snapshot().searchValue, "r");
  const typed = terminal.shell.render({ columns: 80, rows: 24 });
  assert.equal(typed.ok, true);
  assert.deepEqual(typed.value.frame.cursor, {
    column: searchRegion.rect.column + 1,
    row: searchRegion.rect.row,
    shape: "bar",
    visible: true,
  });

  output.emit("resize", { columns: 40, rows: 12 });
  await waitFor(() => terminal.app.snapshot.framesWritten > afterSearchFrames + 1);
  assert.deepEqual(terminal.shell.snapshot().viewport, { columns: 40, rows: 12 });

  input.emit("end");
  const receipt = await running;
  assert.equal(receipt.outcome, "eof");
  assert.equal(terminal.app.snapshot.state, "closed");
  assert.deepEqual(input.rawModeCalls, [true, false]);
  assert.equal(input.listenerCount("data"), 0);
});

test("quits from q and restores every stdio mode once", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    environment: INTERACTIVE_ENVIRONMENT,
    input,
    output,
    rawMode: true,
  });
  const running = terminal.app.run();

  await waitFor(() => terminal.app.snapshot.state === "active");
  input.emit("data", "q");
  const receipt = await running;
  assert.equal(receipt.outcome, "closed");
  assert.equal(receipt.error, null);
  assert.equal(terminal.app.snapshot.state, "closed");
  assertTerminalRestored(input, output);
});

test("reports stdio input failures instead of treating them as normal closure", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    environment: INTERACTIVE_ENVIRONMENT,
    input,
    output,
    rawMode: true,
  });
  const running = terminal.app.run();

  await waitFor(() => terminal.app.snapshot.state === "active");
  input.emit("error", new Error("injected read failure"));
  const receipt = await running;
  assert.equal(receipt.outcome, "unavailable");
  assert.equal(receipt.error?.code, "SYTUI_HOST_HANDLE_FAILURE");
  assert.match(errorMessage(receipt.error), /terminal handle operation failed/u);
  assert.equal(terminal.app.snapshot.state, "closed");
  assertTerminalRestored(input, output);
});

test("maps a normal close to a successful process exit", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  input.onResume = () => input.emit("data", "q");
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    await main({
      clock: { now: () => 1 },
      environment: INTERACTIVE_ENVIRONMENT,
      input,
      output,
      rawMode: true,
    });
    assert.equal(process.exitCode, 0);
  } finally {
    process.exitCode = previousExitCode;
  }
});

test("keeps q as text while the search field has focus", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    environment: INTERACTIVE_ENVIRONMENT,
    input,
    output,
    rawMode: true,
  });
  const running = terminal.app.run();

  await waitFor(() => terminal.app.snapshot.state === "active");
  const rendered = terminal.shell.render({ columns: 80, rows: 24 });
  assert.equal(rendered.ok, true);
  const searchRegion = findHitRegion(rendered.value, rendered.value.targets.search);
  assert.ok(searchRegion);
  input.emit("data", `${mouseReport(searchRegion)}${mouseReport(searchRegion, true)}`);
  await waitFor(() => terminal.app.snapshot.framesWritten === 2);
  input.emit("data", "q");
  await waitFor(() => terminal.app.snapshot.framesWritten === 3);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(terminal.app.snapshot.state, "active");
  assert.equal(terminal.shell.snapshot().searchValue, "q");

  input.emit("end");
  const receipt = await running;
  assert.equal(receipt.outcome, "eof");
  assert.equal(terminal.app.snapshot.state, "closed");
  assertTerminalRestored(input, output);
});

test("quits from Ctrl-C and restores every stdio mode once", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    environment: INTERACTIVE_ENVIRONMENT,
    input,
    output,
    rawMode: true,
  });
  const running = terminal.app.run();

  await waitFor(() => terminal.app.snapshot.state === "active");
  input.emit("data", "\u0003");
  const receipt = await running;
  assert.equal(receipt.outcome, "closed");
  assert.equal(receipt.error, null);
  assert.equal(terminal.app.snapshot.state, "closed");
  assertTerminalRestored(input, output);
});

test("restores stdio modes once when SIGINT or SIGTERM closes the runner", async () => {
  for (const signal of ["SIGINT", "SIGTERM"]) {
    const input = new FakeInput();
    const output = new FakeOutput();
    const running = runShellTerminal({
      clock: { now: () => 1 },
      environment: INTERACTIVE_ENVIRONMENT,
      input,
      output,
      rawMode: true,
    });

    await waitFor(() => terminalReady(input, output));
    await new Promise((resolve) => setImmediate(resolve));
    process.emit(signal);
    const receipt = await running;
    assert.equal(receipt.outcome, "closed", signal);
    assert.equal(receipt.error, null, signal);
    assertTerminalRestored(input, output);
  }
});

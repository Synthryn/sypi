import assert from "node:assert/strict";
import { test } from "node:test";

import { createShellTerminal } from "../dist/demo.js";
import {
  countOccurrences,
  createVirtualScreen,
  FakeInput,
  FakeOutput,
  findHitRegion,
  mouseReport,
  waitFor,
} from "./terminal-screen-helpers.mjs";

const VIEWPORTS = [
  [20, 12],
  [40, 12],
  [80, 24],
  [120, 24],
];

const INTERACTIVE_ENVIRONMENT = { noColor: false, term: "xterm-256color" };

test("reconstructs the public shell screen through terminal app input", async () => {
  for (const [columns, rows] of VIEWPORTS) {
    const input = new FakeInput();
    const output = new FakeOutput();
    output.columns = columns;
    output.rows = rows;
    const screen = createVirtualScreen(columns, rows);
    const terminal = createShellTerminal({
      clock: { now: () => 1 },
      environment: INTERACTIVE_ENVIRONMENT,
      input,
      output,
      rawMode: true,
    });
    const running = terminal.app.run();
    await waitFor(() => terminal.app.snapshot.state === "active");
    screen.apply(Uint8Array.from(output.writes));

    const initial = screen.snapshot();
    const initialRender = terminal.shell.render({ columns, rows });
    assert.equal(initialRender.ok, true, `${columns}x${rows} initial render`);
    if (!initialRender.ok) continue;
    assert.equal(initial.cursor.visible, false, `${columns}x${rows} initial cursor`);
    assert.match(initial.rows.join("\n"), /sytui/u);
    assert.match(initial.rows.join("\n"), columns < 40 ? /files/u : /workspace overview/u);
    assert.ok((initial.rows.at(-1) ?? "").includes(legend(columns)));
    assertScreenProjection(initial.rows, initialRender.value.frame, `${columns}x${rows} initial`);

    await send(input, terminal, output, screen, "\t");
    const search = screen.snapshot();
    assert.equal(search.cursor.visible, true, `${columns}x${rows} input cursor`);
    assert.match(search.rows.join("\n"), /filter/u);
    await send(input, terminal, output, screen, "typed");
    const typed = screen.snapshot();
    assert.equal(terminal.shell.snapshot().searchValue, "typed");
    assert.match(typed.rows.join("\n"), /typed/u);
    const typedRender = terminal.shell.render({ columns, rows });
    assert.equal(typedRender.ok, true, `${columns}x${rows} typed render`);
    if (!typedRender.ok) continue;
    assertScreenProjection(typed.rows, typedRender.value.frame, `${columns}x${rows} typed`);

    await send(input, terminal, output, screen, "\t");
    const jobs = screen.snapshot();
    assert.equal(jobs.cursor.visible, false, `${columns}x${rows} cursor cleared`);
    assert.match(jobs.rows.join("\n"), /jobs/u);

    await send(input, terminal, output, screen, "\t");
    await send(input, terminal, output, screen, "\t");
    await send(input, terminal, output, screen, "\r");
    const modal = screen.snapshot();
    assert.equal(terminal.shell.snapshot().dialogOpen, true);
    assert.equal(modal.cursor.visible, false, `${columns}x${rows} modal cursor`);
    assert.match(modal.rows.join("\n"), /run details/u);
    assert.match(modal.rows.join("\n"), /esc close/u);
    assert.ok((modal.rows.at(-1) ?? "").includes(modalLegend(columns)));

    await send(input, terminal, output, screen, "\u001b[200~note\u001b[201~");
    const pasted = screen.snapshot();
    assert.equal(terminal.shell.snapshot().modalValue, "typednote");
    assert.match(pasted.rows.join("\n"), /note/u);
    const pastedRender = terminal.shell.render({ columns, rows });
    assert.equal(pastedRender.ok, true, `${columns}x${rows} pasted render`);
    if (!pastedRender.ok) continue;
    assertScreenProjection(pasted.rows, pastedRender.value.frame, `${columns}x${rows} pasted`);

    await send(input, terminal, output, screen, "\u001b\u001b");
    const closedModal = screen.snapshot();
    assert.equal(terminal.shell.snapshot().dialogOpen, false);
    assert.equal(closedModal.cursor.visible, false, `${columns}x${rows} closed modal cursor`);
    assert.doesNotMatch(closedModal.rows.join("\n"), /run details/u);

    input.emit("end");
    const receipt = await running;
    assert.equal(receipt.outcome, "eof");
    assert.equal(terminal.app.snapshot.state, "closed");
    assert.deepEqual(input.rawModeCalls, [true, false]);
    assert.equal(input.listenerCount("data"), 0);
  }
});

test("reconstructs redirected plain output without escape bytes", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  output.isTTY = undefined;
  output.columns = 20;
  output.rows = 12;
  const screen = createVirtualScreen(output.columns, output.rows);
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    input,
    output,
    rawMode: true,
  });
  const running = terminal.app.run();
  await waitFor(() => terminal.app.snapshot.state === "active");
  const bytes = Uint8Array.from(output.writes);
  assert.equal(bytes.includes(0x1b), false);
  screen.apply(bytes);
  const snapshot = screen.snapshot();
  assert.match(snapshot.rows.join("\n"), /sytui/u);
  assert.match(snapshot.rows.join("\n"), /files/u);
  assert.ok(snapshot.rows.some((row) => row.includes("tab 1-3 / filter")));

  input.emit("end");
  const receipt = await running;
  assert.equal(receipt.outcome, "eof");
  assert.equal(terminal.app.snapshot.state, "closed");
  assert.deepEqual(input.rawModeCalls, []);
});

test("renders mouse modal input before q teardown on a real TTY path", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  output.columns = 120;
  output.rows = 24;
  const screen = createVirtualScreen(output.columns, output.rows);
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    environment: INTERACTIVE_ENVIRONMENT,
    input,
    output,
    rawMode: true,
  });
  const running = terminal.app.run();
  await waitFor(() => terminal.app.snapshot.state === "active");
  screen.apply(Uint8Array.from(output.writes));

  const rendered = terminal.shell.render({ columns: 120, rows: 24 });
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  const openRun = rendered.value.scene.nodes.find((node) => node.semantics?.name === "open run");
  assert.ok(openRun);
  if (openRun === undefined) return;
  const openRegion = findHitRegion(rendered.value, openRun.id);
  assert.ok(openRegion);
  if (openRegion === undefined) return;

  await send(
    input,
    terminal,
    output,
    screen,
    `${mouseReport(openRegion)}${mouseReport(openRegion, true)}`,
  );
  assert.equal(terminal.shell.snapshot().dialogOpen, true);
  assert.match(screen.snapshot().rows.join("\n"), /run details/u);

  await send(input, terminal, output, screen, "\u001b[200~mouse note\u001b[201~");
  assert.equal(terminal.shell.snapshot().modalValue, "mouse note");
  assert.match(screen.snapshot().rows.join("\n"), /mouse note/u);

  await send(input, terminal, output, screen, "\u001b\u001b");
  assert.equal(terminal.shell.snapshot().dialogOpen, false);
  input.emit("end");
  const receipt = await running;
  assert.equal(receipt.outcome, "eof");
  assert.equal(terminal.app.snapshot.state, "closed");
  assert.deepEqual(input.rawModeCalls, [true, false]);
  assert.equal(input.listenerCount("data"), 0);
  assertModeTeardown(output);

  const quitInput = new FakeInput();
  const quitOutput = new FakeOutput();
  quitOutput.columns = 120;
  quitOutput.rows = 24;
  const quitTerminal = createShellTerminal({
    clock: { now: () => 1 },
    environment: INTERACTIVE_ENVIRONMENT,
    input: quitInput,
    output: quitOutput,
    rawMode: true,
  });
  const quitRunning = quitTerminal.app.run();
  await waitFor(() => quitTerminal.app.snapshot.state === "active");
  quitInput.emit("data", "q");
  const quitReceipt = await quitRunning;
  assert.equal(quitReceipt.outcome, "closed");
  assert.equal(quitReceipt.error, null);
  assert.equal(quitTerminal.app.snapshot.state, "closed");
  assert.deepEqual(quitInput.rawModeCalls, [true, false]);
  assert.equal(quitInput.listenerCount("data"), 0);
  assertModeTeardown(quitOutput);
});

function assertModeTeardown(output) {
  const bytes = new TextDecoder().decode(Uint8Array.from(output.writes));
  for (const sequence of [
    "\u001b[?1002h",
    "\u001b[?1006h",
    "\u001b[?2004h",
    "\u001b[?2004l",
    "\u001b[?1006l",
    "\u001b[?1002l",
  ]) {
    assert.equal(countOccurrences(bytes, sequence), 1, sequence);
  }
}

function assertScreenProjection(rows, frame, label) {
  const lines = Array.from({ length: frame.rows }, () =>
    Array.from({ length: frame.columns }, () => " "),
  );
  for (const span of frame.spans) {
    const line = lines[span.row];
    if (line === undefined) continue;
    for (const [offset, character] of [...span.text].entries()) {
      const column = span.startColumn + offset;
      if (column >= 0 && column < line.length) line[column] = character;
    }
  }
  for (const [rowIndex, cells] of lines.entries()) {
    const line = cells.join("").replace(/\s+$/u, "");
    if (line.length === 0) continue;
    assert.equal(
      rows[rowIndex]?.slice(0, line.length),
      line,
      `${label} row ${rowIndex + 1} preserves the authored line`,
    );
  }
}

async function send(input, terminal, output, screen, bytes) {
  const previousFrame = terminal.app.snapshot.framesWritten;
  const previousBytes = output.writes.length;
  input.emit("data", bytes);
  await waitFor(() => terminal.app.snapshot.framesWritten > previousFrame);
  screen.apply(Uint8Array.from(output.writes.slice(previousBytes)));
}

function legend(columns) {
  if (columns < 24) return "tab 1-3 / filter";
  if (columns < 60) return "tab focus 1-3 select enter run";
  return "tab focus   1-3 select   enter run   click select   / filter";
}

function modalLegend(columns) {
  if (columns < 24) return "esc close type";
  if (columns < 60) return "esc close type note";
  return "esc close   type note   click outside blocked";
}

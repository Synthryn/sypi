import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const packageRoot = join(import.meta.dirname, "..");
const contractDoc = readFileSync(join(packageRoot, "docs/sypi-takeover-contract.md"), "utf8");
const facade = await import("../dist/index.js");
const ui = await import("../dist/ui.js");

const CONTRACT = Object.freeze([
  Object.freeze({
    id: "startup",
    status: "covered",
    exports: Object.freeze(["createApp", "runApp"]),
  }),
  Object.freeze({
    id: "auth",
    status: "adapter-required",
    exports: Object.freeze(["createSytuiAuthAdapter"]),
  }),
  Object.freeze({
    id: "model",
    status: "covered",
    exports: Object.freeze(["createAppSource"]),
  }),
  Object.freeze({
    id: "session",
    status: "covered",
    exports: Object.freeze(["createApp"]),
  }),
  Object.freeze({
    id: "transcript",
    status: "covered",
    exports: Object.freeze(["Transcript", "Markdown", "AgentStream"]),
  }),
  Object.freeze({
    id: "tools",
    status: "covered",
    exports: Object.freeze(["StructuredToolParts"]),
  }),
  Object.freeze({
    id: "approvals",
    status: "covered",
    exports: Object.freeze(["ApprovalQueue", "ApprovalQueueController"]),
  }),
  Object.freeze({
    id: "questions",
    status: "covered",
    exports: Object.freeze(["QuestionQueue", "QuestionQueueController"]),
  }),
  Object.freeze({
    id: "settings",
    status: "adapter-required",
    exports: Object.freeze(["createSytuiSettingsSource"]),
  }),
  Object.freeze({ id: "extensions", status: "adapter-required", exports: Object.freeze([]) }),
  Object.freeze({
    id: "notifications",
    status: "covered",
    exports: Object.freeze(["Toast", "ToastStack", "StatusState"]),
  }),
  Object.freeze({
    id: "images",
    status: "covered",
    exports: Object.freeze(["Image", "Media"]),
  }),
  Object.freeze({
    id: "editor",
    status: "covered",
    exports: Object.freeze(["Editor", "DocumentEditor", "Input", "Composer"]),
  }),
  Object.freeze({
    id: "external-editor",
    status: "adapter-required",
    exports: Object.freeze(["createSytuiExternalEditorAdapter"]),
  }),
  Object.freeze({
    id: "terminal-owner",
    status: "covered",
    exports: Object.freeze(["createApp", "runApp"]),
  }),
  Object.freeze({
    id: "failure",
    status: "covered",
    exports: Object.freeze(["SytuiAppError", "FailureState"]),
  }),
  Object.freeze({
    id: "rollback",
    status: "adapter-required",
    exports: Object.freeze(["runSytuiTransaction"]),
  }),
  Object.freeze({
    id: "physical-routes",
    status: "deferred",
    exports: Object.freeze([]),
  }),
  Object.freeze({
    id: "mobile-accessibility",
    status: "deferred",
    exports: Object.freeze([]),
  }),
  Object.freeze({
    id: "trusted-performance",
    status: "deferred",
    exports: Object.freeze([]),
  }),
]);

const FACADE_EXPORTS = new Set(Object.keys(facade));
const UI_EXPORTS = new Set(Object.keys(ui));

function hasPublicRuntimeExport(name) {
  return FACADE_EXPORTS.has(name) || UI_EXPORTS.has(name);
}

function assertPublicRuntimeExport(name, surface) {
  const module = FACADE_EXPORTS.has(name) ? facade : ui;
  assert.equal(typeof module[name], "function", `${surface}: ${name} is not callable`);
}

class FakeInput {
  columns = 80;
  isRaw = false;
  isTTY = true;
  rows = 24;
  #listeners = new Map();
  readonlyRawMode = [];

  on(event, listener) {
    const listeners = this.#listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(event, listeners);
    return this;
  }

  removeListener(event, listener) {
    this.#listeners.get(event)?.delete(listener);
    return this;
  }

  pause() {
    return this;
  }

  resume() {
    return this;
  }

  setRawMode(enabled) {
    this.readonlyRawMode.push(enabled);
    this.isRaw = enabled;
    return this;
  }
}

class FakeOutput {
  columns = 80;
  isTTY = true;
  rows = 24;
  #listeners = new Map();
  writes = 0;

  on(event, listener) {
    const listeners = this.#listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(event, listeners);
    return this;
  }

  removeListener(event, listener) {
    this.#listeners.get(event)?.delete(listener);
    return this;
  }

  write(_bytes) {
    this.writes += 1;
    return true;
  }
}

test("keeps every SyPi takeover row documented with an explicit status", () => {
  assert.deepEqual(
    CONTRACT.map(({ id }) => id),
    [
      "startup",
      "auth",
      "model",
      "session",
      "transcript",
      "tools",
      "approvals",
      "questions",
      "settings",
      "extensions",
      "notifications",
      "images",
      "editor",
      "external-editor",
      "terminal-owner",
      "failure",
      "rollback",
      "physical-routes",
      "mobile-accessibility",
      "trusted-performance",
    ],
  );
  for (const { id, status } of CONTRACT) {
    assert.match(contractDoc, new RegExp(String.raw`\\| ${id} \\|[^\\n]*\\| ${status} \\|`, "u"));
  }
});

test("proves the covered takeover rows through public runtime exports", () => {
  for (const row of CONTRACT.filter(({ status }) => status === "covered")) {
    assert.ok(row.exports.length > 0, `${row.id}: covered row has no public witness`);
    for (const name of row.exports) {
      assert.equal(hasPublicRuntimeExport(name), true, `${row.id}: missing public export ${name}`);
      assertPublicRuntimeExport(name, row.id);
    }
  }
});

test("keeps adapter-required rows on typed public bridges", () => {
  for (const row of CONTRACT.filter(({ status }) => status === "adapter-required")) {
    for (const name of row.exports) {
      assert.equal(hasPublicRuntimeExport(name), true, `${row.id}: missing adapter export ${name}`);
      assertPublicRuntimeExport(name, row.id);
    }
  }
});

test("starts and closes a caller-owned app without leaking terminal ownership", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  const source = facade.createAppSource({
    initialState: { message: "ready" },
    render: (state) => ui.Text({ text: state.message }),
  });
  const app = facade.createApp({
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
      rawMode: true,
    },
    source,
  });

  const started = await app.start();
  assert.equal(started.state, "active");
  assert.equal(started.framesWritten, 1);
  assert.ok(output.writes > 0);

  const close = await app.close();
  assert.equal(close.outcome, "closed");
  assert.deepEqual(input.readonlyRawMode, [true, false]);
  assert.equal(app.snapshot.state, "closed");
});

test("keeps deferred rows fail-closed instead of inventing an equivalent API", () => {
  for (const row of CONTRACT.filter(({ status }) => status === "deferred")) {
    assert.deepEqual(row.exports, [], `${row.id}: deferred row must not claim an export`);
  }
  assert.equal("Terminal" in facade, false, "terminal ownership must remain a lifecycle contract");
});

test("composes the covered agent workflow surfaces through the public facade", () => {
  const children = [
    ui.Text({ text: "auth adapter" }),
    ui.Transcript({ entries: [] }),
    ui.AgentStream({ entries: [] }),
    ui.StructuredToolParts({ parts: [] }),
    ui.ApprovalQueue({ requests: [] }),
    ui.QuestionQueue({ pending: [], columns: 20 }),
    ui.Toast({ message: "ready" }),
    ui.FailureState({ message: "recoverable" }),
  ];
  const screen = ui.Panel({ label: "sypi takeover", children });
  const renderRoot = facade.createSytuiRenderRoot({
    defaultViewport: { columns: 80, rows: 24 },
  });
  const rendered = renderRoot(screen, {
    events: [],
    interaction: {
      focusedNodeId: null,
      terminalFocused: true,
      viewport: { columns: 80, rows: 24 },
    },
    previousFrame: null,
    reason: "initial",
  });
  const visibleText = rendered.frame.spans.map((span) => span.text).join("");
  assert.match(visibleText, /recoverable/u);
  assert.equal(rendered.frame.columns, 80);
  assert.equal(rendered.frame.rows, 24);
  assert.ok(rendered.artifacts?.accessibility.nodes.some((node) => node.name === "sypi takeover"));
});

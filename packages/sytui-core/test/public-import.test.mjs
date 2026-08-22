import assert from "node:assert/strict";
import test from "node:test";

const core = await import("@sytui/core");

const PUBLIC_FACTORIES = Object.freeze([
  "createAccessibilityBridge",
  "createMemoryHost",
  "createMemoryTerminal",
  "createSemanticHost",
  "createRetainedHost",
  "createStyleCompiler",
  "VirtualList",
  "renderVirtualList",
]);

test("compiled core entrypoint exposes public host and renderer factories", () => {
  for (const name of PUBLIC_FACTORIES) {
    assert.equal(typeof core[name], "function", `missing compiled @sytui/core export: ${name}`);
  }
});

test("compiled core entrypoint opens a host without a terminal handle", () => {
  const host = core.createMemoryHost(1n, { viewport: { columns: 20, rows: 4 } });
  const opened = host.open();
  assert.equal(opened.ok, true);
  assert.deepEqual(host.state.viewport, { columns: 20, rows: 4 });
});

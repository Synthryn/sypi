import assert from "node:assert/strict";
import test from "node:test";

const core = await import("@sytui/core");

const PUBLIC_FACTORIES = Object.freeze([
  "createAccessibilityBridge",
  "createMemoryHost",
  "createMemoryTerminal",
  "createSceneRenderCache",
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

test("compiled core entrypoint exposes the bounded render cache lifecycle", () => {
  const cache = core.createSceneRenderCache({ maxEntries: 1 });
  assert.equal(cache.maxEntries, 1);
  assert.equal(cache.size, 0);
  assert.equal(typeof cache.render, "function");
  assert.deepEqual(cache.stats, { bypasses: 0, evictions: 0, hits: 0, misses: 0 });
  cache.clear();
  assert.equal(cache.size, 0);
});

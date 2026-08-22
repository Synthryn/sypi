import assert from "node:assert/strict";
import test from "node:test";

const facade = await import("sytui");
const runtime = await import("sytui/jsx-runtime");
const devRuntime = await import("sytui/jsx-dev-runtime");
const ui = await import("sytui/ui");

test("compiled facade entrypoint exposes the application lifecycle", () => {
  assert.deepEqual(Object.keys(facade).toSorted(), [
    "DEFAULT_RESOURCE_PROFILE",
    "SytuiAppError",
    "createApp",
    "createAppSource",
    "createSytuiApp",
    "createSytuiRenderRoot",
    "formatSytuiError",
    "isSytuiError",
    "runApp",
    "runSytuiApp",
    "staticSource",
  ]);
  for (const name of [
    "createApp",
    "createSytuiApp",
    "createSytuiRenderRoot",
    "runApp",
    "runSytuiApp",
  ]) {
    assert.equal(typeof facade[name], "function", `missing compiled sytui export: ${name}`);
  }
  assert.equal(typeof facade.DEFAULT_RESOURCE_PROFILE, "object");
  assert.equal(typeof facade.createAppSource, "function");
  assert.equal(typeof facade.staticSource, "function");
});

test("compiled facade subpaths expose the supported authoring surfaces", () => {
  assert.equal(typeof runtime.jsx, "function");
  assert.equal(typeof runtime.jsxs, "function");
  assert.equal(typeof runtime.Fragment, "function");
  assert.equal(typeof devRuntime.jsxDEV, "function");
  assert.equal(typeof ui.Text, "function");
});

test("compiled facade entrypoint keeps implementation modules private", () => {
  for (const name of [
    "createFacadeInteractionHost",
    "createInputInteractionArtifactSnapshot",
    "createNodeTerminalApp",
    "renderElement",
    "TerminalAppError",
  ]) {
    assert.equal(name in facade, false, `private implementation leaked from sytui: ${name}`);
  }
});

import assert from "node:assert/strict";
import test from "node:test";

const facade = await import("sytui");

test("compiled facade entrypoint exposes the application lifecycle", () => {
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

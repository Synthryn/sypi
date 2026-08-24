import assert from "node:assert/strict";
import test from "node:test";

test("compiled ui entrypoint exposes the question queue", async () => {
  const ui = await import("../dist/index.js");
  assert.equal(typeof ui.QuestionQueue, "function");
  assert.equal(typeof ui.QuestionQueueController, "function");
  assert.equal(typeof ui.questionActionId, "function");
});

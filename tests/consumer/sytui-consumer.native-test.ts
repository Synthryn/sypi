import assert from "node:assert/strict";
import test from "node:test";

import { renderNode } from "../helpers/react-view.ts";

import { createElement } from "react";
import { createSytuiConsumerFixture } from "./sytui-consumer.fixture.tsx";

void test("public consumer survives input resize and disposal", async () => {
  const fixture = createSytuiConsumerFixture();
  const submitted: string[] = [];
  const renderer = renderNode(createElement(fixture.View), {
    viewport: { columns: 40, rows: 12 },
    actions: {
      "composer.submit": () => {
        submitted.push(fixture.draft.snapshot.value);
      },
    },
  });

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 40);
    assert.match(renderer.screen.captureText(), /The answer/u);

    const editor = renderer.screen.getByRole("textbox", { name: "Message input" });
    assert.ok(editor.nodeId);
    assert.equal((await renderer.user.clickTarget(editor)).ok, true);
    renderer.screen.assertFocus(editor.nodeId);

    assert.equal((await renderer.user.text("packed draft")).ok, true);
    assert.equal((await renderer.user.paste(" + paste")).ok, true);
    assert.equal(fixture.draft.snapshot.value, "packed draft + paste");
    assert.match(renderer.screen.captureText(), /packed draft \+ paste/u);

    const streamed = fixture.stream.appendText("assistant", "; streamed");
    assert.equal(streamed.ok, true);
    assert.equal((await renderer.user.idle()).ok, true);
    assert.match(renderer.screen.captureText(), /The answer; streamed/u);

    assert.equal((await renderer.user.resize({ columns: 54, rows: 16 })).ok, true);
    assert.equal(renderer.frame.columns, 54);
    const resizedEditor = renderer.screen.getByRole("textbox", { name: "Message input" });
    assert.equal(resizedEditor.nodeId, editor.nodeId);
    renderer.screen.assertFocus(editor.nodeId);
    assert.match(renderer.screen.captureText(), /packed draft \+ paste/u);

    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
    assert.deepEqual(submitted, ["packed draft + paste"]);

    const send = renderer.screen.getByRole("button", { name: "send" });
    assert.equal((await renderer.user.clickTarget(send)).ok, true);
    assert.deepEqual(submitted, ["packed draft + paste", "packed draft + paste"]);
    renderer.screen.assertFocus(editor.nodeId);
  } finally {
    assert.equal(renderer.dispose().ok, true);
  }

  assert.equal(renderer.snapshot.status, "disposed");
});

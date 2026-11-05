import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";

import { Text, createRoot } from "@sytui/react";
import { testRender } from "@sytui/testing";
import { TextInputController, type TextProps } from "sytui/ui";
import { createElement } from "react";
import { createReactView } from "./react-bridge.tsx";

const VIEWPORT = { columns: 40, rows: 8 };

function mount<State>(view: ReturnType<typeof createReactView<State>>) {
  const root = createRoot();
  root.render(createElement(view.Component, {}));
  return {
    root,
    renderer: testRender(root, { viewport: VIEWPORT, actionRegistry: root.actionRegistry }),
  };
}

void test("a view re-renders when its state source changes", async () => {
  const view = createReactView({
    initialState: "first",
    render: (state) => createElement(Text<Omit<TextProps, "children">>, { text: `state ${state}` }),
  });
  const { renderer } = mount(view);
  try {
    assert.ok(renderer.screen.captureText().includes("state first"));
    view.setState("second");
    await tick();
    assert.ok(renderer.screen.captureText().includes("state second"));
  } finally {
    renderer.dispose();
    view.dispose();
  }
});

void test("a view re-renders when a controller it reads notifies", async () => {
  const draft = new TextInputController({ multiline: true, maxLength: 64 });
  const view = createReactView({
    initialState: null,
    controllers: { draft },
    render: () =>
      createElement(Text<Omit<TextProps, "children">>, { text: `draft ${draft.snapshot.value}` }),
  });
  const { renderer } = mount(view);
  try {
    draft.setValue("typed");
    await tick();
    assert.ok(renderer.screen.captureText().includes("draft typed"));
  } finally {
    renderer.dispose();
    view.dispose();
  }
});

void test("a notification without a new snapshot still re-renders the view", async () => {
  let reads = 0;
  const view = createReactView({
    initialState: null,
    render: () => {
      reads += 1;
      return createElement(Text<Omit<TextProps, "children">>, { text: `reads ${reads}` });
    },
  });
  const { renderer } = mount(view);
  try {
    const before = reads;
    view.invalidate();
    await tick();
    assert.ok(reads > before);
  } finally {
    renderer.dispose();
    view.dispose();
  }
});

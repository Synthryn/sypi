import assert from "node:assert/strict";
import test from "node:test";

import { Text, createRoot } from "@sytui/react";
import type { TextProps } from "sytui/ui";
import type { UIElement } from "sytui";
import { createElement } from "react";
import { createReactView } from "./react-bridge.tsx";

const CONTEXT = { viewport: { columns: 40, rows: 8 } };

function texts(element: UIElement): string[] {
  const own = typeof element.props["text"] === "string" ? [element.props["text"]] : [];
  return [...own, ...element.children.flatMap(texts)];
}

function rootWithView() {
  const view = createReactView({
    initialState: 0,
    render: (state) => createElement(Text<Omit<TextProps, "children">>, { text: `view ${state}` }),
  });
  const root = createRoot();
  root.render(createElement(view.Component, {}));
  return { root, view, source: root.source };
}

void test("rendering a frame does not ask the host for the next frame", () => {
  const { root, view, source } = rootWithView();
  try {
    source.render(null, CONTEXT);
    let notifications = 0;
    const unsubscribe = source.subscribe(() => {
      notifications += 1;
    });
    // If a frame's own commit notified the host, an idle application would render forever and
    // starve queued pointer input.
    for (let frame = 0; frame < 3; frame += 1) source.render(null, CONTEXT);
    assert.equal(notifications, 0);
    unsubscribe();
  } finally {
    root.unmount();
    view.dispose();
  }
});

void test("a view whose source changes reaches the host and renders the new state", async () => {
  const { root, view, source } = rootWithView();
  try {
    assert.deepEqual(texts(source.render(null, CONTEXT)), ["view 0"]);
    let notifications = 0;
    const unsubscribe = source.subscribe(() => {
      notifications += 1;
    });
    view.setState(1);
    await view.whenIdle();
    assert.ok(notifications >= 1, "the host was asked for a frame");
    assert.deepEqual(texts(source.render(null, CONTEXT)), ["view 1"]);
    unsubscribe();
  } finally {
    root.unmount();
    view.dispose();
  }
});

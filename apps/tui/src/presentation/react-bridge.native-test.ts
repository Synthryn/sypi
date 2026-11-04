import assert from "node:assert/strict";
import test from "node:test";

import { Text, createRoot } from "@sytui/react";
import type { TextProps } from "sytui/ui";
import { createElement } from "react";
import {
  RootServicesProvider,
  createReactView,
  createRootServices,
  resolveRootSource,
} from "./react-bridge.tsx";

const CONTEXT = { viewport: { columns: 40, rows: 8 } };

function rootWithFrameView() {
  const services = createRootServices();
  const view = createReactView({
    initialState: 0,
    render: () => createElement(Text<Omit<TextProps, "children">>, { text: "frame view" }),
  });
  const root = createRoot();
  root.render(createElement(RootServicesProvider, { services }, createElement(view.Component, {})));
  const source = resolveRootSource(root, () => undefined, undefined, services);
  return { root, services, source };
}

void test("rendering a frame does not ask the host for the next frame", () => {
  const { root, source } = rootWithFrameView();
  try {
    source.render(null, CONTEXT);
    let notifications = 0;
    const unsubscribe = source.subscribe(() => {
      notifications += 1;
    });
    // Views re-render on every frame; if that commit notified the host, an idle
    // application would render forever and starve queued pointer input.
    for (let frame = 0; frame < 3; frame += 1) source.render(null, CONTEXT);
    assert.equal(notifications, 0);
    unsubscribe();
  } finally {
    root.unmount();
  }
});

void test("a view asking for a frame still reaches the host", () => {
  const { root, services, source } = rootWithFrameView();
  try {
    source.render(null, CONTEXT);
    let notifications = 0;
    const unsubscribe = source.subscribe(() => {
      notifications += 1;
    });
    services.requestFrame();
    assert.equal(notifications, 1);
    unsubscribe();
  } finally {
    root.unmount();
  }
});

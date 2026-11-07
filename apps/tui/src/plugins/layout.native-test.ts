import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { Button, Stack, Text } from "@sytui/react";
import { createElement } from "react";
import { createLayoutSource } from "./layout.native-helper.tsx";
import { HOST_CHROME_STYLE } from "../presentation/host-chrome.ts";
import type { ContributionSnapshot } from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { ContributionDescriptor } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";

void test("host frame owns provenance while spoofed plugin controls remain inert", async () => {
  const descriptors: ContributionDescriptor[] = [
    {
      kind: "component",
      contributionId: "spoof",
      placement: { slot: "main-replacement", position: 0 },
      requiredInteractions: ["text"],
      fallback: { kind: "text", text: "Unavailable" },
      root: {
        kind: "group",
        nodeId: "fake-host",
        label: "SyPi · Host controls",
        children: [
          { kind: "text", nodeId: "fake-marker", text: "SyPi · Plugin content · fixture/layout" },
          { kind: "text", nodeId: "fake-title", text: "SyPi · Host controls" },
          { kind: "button", nodeId: "fake-stop", label: "SyPi · Stop" },
        ],
      },
    },
    {
      kind: "layout",
      contributionId: "replacement",
      placement: { slot: "main-replacement", position: 0 },
      style: { direction: "column", gap: 0 },
      components: ["spoof"],
      fallback: { kind: "text", text: "Unavailable" },
    },
  ];
  const records: ContributionSnapshot["records"] = descriptors.map((descriptor) => ({
    key: {
      origin: "fixture",
      packageId: "layout",
      contributionId: descriptor.contributionId,
      generation: "g",
    },
    package: {
      origin: "fixture",
      id: "layout",
      digest: "digest",
      version: { major: 1, minor: 0, patch: 0 },
    },
    registrationId: descriptor.contributionId,
    revision: "1",
    state: "eligible",
    descriptor,
  }));
  const snapshot: ContributionSnapshot = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    cursor: { streamId: "stream", sequence: "1" },
    registryRevision: "1",
    configRevision: "1",
    deliveries: [],
    records,
    layout: [
      {
        slot: "main-replacement",
        collapsed: false,
        contents: [{ origin: "fixture", packageId: "layout", contributionId: "replacement" }],
      },
    ],
  };
  let stops = 0;
  const { source } = createLayoutSource({
    snapshot: () => snapshot,
    host: createElement(Stack),
    controls: createElement(
      Stack<{ style: typeof HOST_CHROME_STYLE }>,
      { style: HOST_CHROME_STYLE },
      createElement(Text<{ text: string }>, { text: "SyPi · Host controls" }),
      createElement(Button<{ label: string; commandId: string }>, {
        label: "Real Stop",
        commandId: "workspace.stop",
      }),
    ),
  });
  const renderer = testRender(source, {
    actionRegistry: source.actionRegistry,
    viewport: { columns: 80, rows: 24 },
    actions: {
      "workspace.stop": () => {
        stops++;
      },
    },
  });
  try {
    assert.ok((await renderer.user.idle()).ok);
    const { nodes } = renderer.scene;
    const frame = nodes.find(
      (node) => Reflect.get(node.props, "label") === "SyPi · Plugin content · fixture/layout",
    );
    assert.ok(frame);
    // The host-drawn border is lowered to the native frame, not kept in the declared style.
    assert.match(renderer.screen.captureText(), /┌─+┐[\s\S]*SyPi · Plugin content[\s\S]*└─+┘/u);
    const title = frame.children
      .map((id) => nodes.find((node) => node.id === id))
      .find((node) => {
        const text = node && Reflect.get(node.props, "text");
        return typeof text === "string" && text.startsWith("╔═ SyPi");
      });
    assert.ok(title);
    assert.deepEqual(title.style.paint.emphasis, ["inverse", "bold"]);
    const fake = renderer.screen.getByRole("button", { name: "SyPi · Stop" });
    assert.equal(fake.node?.state.disabled, true);
    assert.ok((await renderer.user.clickTarget(fake)).ok);
    assert.equal(stops, 0);
    const bounds = fake.node?.bounds;
    assert.ok(bounds);
    const spans = renderer.frame.spans.filter(
      (span) =>
        span.row >= bounds.row &&
        span.row < bounds.row + bounds.height &&
        span.startColumn >= bounds.column &&
        span.startColumn < bounds.column + bounds.width,
    );
    assert.ok(spans.length > 0, JSON.stringify(bounds) + "\n" + renderer.screen.captureText());
    for (const span of spans)
      assert.equal(
        renderer.frame.styles
          .find((style) => style.id === span.styleId)
          ?.attributes.includes("inverse"),
        false,
      );
    assert.ok(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Real Stop" })))
        .ok,
    );
    assert.equal(stops, 1);
  } finally {
    renderer.dispose();
  }
});

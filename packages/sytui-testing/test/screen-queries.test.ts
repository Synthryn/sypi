import { describe, expect, it } from "vitest";
import { Text, View } from "@sytui/jsx";

import {
  assertScreenFrame,
  assertScreenSemantic,
  createScreenQueries,
  renderComponent,
  screen,
  SCREEN_QUERY_LIMITS,
} from "../src/index.ts";

function fixture() {
  return View({
    children: [
      Text({ text: "Deploy now" }),
      View({
        children: Text({ text: "Deploy" }),
        id: 2n,
        semantics: { name: "Deploy", role: "button" },
      }),
    ],
    id: 1n,
    semantics: { name: "Workspace", role: "region" },
  });
}

describe("screen queries", () => {
  it("queries labels, roles, and visible text without a host handle", () => {
    const renderer = renderComponent(fixture, { viewport: { columns: 30, rows: 4 } });
    const queries = createScreenQueries(renderer);

    expect(queries.getByRole("button", { name: "Deploy" })).toMatchObject({
      name: "Deploy",
      nodeId: "2",
    });
    expect(queries.queryByLabel("Workspace")).toMatchObject({
      name: "Workspace",
      role: "region",
    });
    expect(queries.queryByLabel(/Deploy/u, { exact: false })).toMatchObject({
      name: "Deploy",
      role: "button",
    });
    expect(queries.getByText("Deploy now")).toMatchObject({ nodeId: null, text: "Deploy now" });
    expect(queries.queryByRole("dialog")).toBeNull();
    expect(() => queries.getByLabel("missing")).toThrow('screen: label "missing" not found');
    expect(screen(renderer).captureText()).toContain("Deploy now");

    expect(renderer.dispose().ok).toBe(true);
  });

  it("asserts bounded frame and semantic projections", () => {
    const renderer = renderComponent(fixture, { viewport: { columns: 30, rows: 4 } });
    const queries = createScreenQueries(renderer);

    queries.assertFrame({
      columns: 30,
      rows: 4,
      spanCount: renderer.frame.spans.length,
      text: "Deploy now\nDeploy",
    });
    queries.assertSemantic({
      focusedNodeId: null,
      names: ["Workspace", "Deploy"],
      nodeCount: 2,
      roles: ["region", "button"],
      selectedNodeIds: [],
      traceLength: 0,
    });
    assertScreenFrame(renderer, { frameHash: renderer.frame.frameHash });
    assertScreenSemantic(renderer, { revision: renderer.semantic.revision });

    expect(() => queries.assertFrame({ columns: 29 })).toThrow(
      "screen: frame columns expected 29 but received 30",
    );
    expect(() => queries.assertSemantic({ nodeCount: 1 })).toThrow(
      "screen: semantic node count expected 1 but received 2",
    );
    expect(SCREEN_QUERY_LIMITS.maxNodes).toBe(4_096);

    expect(renderer.dispose().ok).toBe(true);
  });

  it("rejects unbounded assertion input before walking artifacts", () => {
    const renderer = renderComponent(fixture);
    const queries = createScreenQueries(renderer);
    const oversized = "x".repeat(SCREEN_QUERY_LIMITS.maxText + 1);

    expect(() => queries.queryByText(oversized)).toThrow(
      `screen: query matcher exceeds ${SCREEN_QUERY_LIMITS.maxMatcherText} characters`,
    );
    expect(() => queries.assertSemantic({ names: [oversized] })).toThrow(
      `screen: semantic names exceeds ${SCREEN_QUERY_LIMITS.maxText} characters`,
    );

    expect(renderer.dispose().ok).toBe(true);
  });
});

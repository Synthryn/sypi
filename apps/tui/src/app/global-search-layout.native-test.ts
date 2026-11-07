import assert from "node:assert/strict";
import test from "node:test";
import { Stack, Text } from "@sytui/react";
import { createElement } from "react";
import { renderNodeSpied } from "../../../../tests/helpers/action-spy.ts";
import { createGlobalSearch } from "./global-search.tsx";

for (const [columns, rows] of [
  [140, 44],
  [80, 24],
] as const) {
  void test(`global search dialog fits the ${columns}x${rows} viewport`, async () => {
    const search = createGlobalSearch({
      peer: {
        listProfiles: () => [{ id: "default", label: "Default", revision: "1" }],
      },
      getContext: () => ({
        connectionId: "connection-1",
        profileId: "default",
        uiGeneration: "generation-1",
        connected: true,
      }),
      onSelectProfile: () => undefined,
    });
    const { renderer } = renderNodeSpied(
      createElement(
        Stack<{ direction: "column" }>,
        { direction: "column" },
        createElement(search.source.Component, {}),
        ...Array.from({ length: rows }, (_, i) =>
          createElement(Text<{ text: string }>, {
            key: i,
            text: `workspace row ${i} ${"x".repeat(columns - 20)}`,
          }),
        ),
      ),
      {
        viewport: { columns, rows },
      },
    );
    try {
      assert.equal(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Search" })))
          .ok,
        true,
      );
      await renderer.user.idle();
      const placements = renderer.native.applied.geometry?.placements ?? [];
      const rect = (role: "dialog" | "textbox" | "button", name: string) => {
        const nodeId = renderer.screen.getByRole(role, { name }).nodeId;
        const placement = placements.find((candidate) => candidate.node === nodeId);
        assert.ok(placement, `${name} must have native geometry`);
        return placement.rect;
      };
      // The modal surface covers the viewport so no workspace row shows through.
      assert.deepEqual(rect("dialog", "Global search"), {
        column: 0,
        row: 0,
        width: columns,
        height: rows,
      });
      const inputRect = rect("textbox", "Scoped search");
      for (const [role, name] of [
        ["textbox", "Scoped search"],
        ["button", "@profiles"],
        ["button", "@commands"],
        ["button", "Close search"],
      ] as const) {
        const { column, row, width, height } = rect(role, name);
        assert.ok(column >= 1 && column + width <= columns - 1, `${name} inside viewport columns`);
        assert.ok(row >= 0 && row + height <= rows, `${name} inside viewport rows`);
      }
      const gutter = inputRect.column;
      assert.equal(columns - (inputRect.column + inputRect.width), gutter, "content is centred");
      const lines = renderer.screen.captureText().split("\n");
      assert.ok(lines.length > 0, "the viewport rendered lines");
      assert.ok(
        lines.every((line) => Array.from(line).length <= columns),
        "no line exceeds the viewport",
      );
      assert.ok(
        !lines.some((line) => line.includes("workspace row")),
        "workspace must not show through",
      );
    } finally {
      search.dispose();
      renderer.dispose();
    }
  });
}

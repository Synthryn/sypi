import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import { createReactView } from "./react-bridge.tsx";
import { StatusIcon, type StatusIconKind } from "./status-icon.tsx";

void test("status icons show their plain glyph on the cell route, never a bracketed icon name", async () => {
  const expected: readonly (readonly [StatusIconKind, string])[] = [
    ["ok", "✓"],
    ["warn", "!"],
    ["error", "✗"],
    ["profile", "●"],
  ];
  const source = createReactView({
    initialState: null,
    render: () => expected.map(([kind]) => createElement(StatusIcon, { key: kind, kind })),
  });
  const renderer = renderView(source, { viewport: { columns: 20, rows: 8 } });
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    const frame = renderer.screen.captureText();
    for (const [kind, glyph] of expected) {
      assert.ok(frame.includes(glyph), `${kind} must paint ${glyph}`);
    }
    assert.doesNotMatch(frame, /\[(?:check|warning|error|user)\]/u);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    source.dispose();
  }
});

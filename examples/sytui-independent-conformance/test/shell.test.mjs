import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createShellDemo } from "../dist/shell.js";

function requireSuccess(result) {
  assert.equal(result.ok, true);
  return result.value;
}

describe("independent SyTUI shell demo", () => {
  test("renders the canonical scene and frame at terminal widths", () => {
    const app = createShellDemo();
    for (const columns of [20, 40, 80, 120]) {
      const rendered = requireSuccess(app.render({ columns, rows: 24 }));
      assert.equal(rendered.frame.columns, columns);
      assert.equal(rendered.frame.rows, 24);
      assert.equal(rendered.scene.spec.contractId, "sytui.core");
      assert.ok(rendered.frame.spans.length > 0);
      assert.ok(rendered.hitRegions.length > 0);
      assert.ok(rendered.accessibility.nodes.length > 0);
      assert.equal(rendered.mode, columns < 40 ? "stacked" : "split");
    }
  });

  test("routes keyboard and pointer actions through the shared registry", async () => {
    const app = createShellDemo();
    const keyboard = requireSuccess(
      await app.dispatch("sidebar", { kind: "keyboard", key: "ArrowDown" }),
    );
    assert.equal(keyboard.inputRoute, "keyboard");
    assert.equal(app.snapshot().sidebarIndex, 1);
    const pointer = requireSuccess(
      await app.dispatch("sidebar", { kind: "pointer", gesture: "activate", button: "primary" }),
    );
    assert.equal(pointer.inputRoute, "pointer");
    assert.equal(pointer.commandId, "shell.sidebar.activate");
  });

  test("rerenders input state through the authored UI tree", () => {
    const app = createShellDemo();
    requireSuccess(app.dispatchText("search", "r"));
    const rendered = requireSuccess(app.render({ columns: 80, rows: 24 }));
    assert.equal(app.snapshot().searchValue, "r");
    assert.ok(rendered.scene.nodes.some((node) => node.props.value === "r"));
    assert.ok(rendered.lines.some((line) => line.includes("r")));
  });

  test("routes terminal keyboard, mouse, resize, and modal input", async () => {
    const app = createShellDemo();
    const tab = requireSuccess(
      await app.dispatchTerminal({ type: "key", key: "Tab", modifiers: [], routeGeneration: "0" }),
    );
    assert.equal(tab.route, "keyboard");
    assert.equal(app.snapshot().tabIndex, 1);

    const initial = requireSuccess(app.render({ columns: 80, rows: 24 }));
    const sidebar = initial.hitRegions.find(
      (region) => region.targetId === initial.targets.sidebar,
    );
    assert.ok(sidebar);
    const mouse = requireSuccess(
      await app.dispatchTerminal({
        type: "mouse",
        action: "press",
        button: "primary",
        column: sidebar.column,
        row: sidebar.row,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(mouse.route, "pointer");
    requireSuccess(
      await app.dispatchTerminal({
        type: "resize",
        columns: 20,
        rows: 12,
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().viewport.columns, 20);
    requireSuccess(await app.openModal());
    requireSuccess(app.dispatchText("dialog", "n"));
    assert.equal(app.snapshot().modalValue, "n");
    requireSuccess(
      await app.dispatchTerminal({
        type: "key",
        key: "Escape",
        modifiers: [],
        routeGeneration: "0",
      }),
    );
    assert.equal(app.snapshot().dialogOpen, false);
  });

  test("rejects an invalid viewport instead of producing an empty frame", () => {
    const result = createShellDemo().render({ columns: 0, rows: 20 });

    assert.equal(result.ok, false);
    assert.equal(result.error?.operation, "schema.validate");
  });
});

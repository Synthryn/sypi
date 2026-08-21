import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createShellDemo } from "../dist/shell.js";

function requireSuccess(result) {
  assert.equal(result.ok, true);
  return result.value;
}

describe("independent SyTUI shell demo", () => {
  test("renders stacked and split browser-familiar layouts", () => {
    const app = createShellDemo();
    const narrow = requireSuccess(app.render({ columns: 20, rows: 30 }));
    const medium = requireSuccess(app.render({ columns: 40, rows: 30 }));
    const wide = requireSuccess(app.render({ columns: 80, rows: 30 }));

    assert.equal(narrow.mode, "stacked");
    assert.equal(medium.mode, "split");
    assert.equal(wide.mode, "split");
    assert.equal(narrow.variants.navbar, "command-strip");
    assert.equal(narrow.variants.sidebar, "drawer");
    assert.equal(narrow.variants.dialog, "sheet");
    assert.equal(medium.variants.navbar, "navbar");
    assert.equal(wide.variants.navbar, "navbar");
    assert.ok(narrow.lines.some((line) => line.includes("sytui")));
    assert.ok(medium.lines.some((line) => line.includes("|")));
    assert.ok(wide.lines.every((line) => line.length <= 80));
  });

  test("keeps keyboard and pointer input equivalent for navigation", () => {
    const app = createShellDemo();

    requireSuccess(app.dispatch("sidebar", { kind: "keyboard", key: "ArrowDown" }));
    assert.equal(app.snapshot().sidebar.activeIndex, 1);
    requireSuccess(app.dispatch("sidebar", { kind: "pointer", gesture: "activate", index: 2 }));
    assert.equal(app.snapshot().sidebar.activeIndex, 2);

    requireSuccess(app.dispatch("tabs", { kind: "keyboard", key: "ArrowDown" }));
    requireSuccess(app.dispatch("tabs", { kind: "pointer", gesture: "activate", index: 2 }));
    assert.equal(app.snapshot().tabs.activeIndex, 2);
  });

  test("supports a modal and text input through the public controllers", () => {
    const app = createShellDemo();

    requireSuccess(app.dispatch("search", { kind: "pointer", gesture: "activate" }));
    requireSuccess(app.dispatch("search", { kind: "keyboard", key: "r" }));
    assert.equal(app.snapshot().search.value, "r");

    requireSuccess(app.dispatch("dialog", { kind: "pointer", gesture: "activate" }));
    assert.equal(app.snapshot().dialog.open, true);
    assert.equal(app.snapshot().modalInput.value, "r");
    requireSuccess(app.dispatch("dialog", { kind: "keyboard", key: "n" }));
    assert.equal(app.snapshot().modalInput.value, "rn");
    requireSuccess(app.dispatch("dialog", { kind: "keyboard", key: "Escape" }));
    assert.equal(app.snapshot().dialog.open, false);
  });

  test("rejects an invalid viewport instead of producing an empty frame", () => {
    const result = createShellDemo().render({ columns: 0, rows: 20 });

    assert.equal(result.ok, false);
    assert.equal(result.error?.operation, "schema.validate");
  });
});

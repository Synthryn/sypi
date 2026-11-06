import assert from "node:assert/strict";
import test from "node:test";
import {
  ActionBar,
  Chip,
  Kbd,
  NavItem,
  SearchField,
  Stack,
  Stepper,
  Steps,
  SwatchGroup,
} from "@sytui/react";
import { createElement } from "react";
import { renderNode } from "../../../../../tests/helpers/react-view.ts";

void test("kit components render under the default theme and dispatch their own command ids", async () => {
  const calls: string[] = [];
  const actions = Object.fromEntries(
    [
      "chip.remove",
      "search.open",
      "rail.open",
      "size.dec",
      "size.inc",
      "swatch.coral",
      "swatch.custom",
      "bar.save",
    ].map((id) => [id, () => void calls.push(id)]),
  );
  const renderer = renderNode(
    createElement(
      Stack,
      { direction: "column" } as never,
      createElement(Kbd, { keys: ["Ctrl", "K"] }),
      createElement(Chip, {
        label: "profiles.ts",
        removeCommandId: "chip.remove",
      }),
      createElement(SearchField, {
        label: "Search everything",
        placeholder: "Search everything…",
        keys: ["Ctrl", "K"],
      }),
      createElement(NavItem, {
        label: "Profile switching",
        commandId: "rail.open",
        selected: true,
        count: "now",
      }),
      createElement(ActionBar, {
        columns: 60,
        start: createElement(Kbd, { keys: ["Ctrl", "S"] }),
        end: createElement(Chip, { label: "Save draft" }),
        actions: [
          {
            id: "save",
            label: "Save",
            variant: "primary",
            commandId: "bar.save",
          },
        ],
      }),
      createElement(Steps, {
        steps: [
          { id: "profile", label: "Profile" },
          { id: "model", label: "Model" },
          { id: "save", label: "Save" },
        ],
        current: 1,
      }),
      createElement(Stepper, {
        label: "Width",
        value: 28,
        min: 28,
        max: 40,
        decrementCommandId: "size.dec",
        incrementCommandId: "size.inc",
      }),
      createElement(SwatchGroup, {
        items: [
          {
            id: "coral",
            label: "Coral",
            color: "#f16a46",
            commandId: "swatch.coral",
          },
          {
            id: "indigo",
            label: "Indigo",
            color: "#a6a0f5",
            commandId: "swatch.indigo",
          },
        ],
        selectedId: "coral",
        customCommandId: "swatch.custom",
      }),
    ),
    { viewport: { columns: 80, rows: 40 }, actions },
  );
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    const frame = renderer.screen.captureText();
    for (const text of [
      "Ctrl",
      "profiles.ts",
      "×",
      "Search everything…",
      "▸",
      "Profile switching",
      "now",
      "✓ Profile",
      "02 Model",
      "03 Save",
      "28",
      "✓",
      "Save draft",
    ]) {
      assert.ok(frame.includes(text), `${text} missing from\n${frame}`);
    }
    const selected = renderer.screen.getByRole("button", {
      name: "Profile switching",
    });
    assert.equal(selected.node?.state.selected, true);
    assert.equal(renderer.screen.getByRole("radio", { name: "Coral" }).node?.state.selected, true);
    // The lower bound disables decrement; the upper bound is still open.
    assert.equal(
      renderer.screen.getByRole("button", { name: "decrease Width" }).node?.state.disabled,
      true,
    );
    for (const [role, name] of [
      ["button", "Remove profiles.ts"],
      ["button", "Search everything"],
      ["button", "Profile switching"],
      ["button", "increase Width"],
      ["radio", "Coral"],
      ["button", "custom color"],
      ["button", "Save"],
    ] as const) {
      assert.equal(
        (await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok,
        true,
        name,
      );
    }
    assert.deepEqual(calls, [
      "chip.remove",
      "search.open",
      "rail.open",
      "size.inc",
      "swatch.coral",
      "swatch.custom",
      "bar.save",
    ]);
    // A disabled button must not dispatch.
    await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "decrease Width" }),
    );
    assert.ok(!calls.includes("size.dec"));
  } finally {
    assert.equal(renderer.dispose().ok, true);
  }
});

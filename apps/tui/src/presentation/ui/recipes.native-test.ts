import assert from "node:assert/strict";
import test from "node:test";
import { Stack } from "@sytui/react";
import { createElement } from "react";
import { TextInputController } from "sytui/ui";
import { renderNode } from "../../../../../tests/helpers/react-view.ts";
import { ActionBar } from "./action-bar.tsx";
import { Chip } from "./chip.tsx";
import { KeyCap } from "./key-cap.tsx";
import { NumberStepper } from "./number-stepper.tsx";
import { RailItem } from "./rail-item.tsx";
import { SearchField } from "./search-field.tsx";
import { Stepper } from "./stepper.tsx";
import { Swatches } from "./swatches.tsx";

void test("WRAP recipes render under the default theme and dispatch their own command ids", async () => {
  const calls: string[] = [];
  const actions = Object.fromEntries(
    ["chip.remove", "rail.open", "size.dec", "size.inc", "swatch.coral", "swatch.custom"].map(
      (id) => [id, () => void calls.push(id)],
    ),
  );
  const renderer = renderNode(
    createElement(
      Stack,
      { direction: "column" } as never,
      createElement(KeyCap, { keys: "Ctrl+K" }),
      createElement(Chip, { text: "profiles.ts", removeCommandId: "chip.remove" }),
      createElement(SearchField, {
        label: "Search everything",
        placeholder: "Search everything…",
        controller: new TextInputController(),
        keys: "Ctrl+K",
      }),
      createElement(RailItem, {
        label: "Profile switching",
        commandId: "rail.open",
        selected: true,
        trailing: "now",
      }),
      createElement(ActionBar, {
        columns: 60,
        start: createElement(KeyCap, { keys: "Ctrl+S" }),
        end: createElement(Chip, { text: "Save" }),
      }),
      createElement(Stepper, {
        steps: [
          { id: "profile", label: "Profile" },
          { id: "model", label: "Model" },
          { id: "save", label: "Save" },
        ],
        current: 1,
      }),
      createElement(NumberStepper, {
        label: "Width",
        value: 28,
        min: 28,
        max: 40,
        decrementCommandId: "size.dec",
        incrementCommandId: "size.inc",
      }),
      createElement(Swatches, {
        label: "Accent color",
        options: [
          { id: "coral", label: "Coral", color: "truecolor:f16a46", commandId: "swatch.coral" },
          { id: "indigo", label: "Indigo", color: "truecolor:a6a0f5", commandId: "swatch.indigo" },
        ],
        selectedId: "coral",
        customCommandId: "swatch.custom",
      }),
    ),
    { viewport: { columns: 80, rows: 24 }, actions },
  );
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    const frame = renderer.screen.captureText();
    for (const text of [
      "Ctrl+K",
      "profiles.ts",
      "×",
      "Search everything…",
      "▌",
      "Profile switching",
      "now",
      "✓ Profile",
      "02 Model",
      "03 Save",
      "28",
      "◉",
      "+ Custom",
    ]) {
      assert.ok(frame.includes(text), `${text} missing from\n${frame}`);
    }
    const selected = renderer.screen.getByRole("button", { name: "Profile switching" });
    assert.equal(selected.node?.state.selected, true);
    // The lower bound disables decrement; the upper bound is still open.
    assert.equal(
      renderer.screen.getByRole("button", { name: "Decrease Width" }).node?.state.disabled,
      true,
    );
    for (const name of [
      "Remove profiles.ts",
      "Profile switching",
      "Increase Width",
      "Coral",
      "Custom color",
    ]) {
      assert.equal(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
        true,
      );
    }
    assert.deepEqual(calls, [
      "chip.remove",
      "rail.open",
      "size.inc",
      "swatch.coral",
      "swatch.custom",
    ]);
    // A disabled button must not dispatch.
    await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Decrease Width" }),
    );
    assert.ok(!calls.includes("size.dec"));
  } finally {
    assert.equal(renderer.dispose().ok, true);
  }
});

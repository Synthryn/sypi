import { expect, it } from "vitest";
import { expectDialogValue, selectDialog } from "../../../packages/plugin-sdk/src/dialogs.ts";

it("accepts what the host returns and refuses a value of another shape", () => {
  expect(
    expectDialogValue({ outcome: "answered", selected: ["Go"], text: null, confirmed: true }),
  ).toEqual({ outcome: "answered", selected: ["Go"], text: null, confirmed: true });
  expect(() => expectDialogValue({ outcome: "maybe", selected: [], text: null })).toThrow(
    "Not a dialog value",
  );
  expect(() => expectDialogValue({ outcome: "answered", selected: [1], text: null })).toThrow(
    "Not a dialog value",
  );
});

it("builds a select with its options and extras", () => {
  expect(selectDialog("Stage?", [{ label: "a" }], { multiple: true })).toEqual({
    kind: "dialog.ask",
    dialog: "select",
    title: "Stage?",
    options: [{ label: "a" }],
    multiple: true,
  });
});

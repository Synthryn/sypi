import { describe, expect, it } from "vitest";
import type { ContractResult } from "@sytui/spec";

import {
  parseAppLocalComponentSlotOverrides,
  parseAppLocalComponentSlotScope,
  parseAppLocalComponentSlots,
} from "../src/index.ts";

function requireValue<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("app-local component slot boundary", () => {
  it("admits frozen value-only defaults and optional overrides", () => {
    const result = parseAppLocalComponentSlotScope({
      slots: [
        {
          componentId: "review-board",
          slotId: "header",
          defaultValue: { text: "Review" },
        },
      ],
    });

    const scope = requireValue(result);
    expect(scope.overrides).toEqual([]);
    expect(Object.isFrozen(scope)).toBe(true);
    expect(Object.isFrozen(scope.slots)).toBe(true);
    expect(scope.slots[0]?.defaultValue).toEqual({ text: "Review" });
  });

  it("rejects duplicate addresses, unknown override addresses, and executable values", () => {
    expect(
      parseAppLocalComponentSlots([
        { componentId: "app", slotId: "body", defaultValue: null },
        { componentId: "app", slotId: "body", defaultValue: null },
      ]),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });

    expect(
      parseAppLocalComponentSlotScope({
        slots: [{ componentId: "app", slotId: "body", defaultValue: null }],
        overrides: [{ componentId: "app", slotId: "missing", value: true }],
      }),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });

    expect(
      parseAppLocalComponentSlots([
        { componentId: "app", slotId: "body", defaultValue: () => "not data" },
      ]),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" } });
  });

  it("keeps overrides closed and value-only", () => {
    const result = parseAppLocalComponentSlotOverrides([
      { componentId: "app", slotId: "body", value: ["safe", 1] },
    ]);

    const overrides = requireValue(result);
    expect(Object.isFrozen(overrides[0])).toBe(true);
    expect(overrides[0]?.value).toEqual(["safe", 1]);
  });
});

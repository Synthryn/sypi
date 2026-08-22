import { describe, expect, it } from "vitest";

import { createAppLocalComponentSlotScope, createComponentSlotScope } from "../src/index.ts";

function requireScope(
  result: ReturnType<typeof createComponentSlotScope>,
): Extract<typeof result, { readonly ok: true }>["value"] {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("app-local component slot host seam", () => {
  it("resolves an override without changing the declarative default", () => {
    const scope = requireScope(
      createComponentSlotScope({
        slots: [
          { componentId: "review-board", slotId: "header", defaultValue: { text: "Review" } },
          {
            componentId: "review-board",
            slotId: "footer",
            defaultValue: { text: "Default footer" },
          },
        ],
        overrides: [
          { componentId: "review-board", slotId: "header", value: { text: "Changes" } },
          { componentId: "review-board", slotId: "footer", value: null },
        ],
      }),
    );

    expect(scope.resolve({ componentId: "review-board", slotId: "header" })).toEqual({
      ok: true,
      value: {
        componentId: "review-board",
        slotId: "header",
        value: { text: "Changes" },
        source: "override",
      },
    });
    expect(scope.resolve({ componentId: "review-board", slotId: "footer" })).toMatchObject({
      ok: true,
      value: { value: null, source: "override" },
    });
  });

  it("keeps independently-created app scopes isolated and falls back to defaults", () => {
    const first = requireScope(
      createAppLocalComponentSlotScope([
        { componentId: "app", slotId: "body", defaultValue: "first" },
      ]),
    );
    const second = requireScope(
      createAppLocalComponentSlotScope([
        { componentId: "app", slotId: "body", defaultValue: "second" },
      ]),
    );

    expect(first.resolve({ componentId: "app", slotId: "body" })).toMatchObject({
      ok: true,
      value: { value: "first", source: "default" },
    });
    expect(second.resolve({ componentId: "app", slotId: "body" })).toMatchObject({
      ok: true,
      value: { value: "second", source: "default" },
    });
  });

  it("rejects undeclared slots, malformed addresses, and executable defaults", () => {
    const scope = requireScope(
      createComponentSlotScope({
        slots: [{ componentId: "app", slotId: "body", defaultValue: null }],
      }),
    );

    expect(scope.resolve({ componentId: "app", slotId: "missing" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_COMPONENT_INVALID_INPUT" },
    });
    const malformedAddress = Object.assign({ componentId: "app", slotId: "body" }, { extra: true });
    expect(scope.resolve(malformedAddress)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_COMPONENT_INVALID_INPUT" },
    });
    expect(
      createComponentSlotScope({
        slots: [{ componentId: "app", slotId: "body", defaultValue: () => "not data" }],
      }),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_COMPONENT_INVALID_INPUT" } });
  });
});

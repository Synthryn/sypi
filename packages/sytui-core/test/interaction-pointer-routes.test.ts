import { describe, expect, it } from "vitest";

import { CommandRegistry, type CommandContext } from "../src/index.ts";

const context: CommandContext = {
  focusedNodeId: 2n,
  modalScopeId: null,
  selectedNodeIds: [],
  inputRoute: "pointer",
};

describe("pointer route admission", () => {
  it("checks structural routes without evaluating deferred predicates", () => {
    let predicateCalls = 0;
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "canvas.drag",
        title: "drag canvas",
        source: "focused-component",
        targetId: 2n,
        contextPredicate: () => {
          predicateCalls += 1;
          return false;
        },
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }).ok,
    ).toBe(true);

    expect(registry.hasPointerRoute("drag", "primary", 2n, context)).toBe(true);
    expect(registry.hasPointerRoute("drag", "primary", 3n, context)).toBe(false);
    expect(predicateCalls).toBe(0);
  });
});

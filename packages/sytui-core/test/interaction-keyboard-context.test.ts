import { describe, expect, it } from "vitest";

import {
  CommandRegistry,
  EventDispatcher,
  KeyboardRouter,
  type CommandContext,
} from "../src/index.ts";

const context: CommandContext = {
  focusedNodeId: null,
  modalScopeId: null,
  selectedNodeIds: [],
  inputRoute: "pointer",
};

describe("SyTUI keyboard routing context", () => {
  it("evaluates keyboard predicates with a keyboard route context", () => {
    const registry = new CommandRegistry();
    let observedRoute: CommandContext["inputRoute"] | null = null;
    expect(
      registry.register({
        id: "ordinary.action",
        title: "ordinary action",
        source: "application",
        contextPredicate: (predicateContext) => {
          observedRoute = predicateContext.inputRoute;
          return predicateContext.inputRoute === "keyboard";
        },
        keyboardRoutes: [{ keys: [{ key: "a", modifiers: [] }] }],
      }).ok,
    ).toBe(true);

    const result = new KeyboardRouter(registry, new EventDispatcher()).dispatch(
      { kind: "keyboard", sequence: [{ key: "a", modifiers: [] }] },
      context,
    );
    expect(result).toMatchObject({
      ok: true,
      value: { command: { commandId: "ordinary.action" }, handled: true },
    });
    expect(observedRoute).toBe("keyboard");
  });
});

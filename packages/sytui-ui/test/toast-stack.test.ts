import { describe, expect, it } from "vitest";

import { ToastQueueController, type ToastQueueItem } from "@sytui/controllers";
import { ToastStack, dispatchControllerAction, MAX_TOAST_STACK_ITEMS } from "../src/index.ts";
import { childAt, projectUi } from "./helpers.ts";
import type { UIElement } from "@sytui/jsx";

const items: readonly ToastQueueItem[] = [
  { id: "sync", title: "sync", message: "changes uploaded", tone: "success" },
  { id: "warning", message: "offline", tone: "warning", dismissible: false },
];

function findCommand(element: UIElement, commandId: string): UIElement | undefined {
  if (element.props.bindings !== undefined) {
    const bindings = element.props.bindings;
    if (Array.isArray(bindings) && bindings.some((binding) => hasCommand(binding, commandId))) {
      return element;
    }
  }
  for (const child of element.children) {
    if (typeof child !== "object" || child === null || Array.isArray(child)) continue;
    const match = findCommand(child, commandId);
    if (match !== undefined) return match;
  }
  return undefined;
}

function hasCommand(value: unknown, commandId: string): boolean {
  return isRecord(value) && value.commandId === commandId;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

describe("ToastStack", () => {
  it("renders a useful empty state without creating overlay noise", () => {
    const stack = ToastStack({ id: "notices", items: [] });

    expect(stack).toMatchObject({
      kind: "view",
      props: {
        semantics: { role: "region", name: "notifications" },
        style: { interaction: { focusable: false } },
      },
    });
    expect(childAt(stack, 0).props).toMatchObject({
      semantics: { role: "status", value: "no notifications" },
    });
  });

  it("keeps item identities stable and makes dismissal keyboard/pointer reachable", () => {
    const stack = ToastStack({ id: "notices", columns: 20, items });

    expect(stack.props).toMatchObject({
      semantics: {
        role: "region",
        relationships: ["notices:toast:key-sync", "notices:toast:key-warning"],
      },
      style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
    });
    const first = childAt(stack, 0);
    expect(first).toMatchObject({
      kind: "overlay",
      props: { id: "notices:toast:key-sync" },
    });
    const dismiss = findCommand(first, "toast-queue.dismiss");
    expect(dismiss).toBeDefined();
    expect(dismiss?.props).toMatchObject({
      bindings: [
        {
          actionId: "sync",
          commandId: "toast-queue.dismiss",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }, { keys: ["Escape"] }],
          pointerRoutes: [
            { gesture: "activate", button: "primary" },
            { gesture: "context", button: "secondary" },
          ],
        },
      ],
    });
    expect(findCommand(childAt(stack, 1), "toast-queue.dismiss")).toBeUndefined();
  });

  it("uses queue snapshots and routes action identities through the controller bridge", () => {
    const controller = new ToastQueueController({ items });
    const stack = ToastStack({ id: "notices", controller });

    expect(stack.children).toHaveLength(2);
    const result = dispatchControllerAction(controller, {
      nodeId: "notices:toast:0:sync",
      actionId: "sync",
      commandId: "toast-queue.dismiss",
      inputRoute: "programmatic",
    });
    expect(result).toMatchObject({ ok: true, value: { snapshot: { items: [{ id: "warning" }] } } });

    const keyboard = dispatchControllerAction(controller, {
      nodeId: "notices:toast:1:warning",
      actionId: "warning",
      commandId: "toast-queue.dismiss",
      inputRoute: "keyboard",
      key: "Escape",
    });
    expect(keyboard).toMatchObject({ ok: true, value: { snapshot: { items: [] } } });
  });

  it("projects one stable action identity per toast while retaining pointer parity", () => {
    const controller = new ToastQueueController({ items });
    const scene = projectUi(ToastStack({ id: "notices", controller }));
    const dismissActions = scene.nodes.flatMap((node) =>
      node.bindings.filter((binding) => binding.commandId === "toast-queue.dismiss"),
    );

    expect(dismissActions).toHaveLength(1);
    const actionId = dismissActions[0]?.actionId;
    expect(actionId).toBeDefined();
    expect(
      dispatchControllerAction(controller, {
        nodeId: "notices:toast-0:dismiss",
        actionId,
        commandId: "toast-queue.dismiss",
        inputRoute: "pointer",
        gesture: "context",
        button: "secondary",
      }),
    ).toMatchObject({ ok: true, value: { snapshot: { items: [{ id: "warning" }] } } });
  });

  it("bounds the rendered collection and ignores duplicate static identities", () => {
    const many = Array.from({ length: MAX_TOAST_STACK_ITEMS + 4 }, (_, index) => ({
      id: `notice-${index}`,
      message: `message ${index}`,
    }));
    const stack = ToastStack({
      id: "notices",
      items: [...many, { id: "notice-0", message: "duplicate" }],
    });

    expect(stack.children).toHaveLength(MAX_TOAST_STACK_ITEMS);
    expect(childAt(stack, 0).props.id).toBe("notices:toast:key-notice-0");
    expect(childAt(stack, MAX_TOAST_STACK_ITEMS - 1).props.id).toBe("notices:toast:key-notice-63");
  });
});

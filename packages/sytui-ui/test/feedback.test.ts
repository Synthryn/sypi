import { describe, expect, it } from "vitest";

import { DialogController } from "@sytui/controllers";
import { renderElement, View } from "@sytui/jsx";
import { ConfirmDialog, Alert, Toast } from "../src/index.ts";
import { requireRender } from "./helpers.ts";

function required<Value>(value: Value | undefined, message: string): Value {
  if (value === undefined) throw new Error(message);
  return value;
}

describe("@sytui/ui feedback catalogue", () => {
  it("renders an assertive alert with a paired dismiss action", () => {
    const alert = Alert({
      label: "sync error",
      title: "sync failed",
      message: "retry the request",
      tone: "danger",
      dismissible: true,
    });

    expect(alert).toMatchObject({
      kind: "view",
      props: {
        semantics: {
          role: "alert",
          name: "sync error",
          value: "retry the request",
          live: "assertive",
          state: { disabled: false },
        },
        style: { interaction: { disabled: false, focusable: true } },
        bindings: [
          {
            commandId: "alert.dismiss",
            keyboardRoutes: [{ keys: ["Escape"] }],
            pointerRoutes: [{ gesture: "context", button: "secondary" }],
          },
        ],
      },
    });
    expect(alert.children.at(-1)).toMatchObject({
      props: { semantics: { role: "button", name: "dismiss sync error" } },
    });
  });

  it("keeps the alert role assertive even when a caller supplies a softer live setting", () => {
    const alert = Alert({
      message: "configuration changed",
      semantics: { role: "alert", live: "polite" },
    });

    expect(alert.props.semantics).toMatchObject({ role: "alert", live: "assertive" });
  });

  it("makes compact dismiss actions full width without changing their input parity", () => {
    const alert = Alert({
      id: "notice",
      columns: 20,
      message: "short message",
      dismissible: true,
    });
    const dismiss = required(alert.children.at(-1), "missing dismiss action");

    expect(alert.props.style).toMatchObject({
      layout: { width: { kind: "percent", basisPoints: 10_000 } },
    });
    expect(dismiss.props.style).toMatchObject({
      layout: { width: { kind: "percent", basisPoints: 10_000 }, overflow: "clip" },
    });
    expect(dismiss.props.bindings).toMatchObject([
      {
        keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ]);
  });

  it("keeps loading feedback visible while making dismissal inert", () => {
    const toast = Toast({
      open: true,
      message: "uploading",
      loading: true,
      dismissible: true,
    });

    expect(toast).toMatchObject({
      kind: "overlay",
      props: {
        layer: "system",
        semantics: { role: "status", state: { disabled: true }, live: "polite" },
        style: { interaction: { disabled: true, focusable: false } },
        bindings: [{ commandId: "toast.dismiss", disabled: true }],
      },
    });
    expect(toast.children.at(-1)).toMatchObject({
      props: { semantics: { state: { disabled: true } } },
    });
    expect(toast.children.some((child) => child.props.text === "loading...")).toBe(true);
  });

  it("renders closed toasts as inert zero-sized surfaces", () => {
    expect(Toast({ open: false, message: "hidden" })).toMatchObject({
      kind: "view",
      children: [],
      props: {
        style: {
          layout: {
            width: { kind: "cells", value: 0 },
            height: { kind: "cells", value: 0 },
          },
          interaction: { disabled: true, focusable: false, pointerEvents: "none" },
        },
      },
    });
  });

  it("exposes confirm actions and preserves the controller invoker relationship", () => {
    const controller = new DialogController({ focusableIds: ["confirm", "cancel"] });
    expect(controller.open("open-button")).toMatchObject({ ok: true });
    const dialog = ConfirmDialog({
      controller,
      label: "delete file",
      title: "delete file?",
      message: "this cannot be undone",
      severity: "destructive",
      confirmId: "confirm",
      cancelId: "cancel",
      defaultAction: "confirm",
    });

    expect(dialog).toMatchObject({
      kind: "overlay",
      props: {
        layer: "modal",
        semantics: {
          role: "dialog",
          name: "delete file",
          relationships: ["open-button"],
        },
        bindings: [
          {
            commandId: "confirm-dialog.cancel",
            keyboardRoutes: [{ keys: ["Escape"] }],
          },
        ],
      },
    });
    const body = required(dialog.children[0], "missing dialog body");
    const actions = required(body.children.at(-1), "missing dialog actions");
    const buttons = actions.children;
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toMatchObject({
      props: {
        id: "confirm",
        bindings: [{ commandId: "confirm-dialog.confirm", disabled: false }],
        semantics: { state: { selected: true, disabled: false } },
      },
    });
    expect(buttons[1]).toMatchObject({
      props: {
        id: "cancel",
        bindings: [{ commandId: "confirm-dialog.cancel", disabled: false }],
        semantics: { state: { selected: false, disabled: false } },
      },
    });
  });

  it("deduplicates an invoker relationship across UI key representations", () => {
    const dialog = ConfirmDialog({
      invokerId: 42,
      label: "delete file",
      message: "this cannot be undone",
      open: true,
      semantics: { role: "dialog", relationships: ["42", "details"] },
    });

    expect(dialog.props.semantics).toMatchObject({
      relationships: ["42", "details"],
    });
  });

  it("keeps a confirm invoker semantic-only instead of visually anchoring the modal", () => {
    const root = View({
      children: [
        View({
          id: "invoker",
          semantics: { role: "button", name: "open confirmation" },
          style: {
            layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 6 } },
          },
        }),
        ConfirmDialog({
          invokerId: "invoker",
          label: "delete file",
          message: "this cannot be undone",
          open: true,
        }),
      ],
    });
    const rendered = requireRender(
      renderElement(root, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 8 },
      }),
    );
    const invoker = rendered.scene.nodes.find(
      (node) => node.semantics?.name === "open confirmation",
    );
    const dialog = rendered.scene.nodes.find((node) => node.semantics?.role === "dialog");
    expect(dialog?.anchorId).toBeUndefined();
    expect(dialog?.semantics?.relationships).toEqual([invoker?.id]);
    expect(
      rendered.result.layout.placements.find((placement) => placement.id === dialog?.id),
    ).toMatchObject({
      rect: { x: 0, y: 0 },
    });
  });

  it("uses a severity border utility while allowing a caller recipe to own the surface", () => {
    expect(
      ConfirmDialog({ open: true, severity: "destructive", message: "remove it" }).props.className,
    ).toContain("border-danger");

    const custom = ConfirmDialog({
      open: true,
      className: "underline",
      style: { recipe: "ui-dialog" },
    });
    expect(custom.props.className).toBe("underline");
  });

  it("disables confirm, cancel, and Escape while a confirmation is loading", () => {
    const dialog = ConfirmDialog({
      open: true,
      loading: true,
      confirmDisabled: false,
      cancelDisabled: false,
    });

    expect(dialog).toMatchObject({
      kind: "overlay",
      props: {
        bindings: [{ commandId: "confirm-dialog.cancel", disabled: true }],
        semantics: { state: { disabled: true } },
      },
    });
    const body = required(dialog.children[0], "missing dialog body");
    const actions = required(body.children.at(-1), "missing dialog actions");
    const buttons = actions.children;
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button).toMatchObject({ props: { style: { interaction: { disabled: true } } } });
      expect(button.props.bindings).toMatchObject([{ disabled: true }]);
    }
  });
});

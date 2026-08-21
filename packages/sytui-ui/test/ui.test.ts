import { describe, expect, it } from "vitest";

import {
  Box,
  Button,
  Column,
  Dialog,
  Input,
  Navbar,
  Panel,
  Row,
  Sidebar,
  Stack,
  Text,
} from "../src/index.ts";

describe("@sytui/ui browser-familiar primitives", () => {
  it("exports composable shell primitives with semantic roles", () => {
    const shell = Stack({
      children: [
        Navbar({ children: Text({ text: "SyTUI" }) }),
        Sidebar({ children: Text({ text: "Files" }) }),
        Panel({ label: "content", children: Text({ text: "Ready" }) }),
      ],
    });

    expect(shell.kind).toBe("view");
    expect(shell.children).toHaveLength(3);
    expect(shell.children[0]?.props).toMatchObject({ semantics: { role: "application" } });
    expect(shell.children[1]?.props).toMatchObject({ semantics: { role: "list" } });
    expect(shell.children[2]?.props).toMatchObject({ semantics: { role: "region" } });
  });

  it("gives keyboard and pointer routes equal first-class status", () => {
    const button = Button({ label: "Save", commandId: "document.save" });
    const input = Input({ label: "Name", placeholder: "type a name" });

    expect(button).toMatchObject({
      props: {
        semantics: { role: "button", name: "Save", state: { disabled: false } },
        style: { interaction: { focusable: true, disabled: false } },
        bindings: [
          {
            commandId: "document.save",
            keyboardRoutes: [{ keys: ["Enter"] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
        ],
      },
    });
    expect(input).toMatchObject({
      props: {
        semantics: { role: "textbox", name: "Name" },
        style: { interaction: { focusable: true } },
        bindings: [
          {
            commandId: "input.focus",
            keyboardRoutes: [{ keys: ["Enter"] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
        ],
      },
    });
  });

  it("allows application bindings and styles to replace defaults", () => {
    const button = Button({
      label: "Open",
      style: { paint: { foreground: "yellow" } },
      bindings: [
        {
          commandId: "file.open",
          keyboardRoutes: [{ keys: ["o"] }],
          pointerRoutes: [{ gesture: "context", button: "secondary" }],
        },
      ],
    });

    expect(button).toMatchObject({
      props: {
        style: { paint: { foreground: "yellow" }, interaction: { focusable: true } },
        bindings: [
          {
            commandId: "file.open",
            keyboardRoutes: [{ keys: ["o"] }],
            pointerRoutes: [{ gesture: "context", button: "secondary" }],
          },
        ],
      },
    });
  });

  it("provides neutral box and fixed-direction composition helpers", () => {
    const child = Text({ text: "content" });
    const box = Box({
      label: "content surface",
      children: child,
      style: { layout: { padding: 2 }, paint: { background: "blue" } },
    });
    const column = Column({ children: box, gap: 1 });
    const row = Row({ children: [Text({ text: "left" }), Text({ text: "right" })] });

    expect(box).toMatchObject({
      kind: "view",
      props: {
        label: "content surface",
        style: { layout: { padding: 2 }, paint: { background: "blue" } },
      },
      children: [child],
    });
    expect(column.props).toMatchObject({ style: { layout: { direction: "column", gap: 1 } } });
    expect(row.props).toMatchObject({ style: { layout: { direction: "row" } } });
  });

  it("creates a modal dialog with opt-in dismissal and preserved semantics", () => {
    const dialog = Dialog({
      label: "Confirm delete",
      description: "Confirm the destructive operation",
      dismissible: true,
      children: Text({ text: "Delete this file?" }),
    });

    expect(dialog).toMatchObject({
      kind: "overlay",
      props: {
        layer: "modal",
        semantics: {
          role: "dialog",
          name: "Confirm delete",
          description: "Confirm the destructive operation",
        },
        style: { layout: { direction: "column" }, interaction: { focusable: true } },
        bindings: [
          {
            commandId: "dialog.close",
            keyboardRoutes: [{ keys: ["Escape"] }],
            pointerRoutes: [{ gesture: "context", button: "secondary" }],
          },
        ],
      },
    });
  });

  it("lets an application own dialog bindings and layer", () => {
    const dialog = Dialog({
      layer: "popover",
      bindings: [],
      children: Text({ text: "Popover content" }),
    });

    expect(dialog).toMatchObject({
      kind: "overlay",
      props: { layer: "popover", bindings: [], semantics: { role: "dialog" } },
    });
  });
});

import { describe, expect, it } from "vitest";

import { Button, Input, Navbar, Panel, Sidebar, Stack, Text } from "../src/index.ts";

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
});

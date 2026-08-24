import { describe, expect, it } from "vitest";

import {
  Button,
  Editor,
  Input,
  List,
  Tabs,
  Table,
  Dialog,
  Box,
  Column,
  Focusable,
  Row,
  Stack,
  Text,
  createActionBinding,
  createActionRegistry,
} from "../src/index.ts";
import { appendPointerRoutes } from "../src/component-utils.ts";
import { dispatchPair, nodeForCommand, projectUi } from "./helpers.ts";

describe("@sytui/ui primitive bindings", () => {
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
            keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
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
            pointerRoutes: [
              { gesture: "activate", button: "primary" },
              { gesture: "drag", button: "primary" },
            ],
          },
        ],
      },
    });
  });

  it("keeps authored disabled styles and semantics inert in controls", async () => {
    const binding = {
      commandId: "control.activate",
      keyboardRoutes: [{ keys: ["Enter"] }],
      pointerRoutes: [{ gesture: "activate" as const, button: "primary" as const }],
    };
    const controls = [
      Button({
        id: "style-button",
        style: { interaction: { disabled: true } },
        bindings: [binding],
      }),
      Input({
        id: "semantic-input",
        semantics: {
          role: "textbox",
          name: "semantic input",
          state: { disabled: true },
        },
        bindings: [binding],
      }),
    ];

    const registry = createActionRegistry();
    expect(registry.register("control.activate", () => undefined)).toMatchObject({ ok: true });
    for (const control of controls) {
      expect(control.props).toMatchObject({
        style: { interaction: { disabled: true } },
        semantics: { state: { disabled: true } },
        bindings: [{ commandId: "control.activate", disabled: true }],
      });
      const scene = projectUi(control);
      const node = nodeForCommand(scene, "control.activate");
      await expect(
        registry.dispatch(scene, node.id, { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: false, error: { code: "action-disabled" } });
      await expect(
        registry.dispatch(scene, node.id, {
          kind: "pointer",
          gesture: "activate",
          button: "primary",
        }),
      ).resolves.toMatchObject({ ok: false, error: { code: "action-disabled" } });
      await expect(
        registry.dispatch(scene, node.id, {
          kind: "programmatic",
          commandId: "control.activate",
        }),
      ).resolves.toMatchObject({ ok: false, error: { code: "action-disabled" } });
    }
  });

  it("keeps multiline input Enter available for newline insertion", async () => {
    const input = Input({ id: "multiline", label: "Notes", multiline: true });

    expect(input.props).toMatchObject({
      multiline: true,
      bindings: [
        {
          commandId: "input.focus",
          keyboardRoutes: [{ keys: ["Control+Enter"] }],
        },
      ],
    });

    const scene = projectUi(input);
    const registry = createActionRegistry();
    expect(registry.register("input.focus", () => undefined)).toMatchObject({ ok: true });
    const node = nodeForCommand(scene, "input.focus");
    await expect(
      registry.dispatch(scene, node.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-not-found" } });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "keyboard",
        key: "Control+Enter",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "input.focus" } });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "drag",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "input.focus" } });
  });

  it("keeps default input click and drag routes dispatchable", async () => {
    const scene = projectUi(Input({ id: "query", label: "Query" }));
    const registry = createActionRegistry();
    expect(registry.register("input.focus", () => undefined)).toMatchObject({ ok: true });
    const node = nodeForCommand(scene, "input.focus");

    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "input.focus" } });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "drag",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "input.focus" } });
  });

  it("preserves action identity while adding a missing pointer route", () => {
    const bindings = appendPointerRoutes(
      [
        {
          actionId: "row-1",
          commandId: "input.focus",
          keyboardRoutes: [{ keys: ["Enter"] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
      [
        { gesture: "activate", button: "primary" },
        { gesture: "drag", button: "primary" },
      ],
    );
    expect(bindings).toEqual([
      {
        actionId: "row-1",
        commandId: "input.focus",
        keyboardRoutes: [{ keys: ["Enter"] }],
        pointerRoutes: [
          { gesture: "activate", button: "primary" },
          { gesture: "drag", button: "primary" },
        ],
      },
    ]);
    expect(bindings?.[0]?.actionId).toBe("row-1");
  });

  it("creates an immutable paired binding for third-party primitives", () => {
    const binding = createActionBinding({
      commandId: "document.open",
      title: "open document",
      keyboardRoutes: [{ keys: ["Control+O"] }],
      pointerRoutes: [{ gesture: "context", button: "secondary" }],
    });

    expect(binding).toEqual({
      commandId: "document.open",
      title: "open document",
      disabled: false,
      keyboardRoutes: [{ keys: ["Control+O"] }],
      pointerRoutes: [{ gesture: "context", button: "secondary" }],
    });
    expect(Object.isFrozen(binding)).toBe(true);
    expect(Object.isFrozen(binding.keyboardRoutes)).toBe(true);
    expect(Object.isFrozen(binding.keyboardRoutes?.[0]?.keys)).toBe(true);
    expect(Object.isFrozen(binding.pointerRoutes)).toBe(true);
  });

  it("lets the runtime consume every browser-familiar primitive binding", async () => {
    const scene = projectUi(
      Stack({
        children: [
          Button({ id: "save-button", label: "Save", commandId: "demo.button" }),
          Input({ id: "name-input", label: "Name" }),
          Tabs({
            id: "tabs",
            items: [{ id: "logs-tab", label: "Logs", commandId: "demo.tabs" }],
            children: Text({ text: "No panel" }),
          }),
          List({
            id: "files-list",
            items: [{ id: "readme-item", label: "README", commandId: "demo.list" }],
          }),
          Table({
            id: "jobs-table",
            columns: [{ id: "name", label: "Name" }],
            rows: [{ id: "job-row", cells: ["build"], commandId: "demo.table" }],
          }),
          Dialog({
            id: "confirm-dialog",
            label: "Confirm",
            dismissible: true,
            children: Text({ text: "Continue?" }),
          }),
        ],
      }),
    );
    const calls: string[] = [];
    const registry = createActionRegistry();
    for (const commandId of [
      "demo.button",
      "input.focus",
      "demo.tabs",
      "demo.list",
      "demo.table",
      "dialog.close",
    ]) {
      expect(
        registry.register(commandId, () => {
          calls.push(commandId);
        }),
      ).toMatchObject({ ok: true });
    }

    await dispatchPair(registry, scene, "demo.button", "Enter", "activate", "primary");
    await dispatchPair(registry, scene, "input.focus", "Enter", "activate", "primary");
    await dispatchPair(registry, scene, "demo.tabs", "Enter", "activate", "primary");
    await dispatchPair(registry, scene, "demo.list", "Enter", "activate", "primary");
    await dispatchPair(registry, scene, "demo.table", "Enter", "activate", "primary");
    await dispatchPair(registry, scene, "dialog.close", "Escape", "context", "secondary");

    expect(calls).toEqual([
      "demo.button",
      "demo.button",
      "input.focus",
      "input.focus",
      "demo.tabs",
      "demo.tabs",
      "demo.list",
      "demo.list",
      "demo.table",
      "demo.table",
      "dialog.close",
      "dialog.close",
    ]);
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

  it("keeps caller bindings inert when an interactive surface is disabled", async () => {
    const bindings = [
      {
        commandId: "document.save",
        keyboardRoutes: [{ keys: ["Control+S"] }],
        pointerRoutes: [{ gesture: "activate" as const, button: "primary" as const }],
      },
    ];

    for (const element of [
      Button({ disabled: true, bindings }),
      Input({ disabled: true, bindings }),
      Editor({ disabled: true, bindings }),
    ]) {
      expect(element.props).toMatchObject({
        style: { interaction: { disabled: true } },
        bindings: [{ commandId: "document.save", disabled: true }],
      });
    }

    const registry = createActionRegistry();
    expect(registry.register("document.save", () => undefined)).toMatchObject({ ok: true });
    for (const element of [
      Button({ id: "save", disabled: true, bindings }),
      Editor({ id: "editor", disabled: true, bindings }),
    ]) {
      const scene = projectUi(element);
      const node = nodeForCommand(scene, "document.save");
      await expect(
        registry.dispatch(scene, node.id, { kind: "keyboard", key: "Control+S" }),
      ).resolves.toMatchObject({ ok: false, error: { code: "action-disabled" } });
      await expect(
        registry.dispatch(scene, node.id, {
          kind: "pointer",
          gesture: "activate",
          button: "primary",
        }),
      ).resolves.toMatchObject({ ok: false, error: { code: "action-disabled" } });
    }
  });

  it("keeps custom focusable bindings inert when disabled", async () => {
    const binding = {
      commandId: "panel.open",
      keyboardRoutes: [{ keys: ["Enter"] }],
      pointerRoutes: [{ gesture: "activate" as const, button: "primary" as const }],
    };
    const element = Focusable({ id: "panel", label: "Panel", disabled: true, bindings: [binding] });

    expect(element.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: true } },
      semantics: { state: { disabled: true } },
      bindings: [{ commandId: "panel.open", disabled: true }],
    });

    const registry = createActionRegistry();
    expect(registry.register("panel.open", () => undefined)).toMatchObject({ ok: true });
    const scene = projectUi(element);
    const node = nodeForCommand(scene, "panel.open");
    await expect(
      registry.dispatch(scene, node.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-disabled" } });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-disabled" } });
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

  it("keeps style gap overrides and uses portable muted emphasis", () => {
    const stack = Stack({ style: { layout: { gap: 3 } }, children: Text({ text: "content" }) });
    const muted = Text({ text: "secondary", tone: "muted" });

    expect(stack.props).toMatchObject({ style: { layout: { direction: "column", gap: 3 } } });
    expect(muted.props).toMatchObject({
      style: { paint: { emphasis: ["dim"], foreground: "muted" } },
    });
    expect(JSON.stringify(muted.props)).not.toContain("bright-black");
  });
});

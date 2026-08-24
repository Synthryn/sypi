import { ListController, TextInputController } from "@sytui/controllers";
import { CommandRegistry, type CommandKeymapBinding } from "@sytui/core";
import { describe, expect, it } from "vitest";

import {
  CommandPalette,
  commandPaletteItemsFromInspection,
  filterCommandPaletteItems,
  MAX_COMMAND_PALETTE_ITEMS,
  MAX_COMMAND_PALETTE_QUERY_LENGTH,
  MAX_COMMAND_PALETTE_QUERY_TOKENS,
  MAX_COMMAND_PALETTE_RESULTS,
} from "../src/catalogue/palette.ts";
import { childAt, semanticRole } from "./helpers.ts";

const items = [
  { id: "build", label: "Build project", keywords: ["compile", "check"] },
  { id: "branch", label: "Switch branch", description: "checkout another branch" },
  { id: "logs", label: "Open logs", keywords: ["activity"] },
] as const;

describe("@sytui/ui command palette", () => {
  it("ranks exact, prefix, and keyword fuzzy matches without mutating the source", () => {
    const result = filterCommandPaletteItems(items, "bld");
    expect(result.map((item) => item.id)).toEqual(["build"]);

    const keywordResult = filterCommandPaletteItems(items, "comp");
    expect(keywordResult.map((item) => item.id)).toEqual(["build"]);
    expect(items).toHaveLength(3);
  });

  it("requires every query token and supports slash-separated terms", () => {
    expect(filterCommandPaletteItems(items, "switch/branch").map((item) => item.id)).toEqual([
      "branch",
    ]);
    expect(filterCommandPaletteItems(items, "switch missing")).toEqual([]);
    expect(filterCommandPaletteItems(items, "   ").map((item) => item.id)).toEqual([
      "build",
      "branch",
      "logs",
    ]);
  });

  it("bounds the candidate and result sets", () => {
    const many = Array.from({ length: MAX_COMMAND_PALETTE_ITEMS + 10 }, (_, index) => ({
      id: `item-${index}`,
      label: `Item ${index}`,
    }));
    expect(filterCommandPaletteItems(many, "")).toHaveLength(MAX_COMMAND_PALETTE_RESULTS);
    expect(filterCommandPaletteItems(many, "item", 2)).toHaveLength(2);
  });

  it("derives labels, layers, disabled state, and conflicts from one inspection", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "build",
        title: "Build project",
        source: "library",
        layer: "project",
        keyboardRoutes: [{ keys: [{ key: "p", modifiers: ["control"] }] }],
      }),
    ).toMatchObject({ ok: true });
    expect(
      registry.register({
        id: "publish",
        title: "Publish project",
        source: "application",
        layer: "project",
        keyboardRoutes: [{ keys: [{ key: "p", modifiers: ["control"] }] }],
      }),
    ).toMatchObject({ ok: true });
    expect(
      registry.register({
        id: "disabled",
        title: "Disabled command",
        source: "application",
        layer: "admin",
        disabled: true,
        keyboardRoutes: [{ keys: [{ key: "d" }] }],
      }),
    ).toMatchObject({ ok: true });

    const inspection = registry.inspect();
    const derived = commandPaletteItemsFromInspection(inspection);
    const build = derived.find((item) => item.commandId === "build");
    const publish = derived.find((item) => item.commandId === "publish");
    const disabled = derived.find((item) => item.commandId === "disabled");

    expect(build).toMatchObject({
      id: "build",
      label: "Build project",
      layer: "project",
      keys: ["Ctrl+P"],
    });
    expect(build?.conflicts).toHaveLength(1);
    expect(publish?.conflicts).toEqual(build?.conflicts);
    expect(disabled).toMatchObject({ disabled: true, layer: "admin" });
  });

  it("indexes disabled bindings once for a maximal inspection", () => {
    let commandIdReads = 0;
    const commandIds = Array.from(
      { length: MAX_COMMAND_PALETTE_ITEMS },
      (_, index) => `command-${index}`,
    );
    const lastCommandId = `command-${MAX_COMMAND_PALETTE_ITEMS - 1}`;

    const bindings = commandIds.map(
      (_, index): CommandKeymapBinding => ({
        get commandId(): string {
          commandIdReads += 1;
          return lastCommandId;
        },
        source: "application",
        layer: "application",
        signature: `key-${index}`,
        sequence: [{ key: `key-${index}` }],
        disabled: index === commandIds.length - 1,
      }),
    );
    const inspection = {
      revision: 1,
      truncated: false,
      legend: commandIds.map((commandId) => ({
        commandId,
        label: commandId,
        source: "application" as const,
        layer: "application",
        targetId: undefined,
        disabled: false,
        routes: [],
      })),
      layers: [
        {
          id: "application",
          source: "application" as const,
          precedence: 1,
          active: true,
          commandIds,
          bindings,
        },
      ],
      diagnostics: [],
    };

    const result = commandPaletteItemsFromInspection(inspection);

    expect(result).toHaveLength(MAX_COMMAND_PALETTE_ITEMS);
    expect(result[0]).toMatchObject({ commandId: "command-0", disabled: false });
    expect(result[result.length - 1]).toMatchObject({
      commandId: lastCommandId,
      disabled: true,
    });
    expect(commandIdReads).toBeLessThanOrEqual(MAX_COMMAND_PALETTE_ITEMS);
  });

  it("uses one registry snapshot while retaining caller-owned items and labels", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "build",
        title: "Build project",
        source: "application",
        keyboardRoutes: [{ keys: [{ key: "b" }] }],
      }),
    ).toMatchObject({ ok: true });
    const callerItem = { id: "build", label: "Run custom build", keywords: ["custom"] } as const;
    const palette = CommandPalette({
      id: "palette",
      open: true,
      commandRegistry: registry,
      items: [callerItem, { id: "local", label: "Local action" }],
    });
    const results = childAt(childAt(palette, 0), 1);

    expect(results.children).toHaveLength(2);
    expect(results.children[0]?.props).toMatchObject({ semantics: { name: "Run custom build" } });
    expect(results.children[1]?.props).toMatchObject({ semantics: { name: "Local action" } });
    expect(results.children[0]?.props.semantics).toMatchObject({ description: "application · B" });
  });

  it("keeps controller active selection and arrow navigation visible after filtering", () => {
    const controller = new ListController({
      items: [
        { id: "build", label: "Build project" },
        { id: "branch", label: "Switch branch" },
      ],
      selectedIndex: 1,
    });
    const palette = CommandPalette({
      id: "palette",
      open: true,
      query: "branch",
      items,
      controller,
    });
    const content = childAt(palette, 0);
    const results = childAt(content, 1);
    const activeResult = childAt(results, 0);

    expect(activeResult.props).toMatchObject({
      semantics: { role: "listitem", name: "Switch branch", state: { selected: true } },
    });
    expect(activeResult.props.bindings).toHaveProperty("1.commandId", "selection.previous");
    expect(activeResult.props.bindings).toHaveProperty("1.keyboardRoutes.0.keys", ["ArrowUp"]);
    expect(activeResult.props.bindings).toHaveProperty("2.commandId", "selection.next");
    expect(activeResult.props.bindings).toHaveProperty("2.keyboardRoutes.0.keys", ["ArrowDown"]);
  });

  it("uses the query controller snapshot when no query prop is supplied", () => {
    const queryController = new TextInputController({ value: "branch" });
    const palette = CommandPalette({
      id: "palette",
      open: true,
      items,
      queryController,
    });
    const content = childAt(palette, 0);
    const search = childAt(content, 0);
    const results = childAt(content, 1);

    expect(search.props).toMatchObject({ value: "branch" });
    expect(childAt(results, 0).props).toMatchObject({
      semantics: { role: "listitem", name: "Switch branch" },
    });
    expect(results.children).toHaveLength(1);
  });

  it("keeps a long query controller value bounded in display and filtering", () => {
    const queryController = new TextInputController({
      value: `${"x".repeat(MAX_COMMAND_PALETTE_QUERY_LENGTH)}branch`,
    });
    const palette = CommandPalette({
      open: true,
      items,
      queryController,
    });
    const content = childAt(palette, 0);
    const search = childAt(content, 0);
    const results = childAt(content, 1);

    expect(search.props).toMatchObject({
      value: "x".repeat(MAX_COMMAND_PALETTE_QUERY_LENGTH),
      semantics: {
        role: "textbox",
        value: "x".repeat(MAX_COMMAND_PALETTE_QUERY_LENGTH),
      },
    });
    expect(results.props).toMatchObject({
      semantics: { role: "status", value: "no matching commands" },
    });
  });

  it("dispatches arrow navigation against filtered controller items", () => {
    const controller = new ListController({
      items: items.map(({ id, label }) => ({ id, label })),
      selectedIndex: 1,
    });
    CommandPalette({ open: true, items, query: "branch", controller });

    expect(controller.snapshot.items.map((item) => item.id)).toEqual(["branch"]);
    expect(controller.dispatch({ kind: "keyboard", key: "ArrowDown" })).toMatchObject({
      ok: true,
      value: { snapshot: { activeIndex: 0, items: [{ id: "branch" }] } },
    });
    expect(controller.dispatch({ kind: "keyboard", key: "ArrowUp" })).toMatchObject({
      ok: true,
      value: { snapshot: { activeIndex: 0 } },
    });
  });

  it("reconciles a hidden active item before projecting filtered selection", () => {
    const controller = new ListController({
      items: items.map(({ id, label }) => ({ id, label })),
      selectedIndex: 0,
    });
    const queryController = new TextInputController({ value: "branch" });
    const palette = CommandPalette({
      open: true,
      items,
      controller,
      queryController,
    });
    const results = childAt(childAt(palette, 0), 1);
    const activeResult = childAt(results, 0);

    expect(queryController.snapshot.value).toBe("branch");
    expect(controller.snapshot.items.map((item) => item.id)).toEqual(["branch"]);
    expect(controller.snapshot.activeIndex).toBe(0);
    expect(activeResult.props).toMatchObject({
      semantics: { role: "listitem", name: "Switch branch", state: { selected: true } },
    });
  });

  it("keeps pointer scrolling on the bounded result viewport", () => {
    const many = Array.from({ length: 40 }, (_, index) => ({
      id: `command-${index}`,
      label: `Command ${index}`,
    }));
    const palette = CommandPalette({ open: true, items: many });
    const results = childAt(childAt(palette, 0), 1);

    expect(results.props.bindings).toEqual([
      expect.objectContaining({
        commandId: "selection.scroll",
        keyboardRoutes: [],
        pointerRoutes: [{ gesture: "scroll", button: null }],
      }),
    ]);
    expect(results.children.filter((child) => semanticRole(child) === "listitem")).not.toHaveLength(
      0,
    );
  });

  it("caps fuzzy query token work while preserving deterministic ranking", () => {
    const firstTokens = Array.from(
      { length: MAX_COMMAND_PALETTE_QUERY_TOKENS },
      (_, index) => `token-${index}`,
    );
    const result = filterCommandPaletteItems(
      [{ id: "match", label: firstTokens.join(" ") }],
      [...firstTokens, "ignored-token"].join(" "),
    );

    expect(result.map((item) => item.id)).toEqual(["match"]);
  });

  it.each([
    { status: "ready", message: "nothing found", live: "off" },
    { status: "loading", message: "fetching commands", live: "polite" },
    { status: "error", message: "command source failed", live: "assertive" },
  ] as const)(
    "uses semantic $status state instead of a blank result region",
    ({ status, message, live }) => {
      const palette = CommandPalette({
        open: true,
        items,
        query: "does-not-match",
        status,
        emptyLabel: message,
        loadingLabel: message,
        errorLabel: message,
      });
      const result = childAt(childAt(palette, 0), 1);
      expect(result.props).toMatchObject({ semantics: { role: "status", value: message, live } });
    },
  );
});

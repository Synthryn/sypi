import { describe, expect, it } from "vitest";

import {
  DialogController,
  Dialog,
  Editor,
  Input,
  List,
  ListController,
  StructuredToolPartController,
  Popover,
  Tabs,
  TabsController,
  TableController,
  TextInputController,
  ScrollArea,
  VirtualizationController,
  Table,
  Text,
  createActionRegistry,
  dispatchControllerAction,
  selectionIndexForAction,
} from "../src/index.ts";
import type { UIPointerActionMetadata, UIActionContext } from "@sytui/jsx";
import { structuredToolPartActionId } from "@sytui/controllers";
import { childAt, nodeForCommand, projectUi, scrollDelta } from "./helpers.ts";

function pointerContext(
  pointer: Partial<Pick<UIPointerActionMetadata, "axis" | "deltaColumn" | "deltaRow" | "dy">>,
): UIActionContext {
  return {
    nodeId: "results-scroll",
    actionId: "virtualization.scroll",
    commandId: "virtualization.scroll",
    inputRoute: "pointer",
    gesture: "scroll",
    button: null,
    pointer: {
      ...pointer,
      phase: "wheel",
      x: 0,
      y: 0,
      dx: 0,
      dy: pointer.dy ?? 0,
      modifiers: [],
    },
  };
}

describe("@sytui/ui headless controllers", () => {
  it("drives selection and input views from headless controller snapshots", () => {
    const tabsController = new TabsController({
      items: [
        { id: "overview", label: "Overview" },
        { id: "logs", label: "Logs" },
      ],
    });
    const tabsBefore = Tabs({
      controller: tabsController,
      items: [
        { id: "overview", label: "Overview" },
        { id: "logs", label: "Logs" },
      ],
    });
    expect(childAt(childAt(tabsBefore, 0), 0).props).toMatchObject({
      semantics: { state: { selected: true } },
    });

    const actionContext: UIActionContext = {
      nodeId: "tab-logs",
      actionId: "logs",
      commandId: "tabs.select",
      inputRoute: "pointer",
      gesture: "activate",
      button: "primary",
    };
    const selectedIndex = selectionIndexForAction(tabsController.snapshot, actionContext.actionId);
    expect(selectedIndex).toBe(1);
    expect(
      dispatchControllerAction(tabsController, actionContext, { index: selectedIndex }),
    ).toMatchObject({
      ok: true,
      value: { commandId: "selection.select", snapshot: { activeIndex: 1 } },
    });

    const tabsAfter = Tabs({
      controller: tabsController,
      items: [
        { id: "overview", label: "Overview" },
        { id: "logs", label: "Logs" },
      ],
    });
    expect(childAt(childAt(tabsAfter, 0), 1).props).toMatchObject({
      semantics: { state: { selected: true } },
    });

    const inputController = new TextInputController({ value: "from controller" });
    expect(Input({ controller: inputController, label: "Name" }).props).toMatchObject({
      value: "from controller",
      viewport: inputController.snapshot.viewport,
      semantics: { role: "textbox", name: "Name", value: "from controller" },
    });
    expect(Editor({ controller: inputController, label: "Message" }).props).toMatchObject({
      value: "from controller",
      multiline: true,
      semantics: { role: "textbox", name: "Message", value: "from controller" },
    });
  });

  it("routes horizontal tab keys through focusable tabs and skips disabled items", () => {
    const controller = new TabsController({
      items: [
        { id: "one", label: "One" },
        { id: "disabled", label: "Disabled", disabled: true },
        { id: "three", label: "Three" },
      ],
      loop: true,
    });
    const tabs = Tabs({
      controller,
      items: [
        { id: "one", label: "One" },
        { id: "disabled", label: "Disabled", disabled: true },
        { id: "three", label: "Three" },
      ],
    });
    const tabList = childAt(tabs, 0);
    expect(tabList.props).toMatchObject({
      style: { layout: { direction: "row", overflow: "scroll" } },
    });
    expect(childAt(tabList, 0).props).toMatchObject({
      style: { interaction: { focusable: true } },
      bindings: [
        {
          keyboardRoutes: [
            { keys: ["Enter"] },
            { keys: [" "] },
            { keys: ["ArrowLeft"] },
            { keys: ["ArrowRight"] },
          ],
        },
      ],
    });

    const right = dispatchControllerAction(controller, {
      nodeId: "tab-one",
      actionId: "one",
      commandId: "tabs.select",
      inputRoute: "keyboard",
      key: "ArrowRight",
    });
    expect(right).toMatchObject({
      ok: true,
      value: { commandId: "selection.next", snapshot: { activeIndex: 2 } },
    });
    expect(
      dispatchControllerAction(controller, {
        nodeId: "tab-disabled",
        actionId: "disabled",
        commandId: "tabs.select",
        inputRoute: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
  });

  it("fails closed for mismatched or empty state without selecting disabled items", () => {
    const allDisabled = Tabs({
      items: [
        { id: "one", label: "One", disabled: true, panel: Text({ text: "one" }) },
        { id: "two", label: "Two", disabled: true, panel: Text({ text: "two" }) },
      ],
    });
    const disabledTab = childAt(childAt(allDisabled, 0), 0);
    expect(disabledTab.props).toMatchObject({
      semantics: { state: { selected: false, disabled: true } },
    });
    expect(childAt(allDisabled, 1).props).toMatchObject({ semantics: { value: "no tabs" } });

    const list = List({ items: [], emptyLabel: "nothing here" });
    const table = Table({ columns: [], rows: [], emptyLabel: "no records" });
    expect(list.children[0]?.props).toMatchObject({ text: "nothing here" });
    expect(table.children[1]?.props).toMatchObject({ text: "no records" });
    expect(Dialog({ open: false, children: Text({ text: "hidden" }) })).toMatchObject({
      kind: "view",
      children: [],
    });
    expect(Popover({ open: false, children: Text({ text: "hidden" }) })).toMatchObject({
      kind: "view",
      children: [],
    });

    const controller = new DialogController();
    expect(Dialog({ controller, children: Text({ text: "closed" }) })).toMatchObject({
      kind: "view",
      children: [],
    });
    expect(Popover({ controller, children: Text({ text: "closed" }) })).toMatchObject({
      kind: "view",
      children: [],
    });
    expect(controller.open("button")).toMatchObject({ ok: true });
    expect(Dialog({ controller, children: Text({ text: "open" }) })).toMatchObject({
      kind: "overlay",
      props: { layer: "modal" },
    });
  });

  it("binds list item actions to controller state without manual index plumbing", async () => {
    const controller = new ListController({
      items: [
        { id: "readme", label: "README" },
        { id: "plan", label: "PLAN" },
      ],
    });
    const scene = projectUi(
      List({
        id: "files",
        controller,
        items: [
          { id: "readme", label: "README", commandId: "files.readme" },
          { id: "plan", label: "PLAN", commandId: "files.open" },
        ],
      }),
    );
    const registry = createActionRegistry();
    expect(
      registry.register("files.open", (context) => {
        const result = dispatchControllerAction(controller, context, { index: 1 });
        expect(result).toMatchObject({ ok: true, value: { snapshot: { activeIndex: 1 } } });
      }),
    ).toMatchObject({ ok: true });

    const node = nodeForCommand(scene, "files.open");
    await expect(
      registry.dispatch(scene, node.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "keyboard" } });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "pointer" } });
    expect(controller.snapshot.activeIndex).toBe(1);
  });

  it("projects list and table navigation with disabled and empty states", async () => {
    const disabledList = List({
      label: "files",
      items: [
        { id: "one", label: "One" },
        { id: "disabled", label: "Disabled", disabled: true },
        { id: "three", label: "Three" },
      ],
    });
    expect(childAt(disabledList, 1).props).toMatchObject({
      semantics: { state: { disabled: true, selected: false } },
      bindings: [{ commandId: "list.select", disabled: true }],
    });

    const listController = new ListController({
      items: [
        { id: "one", label: "One" },
        { id: "three", label: "Three" },
      ],
    });
    const list = List({
      label: "files",
      controller: listController,
      items: [
        { id: "one", label: "One" },
        { id: "three", label: "Three" },
      ],
    });
    expect(list.props).toMatchObject({ semantics: { role: "list", value: "One" } });

    const scene = projectUi(list);
    const registry = createActionRegistry();
    expect(
      registry.register("selection.next", (context) => {
        expect(dispatchControllerAction(listController, context)).toMatchObject({
          ok: true,
          value: { snapshot: { activeIndex: 1 } },
        });
      }),
    ).toMatchObject({ ok: true });
    expect(
      registry.register("selection.scroll", (context) => {
        expect(dispatchControllerAction(listController, context, { delta: -1 })).toMatchObject({
          ok: true,
          value: { snapshot: { activeIndex: 0 } },
        });
      }),
    ).toMatchObject({ ok: true });

    const nextNode = nodeForCommand(scene, "selection.next");
    await expect(
      registry.dispatch(scene, nextNode.id, { kind: "keyboard", key: "ArrowDown" }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "selection.next" } });
    const scrollNode = nodeForCommand(scene, "selection.scroll");
    await expect(
      registry.dispatch(scene, scrollNode.id, {
        kind: "pointer",
        gesture: "scroll",
        button: null,
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "selection.scroll" } });

    const table = Table({
      label: "jobs",
      controller: new TableController({
        items: [
          { id: "job-one", label: "job one" },
          { id: "job-two", label: "job two" },
        ],
      }),
      columns: [{ id: "name", label: "Name" }],
      rows: [
        { id: "job-one", cells: ["build"] },
        { id: "job-two", cells: ["test"] },
      ],
    });
    expect(table.props).toMatchObject({ semantics: { role: "grid", value: "job-one" } });
    expect(childAt(table, 1).props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "selection.previous" }),
        expect.objectContaining({ commandId: "selection.next" }),
        expect.objectContaining({ commandId: "selection.first" }),
        expect.objectContaining({ commandId: "selection.last" }),
      ]),
    );
    expect(List({ items: [], emptyLabel: "nothing" }).props).toMatchObject({
      semantics: { role: "list", value: "nothing" },
    });
    expect(
      Table({ columns: [{ id: "name", label: "Name" }], rows: [], emptyLabel: "nothing" }).props,
    ).toMatchObject({ semantics: { role: "grid", value: "nothing" } });
  });

  it("derives a selection index from an item action ID for both input routes", async () => {
    const controller = new ListController({
      items: [
        { id: "readme", label: "README" },
        { id: "plan", label: "PLAN" },
      ],
    });
    const scene = projectUi(
      List({
        id: "files",
        controller,
        items: [
          { id: "readme", label: "README", commandId: "files.readme" },
          { id: "plan", label: "PLAN", commandId: "files.plan" },
        ],
      }),
    );
    const registry = createActionRegistry();
    expect(
      registry.register("files.plan", (context) => {
        expect(dispatchControllerAction(controller, context)).toMatchObject({
          ok: true,
          value: { snapshot: { activeIndex: 1 } },
        });
      }),
    ).toMatchObject({ ok: true });

    const node = nodeForCommand(scene, "files.plan");
    await expect(
      registry.dispatch(scene, node.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(controller.snapshot.activeIndex).toBe(1);
  });

  it("binds scroll area keyboard and wheel routes to virtualization state", async () => {
    const controller = new VirtualizationController({ itemCount: 100, viewportSize: 5 });
    const scroll = ScrollArea({
      id: "results-scroll",
      label: "results",
      controller,
      children: Text({ text: "results" }),
    });
    expect(scroll).toMatchObject({
      kind: "scroll-area",
      props: {
        offsetRow: 0,
        semantics: { role: "region", name: "results", value: "row 0" },
        style: {
          layout: { direction: "column", overflow: "scroll" },
          interaction: { focusable: true, pointerEvents: "auto" },
        },
        bindings: [
          {
            commandId: "virtualization.scroll",
            keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["ArrowDown"] }],
            pointerRoutes: [{ gesture: "scroll", button: null }],
          },
        ],
      },
    });

    const scene = projectUi(scroll);
    const registry = createActionRegistry();
    expect(
      registry.register("virtualization.scroll", (context) => {
        expect(
          dispatchControllerAction(controller, context, { delta: scrollDelta(context) }),
        ).toMatchObject({ ok: true });
      }),
    ).toMatchObject({ ok: true });
    const node = nodeForCommand(scene, "virtualization.scroll");
    await expect(
      registry.dispatch(scene, node.id, { kind: "keyboard", key: "ArrowDown" }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, node.id, { kind: "pointer", gesture: "scroll", button: null }),
    ).resolves.toMatchObject({ ok: true });
    expect(controller.snapshot.offset).toBe(4);
  });

  it("derives bounded vertical wheel deltas at the controller adapter boundary", () => {
    const controller = new VirtualizationController({ itemCount: 100, viewportSize: 5 });

    expect(dispatchControllerAction(controller, pointerContext({ deltaRow: 3 }))).toMatchObject({
      ok: true,
      value: { snapshot: { offset: 3 } },
    });
    expect(dispatchControllerAction(controller, pointerContext({ dy: 2 }))).toMatchObject({
      ok: true,
      value: { snapshot: { offset: 5 } },
    });
    expect(
      dispatchControllerAction(controller, pointerContext({ deltaRow: 99 }), { delta: -2 }),
    ).toMatchObject({
      ok: true,
      value: { snapshot: { offset: 3 } },
    });
    expect(
      dispatchControllerAction(controller, pointerContext({ deltaColumn: 2, deltaRow: 0 })),
    ).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(controller.snapshot.offset).toBe(3);
  });

  it("fails closed when pointer metadata is horizontal or diagonal", () => {
    const controller = new VirtualizationController({ itemCount: 100, viewportSize: 5 });

    expect(
      dispatchControllerAction(
        controller,
        pointerContext({ deltaRow: -1, deltaColumn: 0, axis: "horizontal" }),
      ),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
    expect(
      dispatchControllerAction(
        controller,
        pointerContext({ deltaRow: -1, deltaColumn: 1, axis: "both" }),
      ),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
    expect(controller.snapshot.offset).toBe(0);
  });

  it("does not let a vertical override erase a horizontal wheel axis", () => {
    const controller = new VirtualizationController({ itemCount: 100, viewportSize: 5 });

    expect(
      dispatchControllerAction(
        controller,
        pointerContext({ axis: "horizontal", deltaColumn: -1, deltaRow: 0 }),
        { delta: 3 },
      ),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
    expect(controller.snapshot.offset).toBe(0);
  });

  it("routes structured tool keyboard and pointer actions through the part ID adapter", () => {
    const keyboardController = new StructuredToolPartController({
      parts: [
        {
          id: "keyboard-part",
          messageId: "message-1",
          callId: "call-1",
          kind: "output",
          status: "running",
          output: "working",
        },
      ],
    });
    const pointerController = new StructuredToolPartController({
      parts: [
        {
          id: "pointer-part",
          messageId: "message-1",
          callId: "call-1",
          kind: "output",
          status: "running",
          output: "working",
        },
      ],
    });

    expect(
      dispatchControllerAction(keyboardController, {
        nodeId: "tool-part-cancel",
        actionId: structuredToolPartActionId("keyboard-part", "cancel"),
        commandId: "tool-part.cancel",
        inputRoute: "keyboard",
        key: "Escape",
      }),
    ).toMatchObject({ ok: true, value: { snapshot: { parts: [{ status: "cancelled" }] } } });
    expect(
      dispatchControllerAction(pointerController, {
        nodeId: "tool-part-expand",
        actionId: structuredToolPartActionId("pointer-part", "expand"),
        commandId: "tool-part.expand",
        inputRoute: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).toMatchObject({ ok: true, value: { snapshot: { parts: [{ expanded: true }] } } });
  });
});

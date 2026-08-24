import { describe, expect, it } from "vitest";
import {
  AgentStreamController,
  ApprovalQueueController,
  Box,
  Breadcrumb,
  Button,
  Popover,
  Chart,
  CommandPalette,
  DocumentEditorController,
  DocumentEditorInputController,
  Inspector,
  ResponsiveShell,
  Radio,
  Select,
  Switch,
  Text,
  type ButtonProps,
  type AgentStreamEntry,
  type ApprovalRequest,
  type CatalogueComponent,
  type BoxProps,
  type BreadcrumbItem,
  type BreadcrumbProps,
  type ChartProps,
  type CommandPaletteProps,
  type DialogProps,
  type DrawerProps,
  type DocumentEditorInputControllerOptions,
  type ResponsiveShellProps,
  type RadioProps,
  type UIActionBinding,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
  type UIStyle,
  type InspectorItem,
  type InspectorProps,
  type SwitchProps,
  type TreeControllerItem,
  type TreeControllerOptions,
} from "../src/index.ts";
import { createElement, Text as NativeText } from "@sytui/jsx";
describe("@sytui/ui public authoring types", () => {
  it("exposes the shared child, key, style, and interaction contracts", () => {
    const id: UIKey = "public-node";
    const style: UIStyle = { layout: { direction: "column" } };
    const semantics: UISemantics = { role: "region", name: "content" };
    const binding: UIActionBinding = { commandId: "content.open" };
    const common: UICommonProps = { id, style, semantics, bindings: [binding] };
    const child: UIChild = [Text({ text: "content" }), "details"];
    const element: UIElement = Box({ ...common, children: child });
    const props: UICommonProps = { ...common };

    expect(element.kind).toBe("view");
    expect(props).toMatchObject({ id, style, semantics });
  });

  it("exposes props for the operational shell surfaces", () => {
    const box: BoxProps = { label: "box" };
    const dialog: DialogProps = { label: "details", open: true };
    const drawer: DrawerProps = { label: "navigation", open: true };
    const shell: ResponsiveShellProps = {
      columns: 80,
      sidebar: Text({ text: "navigation" }),
    };
    const rendered = ResponsiveShell(shell);

    expect([box, dialog, drawer]).toHaveLength(3);
    expect(rendered.kind).toBe("view");
  });

  it("exposes a typed breadcrumb path surface", () => {
    const item: BreadcrumbItem = { id: "src", label: "src" };
    const props: BreadcrumbProps = { items: [item], currentId: "src" };

    expect(Breadcrumb(props).props.semantics).toMatchObject({ role: "list" });
  });

  it("exposes typed inspector items and safe display policy", () => {
    const item: InspectorItem = {
      id: "version",
      label: "version",
      value: "0.1.0",
      essential: true,
    };
    const props: InspectorProps = {
      columns: 20,
      items: [item],
      sensitiveValuePolicy: "redact",
    };

    expect(Inspector(props).kind).toBe("view");
  });

  it("exposes the contract-safe switch control", () => {
    const switchControl: SwitchProps = { label: "Notifications", checked: true };
    const switchElement = Switch(switchControl);

    expect(switchElement.props.semantics).toMatchObject({ role: "switch" });
  });

  it("exposes the contract-safe radio control", () => {
    const radioControl: RadioProps = { label: "Fast", selected: true };
    const radioElement = Radio(radioControl);

    expect(radioElement.props.semantics).toMatchObject({ role: "radio" });
  });

  it("rejects misspelled public props without closing raw runtime records", () => {
    const raw = createElement("text", { rendererExtension: "kept for normalization" });
    const extension: UICommonProps & { readonly badge: string } = {
      badge: "new",
      className: "fg-accent",
    };
    const button: ButtonProps = { className: "p-1", commandId: "open" };
    const nativeClassName = NativeText({ className: "fg-accent" });
    const chart: ChartProps = { points: [], maxValue: 10 };
    const palette: CommandPaletteProps = { items: [], query: "" };
    const directButtonTypo = { label: "Open", commmandId: "open" };
    const directSelectTypo = { items: [], selecctedId: "first" };
    const directChartTypo = { points: [], maxVlaue: 10 };
    const directPaletteTypo = { items: [], selecctedId: "first" };
    const directPopoverTypo = { open: true, opne: false };

    // @ts-expect-error Public common props must reject typo keys.
    const typoCommon: UICommonProps = { classNmae: "fg-accent" };
    // @ts-expect-error Native JSX components must reject typo keys.
    const typoNative = NativeText({ classNmae: "fg-accent" });
    // @ts-expect-error Public component props must reject typo keys.
    const typoButton = Button({ commmandId: "open" });
    // @ts-expect-error Catalogue props must reject typo keys.
    const typoChart: ChartProps = { points: [], maxVlaue: 10 };
    // @ts-expect-error Catalogue component calls must reject typo keys.
    const typoPalette = CommandPalette({ items: [], selecctedId: "first" });
    // @ts-expect-error Direct catalogue values must reject unknown variable keys.
    const directButton = Button(directButtonTypo);
    // @ts-expect-error Direct catalogue values must reject unknown variable keys.
    const directSelect = Select(directSelectTypo);
    // @ts-expect-error Direct catalogue values must reject unknown variable keys.
    const directChart = Chart(directChartTypo);
    // @ts-expect-error Direct catalogue values must reject unknown variable keys.
    const directPalette = CommandPalette(directPaletteTypo);
    // @ts-expect-error Direct catalogue values must reject unknown variable keys.
    const directPopover = Popover(directPopoverTypo);

    expect(raw.props.rendererExtension).toBe("kept for normalization");
    expect(extension.badge).toBe("new");
    expect([
      nativeClassName,
      button,
      chart,
      palette,
      typoCommon,
      typoNative,
      typoButton,
      typoChart,
      typoPalette,
      directButton,
      directSelect,
      directChart,
      directPalette,
      directPopover,
    ]).toHaveLength(14);
  });

  it("offers an exact catalogue component contract for wrapper libraries", () => {
    const StrictButton: CatalogueComponent<ButtonProps> = Button;
    const valid = { label: "Open", commandId: "open" };
    const typo = { label: "Open", commmandId: "open" };
    const element = StrictButton(valid);

    // @ts-expect-error Exact catalogue contracts reject unknown variable keys.
    StrictButton(typo);

    expect(element.kind).toBe("view");
  });

  it("exposes typed tree controller authoring options", () => {
    const item: TreeControllerItem = {
      id: "src",
      label: "src",
      children: [{ id: "index", label: "index.ts" }],
    };
    const options: TreeControllerOptions = { items: [item], activeId: "src" };

    expect(options.items[0]?.id).toBe("src");
  });

  it("exposes agent workflow and document editor controller contracts", () => {
    const streamEntry: AgentStreamEntry = {
      id: "turn-1",
      kind: "assistant",
      status: "completed",
      content: "done",
    };
    const approval: ApprovalRequest = { id: "write", title: "write file", risk: "high" };
    const stream = new AgentStreamController({ entries: [streamEntry] });
    const queue = new ApprovalQueueController({ pending: [approval] });
    const editor = new DocumentEditorController("hello");
    const inputOptions: DocumentEditorInputControllerOptions = { editor, cursor: 5 };
    const input = new DocumentEditorInputController(inputOptions);

    expect([stream.snapshot.kind, queue.snapshot.kind, input.snapshot.kind]).toEqual([
      "agent-stream",
      "approval-queue",
      "document-editor-input",
    ]);
  });
});

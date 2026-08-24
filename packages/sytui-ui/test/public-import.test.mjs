import assert from "node:assert/strict";
import test from "node:test";

const ui = await import("@sytui/ui");
const jsx = await import("@sytui/jsx");

const WIDGET_EXPORTS = Object.freeze([
  "AgentStream",
  "StructuredToolParts",
  "ApprovalQueue",
  "Box",
  "Breadcrumb",
  "Button",
  "Combobox",
  "ContextMenu",
  "Column",
  "Dialog",
  "Drawer",
  "Editor",
  "EmptyState",
  "FailureState",
  "Focusable",
  "Form",
  "FormField",
  "Image",
  "Inspector",
  "Input",
  "KeyboardLegend",
  "List",
  "LogViewer",
  "LoadingState",
  "Media",
  "Menu",
  "Navbar",
  "Panel",
  "Popover",
  "Progress",
  "Radio",
  "RadioGroup",
  "RichText",
  "ResponsiveShell",
  "Row",
  "ScrollArea",
  "SegmentedControl",
  "Select",
  "SecretInput",
  "Sidebar",
  "SplitPane",
  "Stack",
  "StatusState",
  "Switch",
  "Table",
  "Tabs",
  "ThemePicker",
  "Text",
  "VirtualizedList",
]);

const CONTROLLER_EXPORTS = Object.freeze([
  "ClipboardCapability",
  "AgentStreamController",
  "StructuredToolPartController",
  "ApprovalQueueController",
  "ComboboxController",
  "ContextMenuController",
  "DialogController",
  "DocumentEditorController",
  "DocumentEditorInputController",
  "ListController",
  "MenuController",
  "SelectionController",
  "TableController",
  "TabsController",
  "TextInputController",
  "TranscriptController",
  "TranscriptSearchController",
  "TreeController",
  "VirtualizationController",
  "copyDocumentInputToClipboard",
  "copyTextInputToClipboard",
  "createClipboardCapability",
  "createSynchronousClipboardAdapter",
  "cutDocumentInputToClipboard",
  "cutTextInputToClipboard",
  "pasteDocumentInputFromClipboard",
  "pasteTextInputFromClipboard",
]);

test("compiled ui entrypoint exposes operational widgets and controllers", () => {
  for (const name of [...WIDGET_EXPORTS, ...CONTROLLER_EXPORTS]) {
    assert.equal(typeof ui[name], "function", `missing compiled @sytui/ui export: ${name}`);
  }
  assert.equal(typeof ui.createActionBinding, "function");
  assert.equal(typeof ui.createActionRegistry, "function");
  assert.equal(typeof ui.createVirtualizedList, "function");
  assert.equal(typeof ui.responsiveMode, "function");
  assert.equal(typeof ui.cx, "function");
  assert.equal(ui.MAX_CLASS_NAME_TOKENS, 256);
  assert.equal(ui.MAX_TREE_DEPTH, 64);
  assert.equal(ui.DEFAULT_CLIPBOARD_MAX_BYTES, 1_048_576);
  assert.equal(ui.MAX_CLIPBOARD_BYTES, 4_194_304);
  assert.equal(ui.DEFAULT_CLIPBOARD_TIMEOUT_MS, 5_000);
  assert.equal(ui.MAX_CLIPBOARD_TIMEOUT_MS, 30_000);
});

test("compiled ui entrypoint does not expose implementation helpers", () => {
  for (const name of ["NativeOverlay", "NativeView", "cleanProps", "drawerCells"]) {
    assert.equal(name in ui, false, `private implementation leaked from @sytui/ui: ${name}`);
  }
});

test("compiled ThemePicker renders duplicate options with paired activation routes", () => {
  const picker = ui.ThemePicker({
    id: "themes",
    columns: 80,
    showPreview: false,
    themes: [
      { id: "same", label: "dark", theme: theme("dark") },
      { id: "same", label: "light", theme: theme("light") },
    ],
  });
  const rendered = jsx.renderElement(picker, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: 80, rows: 8 },
  });
  assert.ok(rendered.ok, "ThemePicker duplicate options must render");
  const options = rendered.value.scene.nodes.filter((node) => node.semantics?.role === "option");
  assert.equal(options.length, 2);
  assert.equal(new Set(options.map((node) => node.id)).size, 2);
  const actions = options.map((node) =>
    node.bindings.find((binding) => binding.commandId === "theme.select"),
  );
  assert.equal(new Set(actions.map((action) => action?.actionId)).size, 2);
  for (const action of actions) {
    assert.deepEqual(action?.keyboardRoutes, [{ keys: ["Enter"] }, { keys: [" "] }]);
    assert.deepEqual(action?.pointerRoutes, [{ gesture: "activate", button: "primary" }]);
  }
});

function theme(id) {
  return {
    id,
    mode: "dark",
    colorDepth: "ansi16",
    tokens: {},
    glyphs: {},
  };
}

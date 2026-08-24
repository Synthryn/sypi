import assert from "node:assert/strict";
import test from "node:test";

const ui = await import("@sytui/ui");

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
  "Inspector",
  "Input",
  "KeyboardLegend",
  "List",
  "LogViewer",
  "LoadingState",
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
  "cutDocumentInputToClipboard",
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
});

test("compiled ui entrypoint does not expose implementation helpers", () => {
  for (const name of ["NativeOverlay", "NativeView", "cleanProps", "drawerCells"]) {
    assert.equal(name in ui, false, `private implementation leaked from @sytui/ui: ${name}`);
  }
});

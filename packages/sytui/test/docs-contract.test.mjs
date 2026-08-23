import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const PACKAGE_ROOT = join(import.meta.dirname, "..");
const readDoc = (path) => readFileSync(join(PACKAGE_ROOT, path), "utf8");
const specManifest = JSON.parse(
  readFileSync(join(PACKAGE_ROOT, "../../spec/sytui/manifest.json"), "utf8"),
);

test("keeps public documentation aligned with the facade contracts", () => {
  const readme = readDoc("README.md");
  const api = readDoc("docs/api.md");
  const stability = readDoc("STABILITY.md");

  assert.match(readme, /source\.setState\(next\).*source\.updateState\(updater\)/su);
  assert.doesNotMatch(readme, /setState\(next\).*updater function/su);
  assert.match(api, /`setState` accepts a replacement state value/u);
  assert.match(api, /`updateState` accepts an updater\s+function/u);

  assert.match(readme, /@jsxImportSource sytui/u);
  assert.match(api, /@jsxImportSource sytui/u);
  assert.match(stability, /jsxImportSource: "sytui"/u);
  assert.doesNotMatch(stability, /jsxImportSource: "@sytui\/jsx"/u);
  assert.match(stability, /`@sytui\/primitives`\s+\| Deferred\s+\|/u);
  assert.equal(
    stability.includes(`current core contract is \`sytui.core:${specManifest.revision}\``),
    true,
  );

  const documentedSurfaces = [
    "AppShell",
    "ResponsiveShell",
    "SplitPane",
    "Text",
    "RichText",
    "Markdown",
    "CodeBlock",
    "Diff",
    "Transcript",
    "LogViewer",
    "Input",
    "Editor",
    "Composer",
    "Button",
    "Checkbox",
    "Radio",
    "Switch",
    "Select",
    "Combobox",
    "SegmentedControl",
    "List",
    "Table",
    "Tabs",
    "Tree",
    "Menu",
    "ContextMenu",
    "CommandPalette",
    "Dialog",
    "Drawer",
    "Popover",
    "ConfirmDialog",
    "Toast",
    "Alert",
    "Progress",
    "VirtualizedList",
  ];
  for (const name of documentedSurfaces) {
    assert.equal(api.includes(`\x60${name}\x60`), true, `missing UI surface: ${name}`);
  }
  assert.match(api, /className=\{cx\("card"\)\}/u);
  for (const name of ["defineTheme", "createThemeProvider", "token", "glyph"]) {
    assert.equal(readme.includes(`\x60${name}\x60`), true, `missing theme helper: ${name}`);
  }
});

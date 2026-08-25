import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const declaration = readFileSync(join(import.meta.dirname, "..", "dist", "index.d.ts"), "utf8");
const adaptersDeclaration = readFileSync(
  join(import.meta.dirname, "..", "dist", "adapters.d.ts"),
  "utf8",
);
const facadeTypesDeclaration = readFileSync(
  join(import.meta.dirname, "..", "dist", "facade-types.d.ts"),
  "utf8",
);
const publicTypesDeclaration = readFileSync(
  join(import.meta.dirname, "..", "dist", "public-types.d.ts"),
  "utf8",
);
const uiDeclaration = readFileSync(join(import.meta.dirname, "..", "dist", "ui.d.ts"), "utf8");
const jsxRuntimeDeclaration = readFileSync(
  join(import.meta.dirname, "..", "dist", "jsx-runtime.d.ts"),
  "utf8",
);
const jsxDevRuntimeDeclaration = readFileSync(
  join(import.meta.dirname, "..", "dist", "jsx-dev-runtime.d.ts"),
  "utf8",
);
const inputBindingDeclaration = readFileSync(
  join(import.meta.dirname, "..", "dist", "input-binding.d.ts"),
  "utf8",
);

const facade = await import("sytui");
const runtime = await import("sytui/jsx-runtime");
const devRuntime = await import("sytui/jsx-dev-runtime");
const ui = await import("sytui/ui");

test("compiled facade entrypoint exposes the application lifecycle", () => {
  assert.deepEqual(Object.keys(facade).toSorted(), [
    "DEFAULT_RESOURCE_PROFILE",
    "SytuiAppError",
    "attachInput",
    "compileKeymap",
    "createApp",
    "createAppSource",
    "createControllerSource",
    "createInputAttachment",
    "createInputRef",
    "createSytuiApp",
    "createSytuiAuthAdapter",
    "createSytuiExtensionAdapter",
    "createSytuiExternalEditorAdapter",
    "createSytuiRenderRoot",
    "createSytuiSettingsForm",
    "createSytuiSettingsSource",
    "createThemeProvider",
    "cx",
    "defineKeymap",
    "defineTheme",
    "formatCanonicalKeySequence",
    "formatCommandConflict",
    "formatKeySequence",
    "formatKeySignature",
    "formatSytuiError",
    "glyph",
    "isSytuiError",
    "parseKeySequence",
    "runApp",
    "runSytuiApp",
    "runSytuiTransaction",
    "staticSource",
    "token",
  ]);
  for (const name of [
    "createApp",
    "createSytuiApp",
    "createSytuiRenderRoot",
    "runApp",
    "runSytuiApp",
  ]) {
    assert.equal(typeof facade[name], "function", `missing compiled sytui export: ${name}`);
  }
  assert.equal(typeof facade.DEFAULT_RESOURCE_PROFILE, "object");
  assert.equal(typeof facade.createAppSource, "function");
  assert.equal(typeof facade.staticSource, "function");
  assert.equal(facade.cx("col", false, ["gap-1", null, "bg-surface"]), "col gap-1 bg-surface");
});

test("compiled facade attaches a controlled input without a scene ID", () => {
  const controller = {
    snapshot: { focused: false },
    dispatch() {
      return { ok: true, value: null };
    },
    subscribe() {
      return () => undefined;
    },
  };
  const ref = facade.createInputRef(controller);
  const element = ui.Input({ label: "query" });
  const attached = facade.attachInput(ref, element);

  assert.equal(attached.kind, "input");
  assert.equal(typeof attached.props.id, "bigint");
});

test("compiled facade entrypoint accepts a custom theme without internal imports", () => {
  const theme = facade.defineTheme({
    id: "packed-facade-theme",
    mode: "dark",
    colorDepth: "ansi16",
    tokens: { accent: "cyan", surface: "black" },
    tokenAliases: { brand: "accent" },
    utilityAliases: { card: "col p-1 bg-surface border-brand" },
    recipes: {
      "app-card": {
        base: { layout: { direction: "column", padding: 1 }, paint: { foreground: "brand" } },
        variants: [
          {
            name: "focus",
            when: { state: { focus: true } },
            style: { paint: { emphasis: ["bold"] } },
          },
        ],
      },
    },
    glyphs: { marker: facade.glyph("◆", "+") },
  });
  const provider = facade.createThemeProvider(theme);

  assert.equal(Object.isFrozen(theme), true);
  assert.equal(provider.token("accent"), "accent");
  assert.equal(provider.token("brand"), "brand");
  assert.equal(provider.glyph("marker"), "marker");
  assert.equal(
    provider.compile({ recipe: "app-card", utilities: "card", state: { focus: true } }).ok,
    true,
  );
  const panel = ui.Panel({ style: { recipe: "app-card" }, children: "content" });
  assert.equal(panel.props.style.recipe, "app-card");
  assert.deepEqual(provider.resolve({ ascii: true }), {
    ok: true,
    value: {
      id: "packed-facade-theme",
      mode: "dark",
      colorDepth: "ansi16",
      noColor: false,
      ascii: true,
      tokens: { accent: "cyan", surface: "black" },
      tokenAliases: { brand: "accent" },
      utilityAliases: { card: "col p-1 bg-surface border-brand" },
      glyphs: { marker: { unicode: "◆", ascii: "+" } },
      recipes: {
        "app-card": {
          base: { layout: { direction: "column", padding: 1 }, paint: { foreground: "brand" } },
          variants: [
            {
              name: "focus",
              when: { state: { focus: true } },
              style: { paint: { emphasis: ["bold"] } },
            },
          ],
        },
      },
    },
  });
});

test("packed facade declarations keep styling types on the public graph", () => {
  assert.match(publicTypesDeclaration, /SytuiStyleClassName/u);
  assert.match(publicTypesDeclaration, /SytuiClassNameValue/u);
  assert.doesNotMatch(publicTypesDeclaration, /from ["']@sytui\/(?:core|jsx|ui|spec)["']/u);
  assert.doesNotMatch(declaration, /from ["']@sytui\/(?:core|jsx|ui|spec)["']/u);
});

test("compiled facade subpaths expose the supported authoring surfaces", () => {
  assert.equal(typeof runtime.jsx, "function");
  assert.equal(typeof runtime.jsxs, "function");
  assert.equal(typeof runtime.Fragment, "function");
  assert.equal(typeof devRuntime.jsxDEV, "function");
  assert.equal(typeof ui.Text, "function");
});

test("compiled facade entrypoint keeps implementation modules private", () => {
  for (const name of [
    "createFacadeInteractionHost",
    "createInputInteractionArtifactSnapshot",
    "createNodeTerminalApp",
    "renderElement",
    "TerminalAppError",
  ]) {
    assert.equal(name in facade, false, `private implementation leaked from sytui: ${name}`);
  }
});

test("compiled facade declarations keep implementation packages private", () => {
  assert.doesNotMatch(declaration, /from ["']@sytui\/(?:core|host-node|jsx|spec)["']/u);
  assert.doesNotMatch(declaration, /export type \{[^}]+\} from ["']@sytui\//u);
  assert.doesNotMatch(inputBindingDeclaration, /from ["']@sytui\/(?:core|host-node|jsx|spec)["']/u);
  assert.doesNotMatch(inputBindingDeclaration, /export type \{[^}]+\} from ["']@sytui\//u);
});

test("compiled facade declarations expose semantic options and supported subpaths", () => {
  for (const name of [
    "SytuiAuthAdapter",
    "SytuiSettingsSource",
    "SytuiSettingsForm",
    "SytuiExternalEditorRequest",
    "SytuiTransactionReceipt",
  ]) {
    assert.match(adaptersDeclaration, new RegExp(`(?:interface|type) ${name}\\b`, "u"));
  }
  assert.match(facadeTypesDeclaration, /readonly advanced\?: SytuiAdvancedAppOptions/u);
  assert.match(facadeTypesDeclaration, /readonly keymap\?:/u);
  assert.match(publicTypesDeclaration, /interface SytuiKeymapInspection/u);
  assert.doesNotMatch(declaration, /interface SytuiAppOptions[\s\S]*readonly environment\?/u);
  assert.match(uiDeclaration, /from ["']@sytui\/ui["']/u);
  assert.match(jsxRuntimeDeclaration, /from ["']@sytui\/jsx\/jsx-runtime["']/u);
  assert.match(jsxDevRuntimeDeclaration, /from ["']@sytui\/jsx\/jsx-dev-runtime["']/u);
  assert.doesNotMatch(uiDeclaration, /@sytui\/host-node/u);
  assert.doesNotMatch(jsxRuntimeDeclaration, /@sytui\/host-node/u);
  assert.doesNotMatch(jsxDevRuntimeDeclaration, /@sytui\/host-node/u);
});

test("compiled ui subpath exposes the canonical application authoring surface", () => {
  const requiredExports = [
    "AppShell",
    "Button",
    "CommandPalette",
    "DataGrid",
    "Dialog",
    "Editor",
    "Input",
    "List",
    "Markdown",
    "Panel",
    "Text",
    "Tree",
    "VirtualizedList",
    "ControllerSet",
    "ListController",
    "SelectionController",
    "TabsController",
    "TextInputController",
    "createActionBinding",
    "createActionRegistry",
    "createControllerSetActionHandler",
    "dispatchControllerAction",
    "withUIThemeGlyphs",
    "cx",
  ];
  for (const name of requiredExports) {
    assert.equal(typeof ui[name], "function", `missing canonical sytui/ui export: ${name}`);
  }
});

test("compiled facade rejects guessed controller, action, theme, and test subpaths", async () => {
  const forbiddenSubpaths = [
    "sytui/controllers",
    "sytui/actions",
    "sytui/themes",
    "sytui/testing",
    "sytui/core",
    "sytui/host-node",
    "sytui/src/index.js",
    "sytui/dist/index.js",
    "sytui/ui/src/index.js",
  ];
  for (const specifier of forbiddenSubpaths) {
    await assert.rejects(
      import(specifier),
      (error) => error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED",
      `private subpath unexpectedly resolved: ${specifier}`,
    );
  }
});

import { describe, expect, it } from "vitest";
import * as extensionApiUi from "../src/extension-api/ui.ts";
import * as extensionUi from "../src/extension-ui.ts";
import * as coreTui from "../src/core/tui/index.ts";

const interactiveExports = [
  "TextPrompt",
  "TextInput",
  "ListDetail",
  "BoardShell",
  "boardShell",
  "AsyncSearchablePicker",
  "ActionBar",
  "ActionList",
  "SettingsPanel",
] as const;

function hasExport(value: object, name: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, name);
}

describe("shared TUI export surface", () => {
  it("publishes interactive components from core and extension-api", () => {
    for (const name of interactiveExports) {
      expect(hasExport(coreTui, name), `core/tui should export ${name}`).toBe(true);
      expect(hasExport(extensionApiUi, name), `extension-api/ui should export ${name}`).toBe(true);
    }
  });

  it("keeps extension-ui focused on stateless and renderer surfaces", () => {
    expect(hasExport(extensionUi, "Text")).toBe(true);
    expect(hasExport(extensionUi, "ListSurface")).toBe(true);
    for (const name of interactiveExports) {
      expect(hasExport(extensionUi, name), `extension-ui must not export ${name}`).toBe(false);
    }
    expect(hasExport(extensionUi, "Input")).toBe(false);
  });
});

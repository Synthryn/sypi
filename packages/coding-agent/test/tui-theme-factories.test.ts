import { describe, expect, it } from "vitest";
import {
  createFormTheme,
  createMarkdownTheme,
  createPickerTheme,
  createSettingsListTheme,
  type ThemeFactoryHost,
} from "../src/core/tui/theme-factories.ts";

const host: ThemeFactoryHost = {
  fg: (color, text) => `<${color}>${text}</${color}>`,
  bold: (text) => `<bold>${text}</bold>`,
  italic: (text) => `<italic>${text}</italic>`,
  underline: (text) => `<underline>${text}</underline>`,
  strikethrough: (text) => `<strike>${text}</strike>`,
};
const highlightCode = (code: string): string[] => [code.toUpperCase()];

describe("TUI theme factories", () => {
  it("builds the shared picker states", () => {
    const theme = createPickerTheme(host);

    expect(theme.selectedText("item")).toBe("<accent>item</accent>");
    expect(theme.title?.("title")).toBe("<bold><accent>title</accent></bold>");
    expect(theme.legend?.("enter select")).toBe("<dim>enter select</dim>");
    expect(theme.emptyState?.("none")).toBe("<muted>none</muted>");
  });

  it("builds form and settings themes from the same host", () => {
    const form = createFormTheme(host);
    const settings = createSettingsListTheme(host);

    expect(form.label("name", true)).toBe("<bold><accent>name</accent></bold>");
    expect(form.value("value", false)).toBe("<muted>value</muted>");
    expect(form.action("submit", true)).toBe("<bold><accent>submit</accent></bold>");
    expect(settings.label("setting", false)).toBe("setting");
    expect(settings.value("value", true)).toBe("<bold><accent>value</accent></bold>");
    expect(settings.cursor).toBe("<bold><accent>→ </accent></bold>");
  });

  it("builds a complete Markdown theme and preserves optional settings", () => {
    const theme = createMarkdownTheme(host, { codeBlockIndent: "    ", highlightCode });

    expect(theme.heading("heading")).toBe("<mdHeading>heading</mdHeading>");
    expect(theme.bold("bold")).toBe("<bold>bold</bold>");
    expect(theme.italic("italic")).toBe("<italic>italic</italic>");
    expect(theme.strikethrough("strike")).toBe("<strike>strike</strike>");
    expect(theme.codeBlockIndent).toBe("    ");
    expect(theme.highlightCode?.("code")).toEqual(["CODE"]);
  });
});

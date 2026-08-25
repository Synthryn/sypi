import type { MarkdownTheme, SettingsListTheme } from "@synthryn/sypi-tui";
import type { ThemeColor } from "../../modes/interactive/theme/theme-palette.ts";
import type { FormTheme } from "./form.ts";
import type { PickerTheme } from "./picker.ts";

export interface ThemeFactoryHost {
  readonly fg: (color: ThemeColor, text: string) => string;
  readonly bold: (text: string) => string;
  readonly italic: (text: string) => string;
  readonly underline: (text: string) => string;
  readonly strikethrough: (text: string) => string;
}

export type PickerThemeHost = Pick<ThemeFactoryHost, "fg" | "bold">;
export type FormThemeHost = PickerThemeHost;
export type SettingsListThemeHost = PickerThemeHost;
export type MarkdownThemeHost = ThemeFactoryHost;

/** Build the standard picker palette around a caller-owned theme. */
export function createPickerTheme(host: PickerThemeHost): PickerTheme {
  return {
    selectedPrefix: (text): string => host.fg("accent", text),
    selectedText: (text): string => host.fg("accent", text),
    description: (text): string => host.fg("muted", text),
    scrollInfo: (text): string => host.fg("muted", text),
    noMatch: (text): string => host.fg("muted", text),
    title: (text): string => host.bold(host.fg("accent", text)),
    legend: (text): string => host.fg("dim", text),
    emptyState: (text): string => host.fg("muted", text),
  };
}

/** Build the standard form palette, including its picker and field states. */
export function createFormTheme(host: FormThemeHost): FormTheme {
  return {
    ...createPickerTheme(host),
    label: (text, focused): string =>
      focused ? host.bold(host.fg("accent", text)) : host.bold(text),
    value: (text, focused): string => host.fg(focused ? "accent" : "muted", text),
    fieldDescription: (text): string => host.fg("muted", text),
    error: (text): string => host.fg("error", text),
    action: (text, enabled): string =>
      enabled ? host.bold(host.fg("accent", text)) : host.fg("dim", text),
    legend: (text): string => host.fg("dim", text),
  };
}

/** Build the standard settings-list palette around a caller-owned theme. */
export function createSettingsListTheme(host: SettingsListThemeHost): SettingsListTheme {
  return {
    label: (text, selected): string => (selected ? host.bold(host.fg("accent", text)) : text),
    value: (text, selected): string =>
      selected ? host.bold(host.fg("accent", text)) : host.fg("muted", text),
    description: (text): string => host.fg("dim", text),
    cursor: host.bold(host.fg("accent", "→ ")),
    hint: (text): string => host.fg("dim", text),
    group: (text): string => host.bold(host.fg("borderAccent", text)),
  };
}

export interface MarkdownThemeOptions {
  readonly highlightCode?: MarkdownTheme["highlightCode"];
  readonly codeBlockIndent?: string;
}

/** Build the standard Markdown palette with optional caller-owned highlighting. */
export function createMarkdownTheme(
  host: MarkdownThemeHost,
  options: MarkdownThemeOptions = {},
): MarkdownTheme {
  return {
    heading: (text): string => host.fg("mdHeading", text),
    link: (text): string => host.fg("mdLink", text),
    linkUrl: (text): string => host.fg("mdLinkUrl", text),
    code: (text): string => host.fg("mdCode", text),
    codeBlock: (text): string => host.fg("mdCodeBlock", text),
    codeBlockBorder: (text): string => host.fg("mdCodeBlockBorder", text),
    quote: (text): string => host.fg("mdQuote", text),
    quoteBorder: (text): string => host.fg("mdQuoteBorder", text),
    hr: (text): string => host.fg("mdHr", text),
    listBullet: (text): string => host.fg("mdListBullet", text),
    bold: (text): string => host.bold(text),
    italic: (text): string => host.italic(text),
    underline: (text): string => host.underline(text),
    strikethrough: (text): string => host.strikethrough(text),
    ...(options.highlightCode === undefined ? {} : { highlightCode: options.highlightCode }),
    ...(options.codeBlockIndent === undefined ? {} : { codeBlockIndent: options.codeBlockIndent }),
  };
}

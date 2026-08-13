import { mountFramedOverlay, type OverlayHost } from "../../core/tui/overlay.ts";
import {
  ComposerQuickPalette,
  type ComposerQuickPaletteItem,
} from "./components/composer-quick-palette.ts";

export type ComposerHelpAction = "/" | ":" | ">" | "$" | "@" | "!" | "!!" | "controls" | "history";
export type QuickControlAction = "model" | "effort" | "plan" | "permissions";

export interface QuickControlValues {
  readonly model: string;
  readonly effort: string;
  readonly plan: string;
  readonly permissions: string;
}

interface OpenComposerQuickPaletteOptions {
  readonly host: OverlayHost;
  readonly title: string;
  readonly prompt: string;
  readonly emptyLabel: string;
  readonly items: readonly ComposerQuickPaletteItem[];
  readonly onSelect: (item: ComposerQuickPaletteItem) => void;
  readonly onError: (error: unknown) => void;
}

function paletteItem(
  value: ComposerHelpAction | QuickControlAction,
  label: string,
  description: string,
): ComposerQuickPaletteItem {
  return { value, label, description };
}

export function openComposerQuickPalette(options: OpenComposerQuickPaletteOptions): void {
  const controller = mountFramedOverlay<ComposerQuickPaletteItem | undefined>(
    options.host,
    (_tui, _theme, _keybindings, done) =>
      new ComposerQuickPalette({
        items: options.items,
        prompt: options.prompt,
        emptyLabel: options.emptyLabel,
        onSelect: (item) => done(item),
        onClose: () => done(undefined),
      }),
    {
      title: options.title,
      size: "normal",
      legend: () => ["type filter · up/down move · enter/click select · esc close"],
      cancelValue: () => undefined,
    },
  );
  void controller.result
    .then((selected): void => {
      if (selected !== undefined) options.onSelect(selected);
      return undefined;
    })
    .catch((error: unknown): void => {
      options.onError(error);
      return undefined;
    });
}

export function composerHelpItems(): readonly ComposerQuickPaletteItem[] {
  return [
    paletteItem("/", "/ commands", "built-in commands and command arguments"),
    paletteItem(":", ": settings", "deep-link to a settings category or row"),
    paletteItem(">", "> extensions", "installed extension commands and prompt templates"),
    paletteItem("$", "$ skills", "invoke an installed skill inline"),
    paletteItem(
      "@",
      "@ context",
      "files, diff, diagnostics, clipboard, output, or indexed symbols",
    ),
    paletteItem("!", "! shell", "recent commands and project scripts; output enters context"),
    paletteItem(
      "!!",
      "!! private shell",
      "run a command without adding its output to model context",
    ),
    paletteItem("controls", "= controls", "model, effort, plan, and project trust"),
    paletteItem(
      "history",
      "ctrl+r history",
      "fuzzy prompt or shell recall without leaving the composer",
    ),
  ];
}

export function quickControlItems(values: QuickControlValues): readonly ComposerQuickPaletteItem[] {
  return [
    paletteItem("model", "model", values.model),
    paletteItem("effort", "effort", values.effort),
    paletteItem("plan", "plan mode", values.plan),
    paletteItem("permissions", "project trust", values.permissions),
  ];
}

export interface ComposerHistoryPalette {
  readonly title: string;
  readonly emptyLabel: string;
  readonly items: readonly ComposerQuickPaletteItem[];
}

export function composerHistoryPalette(
  history: readonly string[],
  draft: string,
): ComposerHistoryPalette {
  const shellOnly = draft.trimStart().startsWith("!");
  const seen = new Set<string>();
  const items = history
    .toReversed()
    .filter((entry) => {
      if (entry.trim() === "" || seen.has(entry)) return false;
      seen.add(entry);
      return !shellOnly || entry.trimStart().startsWith("!");
    })
    .map((entry): ComposerQuickPaletteItem => {
      const normalized = entry.replace(/\s+/gu, " ").trim();
      const shell = entry.trimStart().startsWith("!");
      return {
        value: entry,
        label: normalized,
        description: shell
          ? entry.trimStart().startsWith("!!")
            ? "shell · output excluded"
            : "shell · output included"
          : "prompt",
      };
    });
  return {
    title: shellOnly ? "shell history" : "composer history",
    emptyLabel: shellOnly ? "no shell commands in history" : "composer history is empty",
    items,
  };
}

import { type Component, type RenderContext, wrapTextWithAnsi } from "@synthryn/sypi-tui";
import { APP_NAME, CONFIG_DIR_NAME } from "../config.ts";
import type { Theme } from "../modes/interactive/theme/theme.ts";
import { emitProjectTrustEvent } from "./extensions/runner.ts";
import type {
  ExtensionUIContext,
  LoadExtensionsResult,
  ProjectTrustContext,
} from "./extensions/types.ts";
import type { DefaultProjectTrust } from "./settings-manager.ts";
import { legend } from "./tui/legend.ts";
import {
  COMMIT_BINDING,
  CURSOR_BINDING,
  DISMISS_BINDING,
  type Binding,
} from "./tui/list-surface-event.ts";
import { modalComponent } from "./tui/modal.ts";
import { modalOverlayOptions } from "./tui/overlay.ts";
import { Picker, type PickerTheme } from "./tui/picker.ts";
import {
  getProjectTrustOptions,
  hasTrustRequiringProjectResources,
  type ProjectTrustOption,
  type ProjectTrustStore,
} from "./trust-manager.ts";

export type AppMode = "interactive" | "print" | "json" | "rpc";

const PROJECT_TRUST_TITLE = "Trust project folder?";
const PROJECT_TRUST_BINDINGS: readonly Binding[] = [
  { ...CURSOR_BINDING, action: "move" },
  { ...COMMIT_BINDING, action: "choose" },
  { ...DISMISS_BINDING, pointerHint: "", action: "close" },
];

type BoardCapableProjectTrustUI = ProjectTrustContext["ui"] & Pick<ExtensionUIContext, "custom">;

export interface ResolveProjectTrustedOptions {
  cwd: string;
  trustStore: ProjectTrustStore;
  trustOverride?: boolean;
  defaultProjectTrust?: DefaultProjectTrust;
  extensionsResult?: LoadExtensionsResult;
  projectTrustContext: ProjectTrustContext;
  onExtensionError?: (message: string) => void;
}

function formatProjectTrustPrompt(cwd: string): string {
  return `${PROJECT_TRUST_TITLE}\n${formatProjectTrustMessage(cwd)}`;
}

function formatProjectTrustMessage(cwd: string): string {
  return `${cwd}\n\nThis allows ${APP_NAME} to load ${CONFIG_DIR_NAME} settings and resources, install missing project packages, and execute project extensions.`;
}

function boardCapable(ui: ProjectTrustContext["ui"]): ui is BoardCapableProjectTrustUI {
  return "custom" in ui && typeof ui.custom === "function";
}

function pickerTheme(theme: Theme): PickerTheme {
  return {
    selectedPrefix: (text): string => theme.fg("accent", text),
    selectedText: (text): string => theme.fg("accent", text),
    description: (text): string => theme.fg("muted", text),
    scrollInfo: (text): string => theme.fg("muted", text),
    noMatch: (text): string => theme.fg("muted", text),
    title: (text): string => theme.bold(theme.fg("accent", text)),
    legend: (text): string => theme.fg("dim", text),
    emptyState: (text): string => theme.fg("muted", text),
  };
}

/** Build the typed trust choice list while keeping saved updates attached to each row. */
export function createProjectTrustPicker(
  options: readonly ProjectTrustOption[],
  theme: PickerTheme,
  done: (result: ProjectTrustOption | undefined) => void,
): Picker<ProjectTrustOption> {
  return new Picker({
    items: options.map((option) => ({ value: option, label: option.label })),
    theme,
    maxVisibleRows: 8,
    layout: { regionIdPrefix: "project-trust-option" },
    legend: false,
    onSelect: (selection): void => done(selection.value),
    onCancel: (): void => done(undefined),
  });
}

function projectTrustBoard(
  cwd: string,
  options: readonly ProjectTrustOption[],
  theme: Theme,
  done: (result: ProjectTrustOption | undefined) => void,
): Component {
  const picker = createProjectTrustPicker(options, pickerTheme(theme), done);
  const promptLines = (width: number): string[] =>
    formatProjectTrustMessage(cwd)
      .split("\n")
      .flatMap((line) => (line === "" ? [""] : wrapTextWithAnsi(line, Math.max(1, width))));
  const render = (
    width: number,
    rows: number | undefined,
    context: RenderContext | undefined,
  ): string[] => {
    const prompt = [...promptLines(width), ""];
    const visiblePrompt = rows === undefined ? prompt : prompt.slice(0, Math.max(0, rows - 1));
    const pickerContext = context?.offset(visiblePrompt.length);
    const choices =
      rows === undefined
        ? picker.render(width, pickerContext)
        : picker.renderViewport(width, Math.max(1, rows - visiblePrompt.length), pickerContext);
    const lines = [...visiblePrompt, ...choices];
    return rows === undefined ? lines : lines.slice(0, rows);
  };
  return {
    cancelClaim: picker.cancelClaim,
    inputLayer: picker.inputLayer,
    pointerPolicy: picker.pointerPolicy,
    render: (width, context): string[] => render(width, undefined, context),
    renderViewport: (width, rows, context): string[] => render(width, rows, context),
    handleInput: (data): void => picker.handleInput(data),
    invalidate: (): void => picker.invalidate(),
  };
}

async function selectProjectTrustOption(
  cwd: string,
  ctx: ProjectTrustContext,
): Promise<ProjectTrustOption | undefined> {
  const options = getProjectTrustOptions(cwd, { includeSessionOnly: true });
  if (ctx.mode === "tui" && boardCapable(ctx.ui)) {
    return ctx.ui.custom<ProjectTrustOption | undefined>(
      (_tui, theme, _keybindings, done) =>
        modalComponent(projectTrustBoard(cwd, options, theme, done), {
          title: PROJECT_TRUST_TITLE,
          theme,
          size: "medium",
          legend: legend({
            bindings: PROJECT_TRUST_BINDINGS,
            style: (text): string => theme.fg("dim", text),
          }),
        }),
      {
        overlay: true,
        overlayOptions: (): ReturnType<typeof modalOverlayOptions> =>
          modalOverlayOptions("medium", {
            columns: process.stdout.columns,
            rows: process.stdout.rows,
          }),
      },
    );
  }
  const selected = await ctx.ui.select(
    formatProjectTrustPrompt(cwd),
    options.map((option) => option.label),
  );
  return options.find((option) => option.label === selected);
}

function saveProjectTrustPromptResult(
  trustStore: ProjectTrustStore,
  result: ProjectTrustOption,
): void {
  if (result.updates.length > 0) {
    trustStore.setMany(result.updates);
  }
}

export async function resolveProjectTrusted(
  options: ResolveProjectTrustedOptions,
): Promise<boolean> {
  if (options.trustOverride !== undefined) {
    return options.trustOverride;
  }
  if (!hasTrustRequiringProjectResources(options.cwd)) {
    return true;
  }

  if (options.extensionsResult) {
    const { result, errors } = await emitProjectTrustEvent(
      options.extensionsResult,
      { type: "project_trust", cwd: options.cwd },
      options.projectTrustContext,
    );
    for (const error of errors) {
      options.onExtensionError?.(
        `Extension "${error.extensionPath}" project_trust error: ${error.error}`,
      );
    }
    if (result) {
      const trusted = result.trusted === "yes";
      if (result.remember === true) {
        options.trustStore.set(options.cwd, trusted);
      }
      return trusted;
    }
  }

  const decision = options.trustStore.get(options.cwd);
  if (decision !== null) {
    return decision;
  }

  switch (options.defaultProjectTrust ?? "ask") {
    case "always":
      return true;
    case "never":
      return false;
    case "ask":
      break;
  }

  if (!options.projectTrustContext.hasUI) {
    return false;
  }

  const selected = await selectProjectTrustOption(options.cwd, options.projectTrustContext);
  if (selected !== undefined) {
    saveProjectTrustPromptResult(options.trustStore, selected);
    return selected.trusted;
  }
  return false;
}

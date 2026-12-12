import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
  sensitive,
} from "../registry.ts";

/** The pane kinds that run an external program; each has its own `<kind>*` settings. */
export const PANE_KINDS = ["lazygit", "nvim"] as const;
export type PaneKind = (typeof PANE_KINDS)[number];

const ui = (group: string, label: string) => ({ tab: "Interface", group, label });

const INSTALL: Record<PaneKind, string> = {
  lazygit: "Install it with `brew install lazygit` (or see github.com/jesseduffield/lazygit).",
  nvim: "Install it with `brew install neovim` (or see neovim.io).",
};

const text = (id: string, value: string, description: string, group: string, label: string) =>
  textSetting({
    id: `panes.${id}`,
    default: value,
    empty: true,
    description,
    ui: ui(group, label),
  });

const kindSettings = (kind: PaneKind) => {
  const group = kind === "lazygit" ? "Lazygit pane" : "Neovim pane";
  return {
    command: sensitive(
      textSetting({
        id: `panes.${kind}Command`,
        default: kind,
        description: `Executable of the ${kind} pane, found on PATH when it has no slash.`,
        ui: ui(group, "Command"),
      }),
    ),
    args: sensitive(
      text(
        `${kind}Args`,
        "",
        `Arguments of the ${kind} pane, separated by spaces.`,
        group,
        "Arguments",
      ),
    ),
    cwd: sensitive(
      text(
        `${kind}Cwd`,
        "",
        `Working directory of the ${kind} pane; empty is the session's workspace.`,
        group,
        "Working directory",
      ),
    ),
    title: text(
      `${kind}Title`,
      kind,
      `Tab title of the ${kind} pane; {path} is the file it opened, if any.`,
      group,
      "Tab title",
    ),
    installHint: text(
      `${kind}InstallHint`,
      INSTALL[kind],
      `Shown after "is not installed" when the ${kind} executable cannot be found.`,
      group,
      "Install hint",
    ),
  };
};

const panesPlacement = choiceSetting({
  id: "panes.placement",
  default: "right",
  options: ["right", "bottom"] as const,
  description: "Where the pane area sits next to the conversation.",
  ui: ui("Panes", "Placement"),
});
const panesRightColumns = intSetting({
  id: "panes.rightColumns",
  default: 90,
  min: 20,
  max: 400,
  description: "Columns of the pane area when it sits on the right.",
  ui: ui("Panes", "Right width"),
});
const panesBottomRows = intSetting({
  id: "panes.bottomRows",
  default: 20,
  min: 4,
  max: 200,
  description: "Rows of the pane area when it sits at the bottom.",
  ui: ui("Panes", "Bottom height"),
});
const panesMinMainColumns = intSetting({
  id: "panes.minMainColumns",
  default: 40,
  min: 10,
  max: 200,
  description: "Columns left to the conversation; a right pane gives way to keep them.",
  ui: ui("Panes", "Conversation columns kept"),
});
const panesMinMainRows = intSetting({
  id: "panes.minMainRows",
  default: 14,
  min: 4,
  max: 100,
  description: "Rows left to the conversation; a bottom pane gives way to keep them.",
  ui: ui("Panes", "Conversation rows kept"),
});
const panesFullscreen = boolSetting({
  id: "panes.fullscreen",
  default: false,
  description:
    "A pane opens over the whole conversation area; Esc chord or the toggle restores it.",
  ui: ui("Panes", "Open full screen"),
});
const panesCloseLabel = text(
  "closeLabel",
  "×",
  "Label of the button that closes a pane tab.",
  "Panes",
  "Close label",
);
const panesFullscreenLabel = text(
  "fullscreenLabel",
  "full screen",
  "Label of the button that makes the pane area fill the conversation area.",
  "Panes",
  "Full screen label",
);
const panesRestoreLabel = text(
  "restoreLabel",
  "restore",
  "Label of the button that returns a full screen pane to its place.",
  "Panes",
  "Restore label",
);
const panesUnavailable = text(
  "unavailable",
  "{command} is not installed.",
  "Shown in place of a pane whose executable is missing; {command} is its name.",
  "Panes",
  "Missing executable message",
);
const panesExited = text(
  "exited",
  "{title} exited with {code}.",
  "Shown under a pane whose program ended; {title} is its tab title, {code} its exit code or signal.",
  "Panes",
  "Exit message",
);
const panesOnExit = choiceSetting({
  id: "panes.onExit",
  default: "closeOnSuccess",
  options: ["keep", "close", "closeOnSuccess"] as const,
  labels: { closeOnSuccess: "Close if it succeeded" },
  description:
    "What happens to a pane whose program ended: keep its tab with the exit state, close it, or close it only when the exit code is 0.",
  ui: ui("Panes", "When a program exits"),
});
const panesRestartLabel = text(
  "restartLabel",
  "restart",
  "Label of the button on an exited pane that runs its program again.",
  "Panes",
  "Restart label",
);
const panesOpenInEditor = text(
  "openInEditorLabel",
  "open in nvim",
  "Button on read, edit and write tool cards that opens their file in the Neovim pane; empty hides it.",
  "Panes",
  "Tool card button",
);

const panesPrograms = sensitive(
  text(
    "programs",
    "",
    "Programs for terminals that installed packages declare, as `kind=command arguments`, entries separated by a lone `;` (quote an argument that holds spaces). A package can open only a kind listed here.",
    "Panes",
    "Programs for package terminals",
  ),
);

const lazygit = kindSettings("lazygit");
const nvim = kindSettings("nvim");

export const PANES_SETTINGS = [
  panesPlacement,
  panesRightColumns,
  panesBottomRows,
  panesMinMainColumns,
  panesMinMainRows,
  panesFullscreen,
  panesCloseLabel,
  panesFullscreenLabel,
  panesRestoreLabel,
  panesUnavailable,
  panesExited,
  panesOnExit,
  panesRestartLabel,
  panesOpenInEditor,
  panesPrograms,
  ...Object.values(lazygit),
  ...Object.values(nvim),
] as const;

const KINDS = { lazygit, nvim } as const;

/** What one external-program pane runs. */
export interface PaneKindConfig {
  readonly command: string;
  readonly args: string;
  readonly cwd: string;
  readonly title: string;
  readonly installHint: string;
}

export interface PanesConfig {
  readonly placement: "right" | "bottom";
  readonly rightColumns: number;
  readonly bottomRows: number;
  readonly minMainColumns: number;
  readonly minMainRows: number;
  readonly fullscreen: boolean;
  readonly closeLabel: string;
  readonly fullscreenLabel: string;
  readonly restoreLabel: string;
  readonly unavailable: string;
  readonly exited: string;
  readonly onExit: "keep" | "close" | "closeOnSuccess";
  readonly restartLabel: string;
  readonly openInEditorLabel: string;
  readonly kinds: Readonly<Record<PaneKind, PaneKindConfig>>;
  /** Programs of the terminals packages declare, as the person wrote them. */
  readonly programs: string;
}

export function panesConfig(get: <T>(definition: SettingDefinition<T>) => T): PanesConfig {
  const kind = (id: PaneKind): PaneKindConfig => ({
    command: get(KINDS[id].command),
    args: get(KINDS[id].args),
    cwd: get(KINDS[id].cwd),
    title: get(KINDS[id].title),
    installHint: get(KINDS[id].installHint),
  });
  return {
    placement: get(panesPlacement),
    rightColumns: get(panesRightColumns),
    bottomRows: get(panesBottomRows),
    minMainColumns: get(panesMinMainColumns),
    minMainRows: get(panesMinMainRows),
    fullscreen: get(panesFullscreen),
    closeLabel: get(panesCloseLabel),
    fullscreenLabel: get(panesFullscreenLabel),
    restoreLabel: get(panesRestoreLabel),
    unavailable: get(panesUnavailable),
    exited: get(panesExited),
    onExit: get(panesOnExit),
    restartLabel: get(panesRestartLabel),
    openInEditorLabel: get(panesOpenInEditor),
    kinds: { lazygit: kind("lazygit"), nvim: kind("nvim") },
    programs: get(panesPrograms),
  };
}

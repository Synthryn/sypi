/** A whole bar in one choice: the settings it writes (everything else is left as it is). */
export interface Preset {
  readonly id: string;
  readonly name: string;
  /** What the preset is, for the Preset setting's description; unset when its name says it. */
  readonly blurb?: string;
  /** How its segments are joined when that is not the separator text (a `statusline.separatorStyle`). */
  readonly style?: "powerline" | "powerline-thin";
  /** A line is drawn across the gap between the left and right groups. */
  readonly rule?: boolean;
  /** Per-segment glyphs and tones, under the user's own `segmentIcons` / `segmentTones`. */
  readonly icons?: Readonly<Record<string, string>>;
  readonly tones?: Readonly<Record<string, string>>;
  /** How the git and workspace segments word themselves under this preset. */
  readonly gitDetail?: "count" | "split" | "none";
  readonly workspaceStyle?: "path" | "name" | "short";
  readonly values: Readonly<{
    left: string;
    center: string;
    right: string;
    separator: string;
    chips: boolean;
    density: "compact" | "comfortable" | "spacious";
  }>;
}

export const PRESETS: readonly Preset[] = [
  {
    id: "minimal",
    name: "Minimal",
    values: {
      left: "runtime,workspace",
      center: "",
      right: "run",
      separator: "  \u00b7  ",
      chips: false,
      density: "comfortable",
    },
  },
  {
    id: "developer",
    name: "Developer",
    values: {
      left: "runtime,workspace,git",
      center: "",
      right: "mode,plan,context,cost,model,changes,run",
      separator: "  \u00b7  ",
      chips: false,
      density: "comfortable",
    },
  },
  {
    id: "full",
    name: "Full",
    values: {
      left: "runtime,workspace,git,changes",
      center: "focus,clock",
      right:
        "mode,plan,subscription,context,cost,agents,jobs,notifications,model,versions,load,battery,run,host",
      separator: "  \u00b7  ",
      chips: false,
      density: "compact",
    },
  },
  {
    id: "chips",
    name: "Chips",
    values: {
      left: "runtime,workspace",
      center: "",
      right: "context,model,clock,run",
      separator: "  \u00b7  ",
      chips: true,
      density: "comfortable",
    },
  },
  {
    // Oh My Pi's bar: profile, model, folder, git and context in a run joined by thin chevrons,
    // a line across the gap and the cost at the right.
    id: "omp",
    name: "Oh My Pi",
    blurb:
      "Oh My Pi's bar: profile, model, folder, git and context joined by thin chevrons, a line across the gap",
    style: "powerline-thin",
    rule: true,
    icons: { profile: "\u2316", model: "\u25d0", workspace: "\u25a3", git: "\u2387" },
    tones: { model: "accent", workspace: "info", git: "info" },
    gitDetail: "split",
    workspaceStyle: "short",
    values: {
      left: "profile,model,workspace,git,context",
      center: "",
      right: "cost",
      separator: "",
      chips: false,
      density: "comfortable",
    },
  },
];

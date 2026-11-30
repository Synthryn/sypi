/** A whole bar in one choice: the settings it writes (everything else is left as it is). */
export interface Preset {
  readonly id: string;
  readonly name: string;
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
];

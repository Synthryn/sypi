import type { SegmentId } from "./config.ts";

const seg = (id: SegmentId) => `status-styles.${id}`;
/** Built-in segments the preview can draw as placeholders; others a layout names are left out of the preview. */
const BUILT_IN: Readonly<Record<string, string>> = {
  runtime: "runtime",
  workspace: "~/project",
  run: "idle",
  context: "ctx 12%",
  theme: "paper",
};

export interface Preset {
  readonly id: string;
  readonly name: string;
  readonly about: string;
  readonly left: readonly string[];
  readonly right: readonly string[];
  /** This package's segments the layout shows (the rest stay off and do no work). */
  readonly segments: readonly SegmentId[];
  readonly separator: string;
  readonly chips: boolean;
}

export const PRESETS: readonly Preset[] = [
  {
    id: "minimal",
    name: "Minimal",
    about: "Where you are and whether it is running; nothing from this package.",
    left: ["runtime", "workspace"],
    right: ["run"],
    segments: [],
    separator: "  ·  ",
    chips: false,
  },
  {
    id: "developer",
    name: "Developer",
    about: "Git branch and changes, the model and the session's cost.",
    left: ["runtime", "workspace", seg("git")],
    right: ["mode", "plan", "context", seg("model"), seg("cost"), "run"],
    segments: ["git", "model", "cost"],
    separator: "  ·  ",
    chips: false,
  },
  {
    id: "full",
    name: "Full",
    about: "Everything: git, versions, model, cost, load, battery, focus timer and clock.",
    left: ["runtime", "workspace", seg("git"), seg("versions")],
    right: [
      "mode",
      "plan",
      "subscription",
      "context",
      "agents",
      "jobs",
      "notifications",
      seg("model"),
      seg("cost"),
      seg("load"),
      seg("battery"),
      seg("focus"),
      seg("clock"),
      "run",
      "theme",
      "host",
    ],
    segments: ["git", "versions", "model", "cost", "load", "battery", "focus", "clock"],
    separator: "  ·  ",
    chips: false,
  },
  {
    id: "powerline",
    name: "Powerline-like",
    about: "Developer layout plus the clock, each segment a chip with an arrow between them.",
    left: ["runtime", "workspace", seg("git")],
    right: ["context", seg("model"), seg("cost"), seg("clock"), "run"],
    segments: ["git", "model", "cost", "clock"],
    separator: " \ue0b0 ",
    chips: true,
  },
];

/** The preset's status line as text, with the live text of this package's segments where it has any. */
export function preview(preset: Preset, live: Partial<Record<SegmentId, string>>): string {
  const draw = (ids: readonly string[]) =>
    ids
      .map((id) =>
        id.startsWith("status-styles.")
          ? live[id.slice("status-styles.".length) as SegmentId]
          : BUILT_IN[id],
      )
      .filter(Boolean)
      .join(preset.separator);
  return `${draw(preset.left)}   ›››   ${draw(preset.right)}`;
}

const toml = (value: string | boolean) =>
  typeof value === "boolean" ? String(value) : JSON.stringify(value);

/** Sets the preset's keys in the `[statusline]` table of a settings file, leaving everything else as it was. */
export function patchToml(existing: string | null, preset: Preset): string {
  const entries: [string, string][] = [
    ["left", toml(preset.left.join(","))],
    ["right", toml(preset.right.join(","))],
    ["separator", toml(preset.separator)],
    ["chips", toml(preset.chips)],
  ];
  const lines = (existing ?? "").split("\n");
  const start = lines.findIndex((line) => /^\s*\[statusline\]\s*(#.*)?$/u.test(line));
  if (start < 0) {
    const body = (existing ?? "").replace(/\n*$/u, "");
    const table = ["[statusline]", ...entries.map(([k, v]) => `${k} = ${v}`)].join("\n");
    return `${body === "" ? "" : `${body}\n\n`}${table}\n`;
  }
  let end = lines.findIndex((line, at) => at > start && /^\s*\[/u.test(line));
  if (end < 0) end = lines.length;
  for (const [key, value] of entries) {
    const at = lines.findIndex(
      (line, i) => i > start && i < end && new RegExp(`^\\s*${key}\\s*=`, "u").test(line),
    );
    if (at >= 0) lines[at] = `${key} = ${value}`;
    else {
      let last = end - 1;
      while (last > start && lines[last]?.trim() === "") last--;
      lines.splice(last + 1, 0, `${key} = ${value}`);
      end++;
    }
  }
  return lines.join("\n");
}

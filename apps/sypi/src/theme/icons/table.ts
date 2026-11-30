import { TOOL_KINDS } from "../../config/domains/tools.ts";
import { BASE_DESIGN, ICON_IDS, type IconId } from "../tokens.ts";

/** A set of glyphs; a key it leaves out is drawn from the unicode pack. */
export interface IconPack {
  readonly id: string;
  readonly name: string;
  readonly icons: Readonly<Record<string, string>>;
}

/** What each file-type glyph stands for; a path is classed by its extension. */
export const FILE_KINDS = [
  "Code",
  "Text",
  "Image",
  "Data",
  "Config",
  "Shell",
  "Doc",
  "Archive",
] as const;

const toolIcons = Object.fromEntries(TOOL_KINDS.map((kind) => [`tools.icons.${kind}`, ""]));
const fileIcons = Object.fromEntries(FILE_KINDS.map((kind) => [`file${kind}`, "\u25ab"]));

/**
 * Every glyph a pack may set, at the value the unicode pack gives it. Keys are a theme icon id
 * (`success`), a config path (`todos.glyphs.done`) or a file glyph (`file`, `folder`, `skill`,
 * `fileCode`...). A config path is only replaced while the user has left that setting at the
 * value here: a glyph the user chose is never swapped for a pack's.
 */
export const UNICODE_ICONS: Readonly<Record<string, string>> = {
  ...BASE_DESIGN.icons,
  "todos.glyphs.open": "\u25be",
  "todos.glyphs.closed": "\u25b8",
  "todos.glyphs.pending": "\u25cb",
  "todos.glyphs.inProgress": "\u25ba",
  "todos.glyphs.done": "\u25cf",
  "todos.glyphs.dropped": "\u00d7",
  "goal.glyphs.active": "\u25ba",
  "goal.glyphs.paused": "\u2016",
  "goal.glyphs.complete": "\u25cf",
  "goal.bar.filled": "\u2588",
  "goal.bar.empty": "\u2591",
  "tools.openGlyph": "\u25be",
  "tools.closedGlyph": "\u25b8",
  "tools.spinnerFrames": "\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f",
  ...toolIcons,
  "transcript.thinkingOpenGlyph": "\u25be",
  "transcript.thinkingClosedGlyph": "\u25b8",
  "jobs.glyphs.running": "\u25c6",
  "jobs.glyphs.done": "\u25cf",
  "jobs.glyphs.failed": "\u2715",
  "jobs.glyphs.cancelled": "\u25a0",
  "jobs.glyphs.timed_out": "\u25b2",
  "subagents.glyphs.queued": "\u25cb",
  "subagents.glyphs.running": "\u25c6",
  "subagents.glyphs.stopping": "\u25c7",
  "subagents.glyphs.completed": "\u25cf",
  "subagents.glyphs.failed": "\u2715",
  "subagents.glyphs.stopped": "\u25a0",
  "center.iconRun": "\u25b6",
  "center.iconApproval": "\u25c7",
  "center.iconJob": "\u2699",
  "center.iconPlugin": "\u25a3",
  "center.iconSystem": "\u2022",
  "center.iconSubscription": "\u231b",
  "center.unreadMark": "\u25cf",
  "ask.radioOn": "\u25cf",
  "ask.radioOff": "\u25cb",
  "ask.checkOn": "\u25a0",
  "ask.checkOff": "\u25a1",
  "onboarding.text.dotDone": "\u25cf",
  "onboarding.text.dotCurrent": "\u25c9",
  "onboarding.text.dotTodo": "\u25cb",
  "onboarding.text.optionOn": "\u25cf",
  "onboarding.text.optionOff": "\u25cb",
  "onboarding.text.bundleIconCode": "\u03bb",
  "onboarding.text.bundleIconAgent": "\u2726",
  "onboarding.text.bundleIconWeb": "\u25cd",
  "onboarding.text.bundleIconCloud": "\u2601",
  "onboarding.text.bundleIconData": "\u25a4",
  "onboarding.text.bundleIconDocs": "\u270e",
  "onboarding.text.bundleIconGit": "\u2387",
  "onboarding.text.bundleIconMinimal": "\u25c7",
  "onboarding.text.bundleIconAssistant": "\u263e",
  "onboarding.text.bundleIconOncall": "\u260e",
  "onboarding.text.bundleIconTeam": "\u263a",
  "onboarding.text.bundleIconDefault": "\u25a3",
  "quit.markOn": "\u25a0",
  "quit.markOff": "\u25a1",
  "toasts.closeGlyph": "\u2715",
  file: "\u25ab",
  folder: "\u25aa",
  skill: "\u25c8",
  ...fileIcons,
};

export const ICON_KEYS: readonly string[] = Object.keys(UNICODE_ICONS);

const THEME_KEYS: ReadonlySet<string> = new Set(ICON_IDS);
export const isThemeIcon = (key: string): key is IconId => THEME_KEYS.has(key);

const BY_EXTENSION: Readonly<Record<string, (typeof FILE_KINDS)[number]>> = Object.fromEntries(
  (
    [
      [
        "Code",
        "ts tsx js jsx mjs cjs rs go py rb java kt swift c h cc cpp hpp cs php lua zig sql css scss html vue svelte",
      ],
      ["Text", "txt log rst tex"],
      ["Doc", "md mdx adoc pdf"],
      ["Image", "png jpg jpeg gif webp svg ico bmp avif"],
      ["Data", "json jsonl csv tsv xml ndjson parquet"],
      ["Config", "toml yaml yml ini env lock conf cfg"],
      ["Shell", "sh bash zsh fish ps1"],
      ["Archive", "zip tar gz tgz bz2 xz 7z rar"],
    ] as const
  ).flatMap(([kind, list]) => list.split(" ").map((ext) => [ext, kind] as const)),
);

/** The file glyph key for a workspace path (a trailing `/` is a folder). */
export function fileIconKey(path: string): string {
  if (path.endsWith("/")) return "folder";
  const ext = /\.([A-Za-z0-9]+)$/u.exec(path)?.[1]?.toLowerCase() ?? "";
  const kind = BY_EXTENSION[ext];
  return kind === undefined ? "file" : `file${kind}`;
}

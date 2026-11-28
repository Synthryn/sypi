/** Icon packs in the file format SyPi reads from `<themes folder>/icons/<id>.json`. */
export interface PackIcons {
  readonly id: string;
  readonly name: string;
  readonly icons: Readonly<Record<string, string>>;
}

/** Quiet outline marks: open shapes for every state that has not finished. */
const outline: PackIcons = {
  id: "outline",
  name: "Outline",
  icons: {
    gem: "\u25c7",
    session: "\u25cc",
    user: "\u25b7",
    assistant: "\u25c1",
    tool: "\u25ab",
    success: "\u25cb",
    warning: "\u25b3",
    danger: "\u2297",
    "todos.glyphs.pending": "\u25cc",
    "todos.glyphs.inProgress": "\u25d0",
    "todos.glyphs.done": "\u25cb",
    "todos.glyphs.dropped": "\u2298",
    "jobs.glyphs.running": "\u25d0",
    "jobs.glyphs.done": "\u25cb",
    "jobs.glyphs.failed": "\u2297",
    "jobs.glyphs.cancelled": "\u25a1",
    "jobs.glyphs.timed_out": "\u25b3",
    "subagents.glyphs.running": "\u25d0",
    "subagents.glyphs.completed": "\u25cb",
    "subagents.glyphs.failed": "\u2297",
    "subagents.glyphs.stopped": "\u25a1",
    "center.unreadMark": "\u25c9",
    "toasts.closeGlyph": "\u2297",
  },
};

/** Heavy solid marks for small, low-resolution or high-contrast displays. */
const heavy: PackIcons = {
  id: "heavy",
  name: "Heavy",
  icons: {
    gem: "\u2b25",
    success: "\u2714",
    warning: "\u26a0",
    danger: "\u2716",
    prompt: "\u276f",
    "todos.glyphs.pending": "\u25a1",
    "todos.glyphs.inProgress": "\u25b6",
    "todos.glyphs.done": "\u25a0",
    "todos.glyphs.dropped": "\u2716",
    "jobs.glyphs.running": "\u25b6",
    "jobs.glyphs.done": "\u2714",
    "jobs.glyphs.failed": "\u2716",
    "subagents.glyphs.queued": "\u25a1",
    "subagents.glyphs.running": "\u25b6",
    "subagents.glyphs.completed": "\u2714",
    "subagents.glyphs.failed": "\u2716",
    "toasts.closeGlyph": "\u2716",
    "tools.openGlyph": "\u25bc",
    "tools.closedGlyph": "\u25b6",
  },
};

/** Letters in brackets for tools and files: no symbol font needed, still scannable. */
const tags: PackIcons = {
  id: "tags",
  name: "Tags",
  icons: {
    "tools.icons.read": "[r]",
    "tools.icons.search": "[s]",
    "tools.icons.edit": "[e]",
    "tools.icons.write": "[w]",
    "tools.icons.bash": "[$]",
    "tools.icons.mcp": "[m]",
    "tools.icons.web": "[@]",
    "tools.icons.skill": "[k]",
    "tools.icons.har": "[h]",
    "tools.icons.plugin": "[p]",
    "tools.icons.wait": "[~]",
    "tools.icons.ask": "[?]",
    "tools.icons.other": "[*]",
    file: "[f]",
    folder: "[d]",
    skill: "[k]",
    fileCode: "[c]",
    fileText: "[t]",
    fileImage: "[i]",
    fileData: "[j]",
    fileConfig: "[y]",
    fileShell: "[$]",
    fileDoc: "[m]",
    fileArchive: "[z]",
  },
};

export const ICON_PACKS: readonly PackIcons[] = [outline, heavy, tags];

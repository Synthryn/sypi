import {
  boolSetting,
  choiceSetting,
  intSetting,
  sensitive,
  type SettingDefinition,
} from "../registry.ts";

const RESTART = " Read when the runtime starts.";
const base = { scopes: ["global"], hot: false } as const;
const ui = (group: string, label: string) => ({ tab: "Runtime", group, label });

const parallelReads = boolSetting({
  id: "runtime.parallelReads",
  default: true,
  description: `Run the read-only tool calls of one turn (read, search, workspace search, glob, skill resources) at the same time; results keep the order of the calls. Edits, writes, commands and approvals always run one after another.${RESTART}`,
  ui: ui("Tools", "Parallel reads"),
  ...base,
});
const commandTimeoutMax = sensitive(
  intSetting({
    id: "command.timeoutMax",
    default: 300,
    min: 1,
    max: 300,
    description: `Longest time limit, in seconds, the agent may ask for on one command (timeoutSeconds); a larger request is lowered to this. A command that names no time uses the command time limit.${RESTART}`,
    ui: ui("Commands", "Command time ceiling (s)"),
    ...base,
  }),
);
const listMaxEntries = intSetting({
  id: "tools.listMaxEntries",
  default: 200,
  min: 10,
  max: 2000,
  description: `Most entries a read of a directory lists; the rest are counted and marked cut.${RESTART}`,
  ui: ui("Tools", "Directory listing entries"),
  ...base,
});
const imageMaxBytes = intSetting({
  id: "read.imageMaxBytes",
  default: 600_000,
  min: 16384,
  max: 675_000,
  description: `Largest png, jpg or webp image file a read returns to the model; a larger file is refused (a tool result must fit one 1 MiB conversation record, so the limit tops out at 675000). Images are returned only when the profile does not withhold images.${RESTART}`,
  ui: ui("Tools", "Image read size (bytes)"),
  ...base,
});
const pdfPageImages = choiceSetting({
  id: "pdf.pageImages",
  default: "auto",
  options: ["off", "auto", "always"],
  description: `Whether reading a PDF also returns its pages as images (needs pdftoppm from poppler; the text is always read). off: text only. auto: images only for pages with no text layer, such as scans. always: the first pdf.maxImagePages pages. Images reach the model only when the provider takes images in tool results and the profile does not withhold them.${RESTART}`,
  ui: ui("Tools", "PDF page images"),
  ...base,
});
const pdfMaxImagePages = intSetting({
  id: "pdf.maxImagePages",
  default: 4,
  min: 1,
  max: 10,
  description: `Most page images one PDF read returns. The images also share the read.imageMaxBytes limit; pages that do not fit are left out and the result says so.${RESTART}`,
  ui: ui("Tools", "PDF image pages"),
  ...base,
});
const pdfImageScale = intSetting({
  id: "pdf.imageScale",
  default: 150,
  min: 25,
  max: 300,
  description: `Size of a PDF page image as a percentage of 72 dpi (150 renders at 108 dpi). A page that exceeds the image size limit is retried at half this size.${RESTART}`,
  ui: ui("Tools", "PDF image scale (%)"),
  ...base,
});
const searchRegex = boolSetting({
  id: "search.regex",
  default: true,
  description: `Let workspace search take a regular expression as well as literal text. Off refuses a regular-expression search.${RESTART}`,
  ui: ui("Tools", "Regular-expression search"),
  ...base,
});
const searchGitignore = boolSetting({
  id: "search.gitignore",
  default: true,
  description: `Whether workspace search and glob leave out files git ignores when the call does not say. Outside a git repository nothing is ignored.${RESTART}`,
  ui: ui("Tools", "Search skips git-ignored files"),
  ...base,
});
const globMaxResults = intSetting({
  id: "tools.globMaxResults",
  default: 200,
  min: 1,
  max: 1000,
  description: `Most paths one glob call returns; the call may ask for fewer.${RESTART}`,
  ui: ui("Tools", "Glob results"),
  ...base,
});
const globTimeoutSeconds = intSetting({
  id: "tools.globTimeoutSeconds",
  default: 10,
  min: 1,
  max: 60,
  description: `Seconds one glob call may spend walking the workspace before it returns what it has, marked cut.${RESTART}`,
  ui: ui("Tools", "Glob time limit (s)"),
  ...base,
});
const maxLineChars = intSetting({
  id: "tools.maxLineChars",
  default: 2000,
  min: 80,
  max: 100000,
  description: `Longest line, in characters, shown in file reads, search results and command output; a longer line is cut and marked with how many characters were left out.${RESTART}`,
  ui: ui("Tools", "Longest line shown (chars)"),
  ...base,
});

const outputInlineBytes = intSetting({
  id: "tools.outputInlineBytes",
  default: 51200,
  min: 4096,
  max: 1048576,
  description: `Bytes of one command output stream shown to the agent; a longer one keeps its start and end, and the whole output stays readable through its @out address.${RESTART}`,
  ui: ui("Tools", "Command output shown (bytes)"),
  ...base,
});
const outputInlineLines = intSetting({
  id: "tools.outputInlineLines",
  default: 3000,
  min: 10,
  max: 100000,
  description: `Lines of one command output stream shown to the agent before its middle is left out and the rest is read through its @out address.${RESTART}`,
  ui: ui("Tools", "Command output shown (lines)"),
  ...base,
});
const outputMaxBytes = intSetting({
  id: "tools.outputMaxBytes",
  default: 16777216,
  min: 65536,
  max: 67108864,
  description: `Bytes of one command output stream kept to be read back through its @out address; a larger one keeps its start and end.${RESTART}`,
  ui: ui("Tools", "Command output kept (bytes)"),
  ...base,
});

export const CORE_TOOL_SETTINGS = [
  parallelReads,
  commandTimeoutMax,
  listMaxEntries,
  imageMaxBytes,
  pdfPageImages,
  pdfMaxImagePages,
  pdfImageScale,
  searchRegex,
  searchGitignore,
  globMaxResults,
  globTimeoutSeconds,
  maxLineChars,
  outputInlineBytes,
  outputInlineLines,
  outputMaxBytes,
] as const;

/** The core-tool choices the runtime is launched with, in the field names its `--tuning` argument reads. */
export function toolsTuning(
  get: <T>(definition: SettingDefinition<T>) => T,
): Record<string, unknown> {
  return {
    parallelReads: get(parallelReads),
    commandTimeoutMax: get(commandTimeoutMax),
    listMaxEntries: get(listMaxEntries),
    imageMaxBytes: get(imageMaxBytes),
    pdfPageImages: get(pdfPageImages),
    pdfMaxImagePages: get(pdfMaxImagePages),
    pdfImageScale: get(pdfImageScale),
    searchRegex: get(searchRegex),
    searchGitignore: get(searchGitignore),
    globMaxResults: get(globMaxResults),
    globTimeoutSeconds: get(globTimeoutSeconds),
    maxLineChars: get(maxLineChars),
    outputInlineBytes: get(outputInlineBytes),
    outputInlineLines: get(outputInlineLines),
    outputMaxBytes: get(outputMaxBytes),
  };
}

/**
 * The icons that stand for commands: id -> [unicode, nerd-font, ascii, emoji]. Every pack draws
 * every one (a pack never shows an empty cell), and an id a pack file leaves out falls back to
 * the unicode glyph. `command` is the generic glyph an unknown icon id resolves to.
 */
export const COMMAND_ICONS = {
  command: ["\u2318", "\uf101", "/", "\u26a1"],
  sliders: ["\u21c5", "\uf1de", "=", "\u{1f39b}"],
  theme: ["\u25d1", "\uf1fc", "t", "\u{1f3a8}"],
  exit: ["\u25c1", "\uf011", "<", "\u{1f6aa}"],
  plus: ["\u271a", "\uf067", "+", "\u2728"],
  inbox: ["\u2709", "\uf0f3", "@", "\u{1f514}"],
  history: ["\u21ba", "\uf1da", "h", "\u{1f552}"],
  expand: ["\u2195", "\uf0b2", "v", "\u2195"],
  todos: ["\u2611", "\uf0ae", "x", "\u2705"],
  up: ["\u25b4", "\uf077", "^", "\u{1f53c}"],
  down: ["\u25be", "\uf078", "v", "\u{1f53d}"],
  terminal: ["$", "\uf120", "$", "\u{1f4bb}"],
  branch: ["\u03a8", "\uf126", "Y", "\u{1f500}"],
  edit: ["\u270e", "\uf044", "e", "\u270f"],
  fullscreen: ["\u25a3", "\uf065", "#", "\u{1f533}"],
  agents: ["\u2726", "\uf0c0", "A", "\u{1f916}"],
  jobs: ["\u25b6", "\uf085", ">", "\u{1f3c3}"],
  focus: ["\u262f", "\uf06c", "z", "\u{1f9d8}"],
  split: ["\u25eb", "\uf0db", "|", "\u{1f4d0}"],
  model: ["\u25ce", "\uf2db", "m", "\u{1f9e0}"],
  signin: ["\u2192", "\uf090", ">", "\u{1f511}"],
  signout: ["\u2190", "\uf08b", "<", "\u{1f44b}"],
  workspace: ["\u2750", "\uf07b", "/", "\u{1f4c1}"],
  ask: ["\u2047", "\uf059", "q", "\u2753"],
  compact: ["\u2261", "\uf066", "=", "\u{1f5dc}"],
  tree: ["\u2514", "\uf0e8", "|", "\u{1f333}"],
  keyboard: ["\u2328", "\uf11c", "k", "\u2328"],
  help: ["?", "\uf128", "h", "\u2754"],
  pin: ["\u2691", "\uf08d", "!", "\u{1f4cc}"],
  home: ["\u2302", "\uf015", "h", "\u{1f3e0}"],
  copy: ["\u29c9", "\uf0c5", "c", "\u{1f4cb}"],
  shield: ["\u26e8", "\uf132", "#", "\u{1f6e1}"],
  plug: ["\u2301", "\uf1e6", "~", "\u{1f50c}"],
  bug: ["\u2623", "\uf188", "b", "\u{1f41b}"],
  status: ["\u25a4", "\uf080", "s", "\u{1f4ca}"],
  tab: ["\u25ad", "\uf24d", "t", "\u{1f4d1}"],
  refresh: ["\u21bb", "\uf021", "r", "\u{1f504}"],
  trash: ["\u232b", "\uf1f8", "x", "\u{1f5d1}"],
  eye: ["\u25c9", "\uf06e", "o", "\u{1f441}"],
  bolt: ["\u21af", "\uf0e7", "!", "\u26a1"],
  box: ["\u25a2", "\uf1b2", "#", "\u{1f4e6}"],
  cloud: ["\u2601", "\uf0c2", "~", "\u2601"],
  database: ["\u2263", "\uf1c0", "d", "\u{1f5c4}"],
  chart: ["\u2197", "\uf201", "^", "\u{1f4c8}"],
  globe: ["\u25cd", "\uf0ac", "@", "\u{1f310}"],
  lock: ["\u25c8", "\uf023", "#", "\u{1f512}"],
  flask: ["\u2697", "\uf0c3", "t", "\u{1f9ea}"],
  book: ["\u00b6", "\uf02d", "b", "\u{1f4d6}"],
  document: ["\u2261", "\uf15b", "f", "\u{1f4c4}"],
  image: ["\u25e9", "\uf03e", "i", "\u{1f5bc}"],
  mic: ["\u266b", "\uf130", "m", "\u{1f3a4}"],
  undo: ["\u21b6", "\uf0e2", "<", "\u21a9"],
  redo: ["\u21b7", "\uf01e", ">", "\u21aa"],
  note: ["\u2712", "\uf249", "n", "\u{1f4dd}"],
  rocket: ["\u2708", "\uf135", "^", "\u{1f680}"],
  tag: ["\u2317", "\uf02b", "#", "\u{1f3f7}"],
  memory: ["\u2234", "\uf1c0", "m", "\u{1f9e0}"],
  quote: ["\u275d", "\uf10d", '"', "\u{1f4ac}"],
  chevronRight: ["\u203a", "\uf054", ">", "\u25b6"],
  chevronDown: ["\u2304", "\uf078", "v", "\u{1f53d}"],
  clock: ["\u25f4", "\uf017", "o", "\u23f3"],
  link: ["\u21c4", "\uf0c1", "~", "\u{1f517}"],
  markdown: ["\u24c2", "\ue73e", "M", "\u{1f4c4}"],
  open: ["\u2197", "\uf08e", ">", "\u{1f4c2}"],
  save: ["\u21e9", "\uf0c7", "s", "\u{1f4be}"],
  provider: ["\u25cf", "\uf0e8", "*", "\u{1f50c}"],
  providerAnthropic: ["\u2735", "\uf0eb", "A", "\u{1f9e1}"],
  providerOpenai: ["\u273a", "\uf0e7", "O", "\u{1f300}"],
  providerGoogle: ["\u2605", "\uf1a0", "G", "\u{1f50d}"],
  providerXai: ["\u2715", "\uf00d", "X", "\u274c"],
  providerMistral: ["\u2630", "\uf0c9", "M", "\u{1f32c}"],
  providerDeepseek: ["\u25c8", "\uf002", "D", "\u{1f433}"],
  providerOpenrouter: ["\u21c9", "\uf074", "R", "\u{1f500}"],
  providerLocal: ["\u2302", "\uf233", "L", "\u{1f3e0}"],
} as const;

export type CommandIconId = keyof typeof COMMAND_ICONS;

export const COMMAND_ICON_IDS = Object.keys(COMMAND_ICONS) as CommandIconId[];

const column = (index: 0 | 1 | 2 | 3): Record<CommandIconId, string> =>
  Object.fromEntries(COMMAND_ICON_IDS.map((id) => [id, COMMAND_ICONS[id][index]])) as Record<
    CommandIconId,
    string
  >;

export const UNICODE_COMMAND_ICONS = column(0);
export const NERD_COMMAND_ICONS = column(1);
export const ASCII_COMMAND_ICONS = column(2);
export const EMOJI_COMMAND_ICONS = column(3);

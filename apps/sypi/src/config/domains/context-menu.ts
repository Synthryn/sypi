import {
  boolSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
  type ReadSetting,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Context menu" } as const;

const enabled = boolSetting({
  id: "contextMenu.enabled",
  default: true,
  description:
    "Right-click (or the context menu key) on a message, tool card or file path opens a menu of actions. Off removes the menu and its key.",
  ui: { ...UI, label: "Context menus" },
});
const focusMessages = boolSetting({
  id: "contextMenu.focusMessages",
  default: false,
  description:
    "Let Tab stop on each message so the context menu key can open its menu without the pointer. Off keeps Tab for the composer and cards.",
  ui: { ...UI, label: "Messages take Tab focus" },
});
const rightClick = boolSetting({
  id: "contextMenu.rightClick",
  default: true,
  description:
    "Open the menu with the secondary mouse button. Off leaves only the key, for terminals where the secondary button is taken by the terminal itself.",
  ui: { ...UI, label: "Open on right-click" },
});
const hiddenItems = textSetting({
  id: "contextMenu.hiddenItems",
  default: "",
  empty: true,
  description:
    "Menu items to leave out, as a comma-separated list of item ids (message.copyText, message.copyMarkdown, message.quote, message.edit, message.fork, message.retry, message.pin, tool.copyInput, tool.copyOutput, tool.original, tool.rerun, code.copy, code.save, code.open, path.open, path.copy, path.attach, link.open, link.copy, composer.cut, composer.copy, composer.paste, composer.clear, composer.newline). Items added by plugins are listed by their own ids.",
  ui: { ...UI, label: "Hidden items" },
});
const width = intSetting({
  id: "contextMenu.width",
  default: 34,
  min: 16,
  max: 80,
  description: "Width of the menu in columns.",
  ui: { ...UI, label: "Menu width" },
});
const maxLinks = intSetting({
  id: "contextMenu.maxLinks",
  default: 4,
  min: 0,
  max: 20,
  description:
    "How many links found in a message get their own open and copy items. 0 leaves link items out.",
  ui: { ...UI, label: "Links per message" },
});
const maxPaths = intSetting({
  id: "contextMenu.maxPaths",
  default: 4,
  min: 0,
  max: 20,
  description:
    "How many file paths found in a message that exist in the workspace get their own open, copy and attach items. 0 leaves path items out.",
  ui: { ...UI, label: "Paths per message" },
});
const maxCodeBlocks = intSetting({
  id: "contextMenu.maxCodeBlocks",
  default: 6,
  min: 0,
  max: 30,
  description:
    "How many code blocks in a message get Copy, Save and Open in its right-click menu, counted from the top. 0 leaves them out.",
  ui: { ...UI, label: "Code blocks with Copy, Save and Open" },
});
const rerunKinds = textSetting({
  id: "contextMenu.rerunKinds",
  default: "read,search",
  empty: true,
  description:
    "Tool kinds that only look at things and may be run again from the menu (read, search, edit, write, bash, web, plugin, other). Empty offers no rerun.",
  ui: { ...UI, label: "Rerunnable tool kinds" },
});
const quotePrefix = textSetting({
  id: "contextMenu.quotePrefix",
  default: "> ",
  empty: true,
  description: "Put in front of each quoted line when a message is quoted in the composer.",
  ui: { ...UI, label: "Quote prefix" },
});
const pluginItems = boolSetting({
  id: "contextMenu.pluginItems",
  default: true,
  description:
    "Show the menu items that installed packages add (such as reviewing a file). Off leaves the menu to the built-in items.",
  ui: { ...UI, label: "Items from packages" },
});
const persistPins = boolSetting({
  id: "contextMenu.persistPins",
  default: true,
  description:
    "Keep pinned messages in a file in the SyPi home so /pins lists them after a restart. Off keeps pins only while the client runs and writes nothing.",
  ui: { ...UI, label: "Remember pins" },
});

const TEXT = textTable("contextMenu", UI, {
  ariaLabel: ["Actions", "Menu name", "Accessible name of the menu."],
  empty: ["Nothing to do here", "Empty menu", "Shown when no item applies to the target."],
  disabled: [
    "Context menus are turned off in the settings",
    "Disabled notice",
    "Why the menu key does nothing while context menus are off.",
  ],
  cutDraft: ["Cut draft", "Cut draft item", "Message box menu: copy the draft, then clear it."],
  copyDraft: ["Copy draft", "Copy draft item", "Message box menu: copy the whole draft."],
  cutSelection: [
    "Cut selection",
    "Cut selection item",
    "Message box menu: copy the selected text, then remove it.",
  ],
  copySelection: [
    "Copy selection",
    "Copy selection item",
    "Message box menu: copy the selected text.",
  ],
  pasteDraft: ["Paste", "Paste item", "Message box menu: add the clipboard's text to the draft."],
  selectAll: ["Select all", "Select all item", "Message box menu: select the whole draft."],
  clearDraft: ["Clear draft", "Clear draft item", "Message box menu: empty the draft."],
  newLine: ["New line", "New line item", "Message box menu: start a new line."],
  nothingHere: [
    "Point at a message or focus a card, then open the menu",
    "Nothing to open on",
    "Why the menu key does nothing when no message or card is hovered or focused.",
  ],
  messageCopyText: [
    "Copy text",
    "Copy text item",
    "Copies the message as plain text. Empty hides it.",
  ],
  messageCopyMarkdown: [
    "Copy as Markdown",
    "Copy Markdown item",
    "Copies the message source as written. Empty hides it.",
  ],
  messageQuote: [
    "Quote in composer",
    "Quote item",
    "Adds the message to the prompt as a quotation. Empty hides it.",
  ],
  messageEdit: [
    "Edit in composer",
    "Edit item",
    "Puts one of your messages back in the prompt to change and send again. Empty hides it.",
  ],
  messageFork: [
    "Fork from here",
    "Fork item",
    "Starts a new session that ends at this message. Empty hides it.",
  ],
  messageRetry: [
    "Retry from here",
    "Retry item",
    "Sends the request this message answers (or is) again. Empty hides it.",
  ],
  messagePin: ["Pin message", "Pin item", "Keeps the message in the pinned list. Empty hides it."],
  messageUnpin: ["Unpin message", "Unpin item", "Takes the message out of the pinned list."],
  toolCopyInput: ["Copy input", "Copy input item", "Copies what the tool was asked to do."],
  toolCopyOutput: ["Copy output", "Copy output item", "Copies what the tool returned."],
  toolOriginal: [
    "Open original output",
    "Original output item",
    "Opens the stored original of the output. Empty hides it.",
  ],
  toolRerun: [
    "Run again",
    "Rerun item",
    "Asks the assistant to run a read-only call again. Empty hides it.",
  ],
  codeCopy: [
    "Copy {language} block {n}",
    "Copy code item",
    "Copies one code block; {n} counts from 1 and {language} is the fence's language.",
  ],
  codeRun: [
    "Run {language} block {n}",
    "Run code item",
    "Runs a shell code block as your own shell command, or puts it in the prompt (copy.runMode). Only shell blocks have it. Empty hides it.",
  ],
  codeApply: [
    "Apply {language} block {n} to its file",
    "Apply code item",
    "Puts an instruction to apply the block to the file it names in the prompt. Only blocks that name a file have it. Empty hides it.",
  ],
  codeSave: [
    "Save {language} block {n} to file…",
    "Save code item",
    "Asks for a file name and saves the code block there.",
  ],
  codeOpen: [
    "Open {language} block {n} in editor",
    "Open code item",
    "Opens the code block in the editor pane.",
  ],
  pathOpen: [
    "Open {path}",
    "Open path item",
    "Opens a file path in the editor pane; {path} is the path.",
  ],
  noEditor: [
    "There is no editor to open it in; turn on the panes package.",
    "No editor notice",
    "Said when an Open in editor item or a package's request finds no editor pane because the panes package is off.",
  ],
  pathCopy: ["Copy path {path}", "Copy path item", "Copies a file path; {path} is the path."],
  pathAttach: [
    "Attach {path}",
    "Attach item",
    "Adds the file to the next prompt as a mention; {path} is the path.",
  ],
  linkOpen: [
    "Open {link}",
    "Open link item",
    "Opens a link in the system browser; {link} is the address.",
  ],
  linkCopy: ["Copy link {link}", "Copy link item", "Copies a link; {link} is the address."],
  rerunPrompt: [
    "Run this {tool} call again and show me the new result: {input}",
    "Rerun request",
    "What is sent when a call is run again; {tool} is the tool and {input} what it was given.",
  ],
  failed: [
    "{item}: {reason}",
    "Failure notice",
    "Notice in the transcript when a menu item could not do its work; {item} is the item and {reason} the cause.",
  ],
  pinnedNotice: ["Pinned. /pins lists pinned messages.", "Pinned notice", "Shown after pinning."],
  pinsTitle: ["Pinned messages", "Pinned list title", "Heading of the pinned messages list."],
  pinsPlaceholder: [
    "Search pinned messages",
    "Pinned list placeholder",
    "Placeholder of the pinned messages list.",
  ],
  pinsEmpty: [
    "No messages are pinned in this session",
    "Pinned list empty",
    "Shown when the session has no pinned messages.",
  ],
  pinsUnpinTitle: [
    "Unpin",
    "Unpin group title",
    "Heading above the pinned messages that choosing removes from the pins.",
  ],
  pinsUnpinLabel: [
    "Unpin: {text}",
    "Unpin item",
    "Item that removes a pin; {text} is the start of the message.",
  ],
  prefillBusy: [
    "Clear the message first",
    "Message in the way text",
    "Shown when a package's menu item wants to start a slash command but your message already has text.",
  ],
  pluginHeading: [
    "{plugin}",
    "Package heading",
    "Caption above the items a package adds to the menu; {plugin} is the package's name. Empty draws no caption.",
  ],
  saveTitle: ["Save code block", "Save sheet title", "Heading of the save-to-file sheet."],
  savePlaceholder: [
    "File name, relative to the workspace",
    "Save sheet placeholder",
    "Placeholder of the file name field.",
  ],
  saveConfirm: [
    "Save",
    "Save button",
    "Button that writes the file; the sheet never writes before it is pressed.",
  ],
  saveCancel: ["Cancel", "Save cancel button", "Button that closes the sheet without writing."],
  saveOverwrite: [
    "{path} exists. Overwrite",
    "Overwrite button",
    "Button that replaces an existing file; {path} is the file.",
  ],
  saveOutside: [
    "Files can only be saved inside the workspace",
    "Outside note",
    "Shown when the chosen file is outside the workspace.",
  ],
  saved: ["Saved {path}", "Saved notice", "Notice after saving; {path} is the file."],
});

export const keyContextMenu = textSetting({
  id: "keys.contextMenu",
  default: "shift+f10",
  description: "Open the context menu of the focused or hovered message, card or path.",
  ui: { tab: "Keys", group: "Global", label: "Context menu" },
  hot: false,
  chord: true,
});
export const keyContextMenuAlt = textSetting({
  id: "keys.contextMenuAlt",
  default: "menu",
  description: "A second key for the context menu (the menu key of full keyboards).",
  ui: { tab: "Keys", group: "Global", label: "Context menu (second key)" },
  hot: false,
  chord: true,
});

export const CONTEXT_MENU_SETTINGS: readonly SettingDefinition[] = [
  enabled,
  focusMessages,
  rightClick,
  hiddenItems,
  width,
  maxLinks,
  maxPaths,
  maxCodeBlocks,
  rerunKinds,
  pluginItems,
  persistPins,
  quotePrefix,
  keyContextMenu,
  keyContextMenuAlt,
  ...Object.values(TEXT),
];

export interface ContextMenuConfig extends TextValues<typeof TEXT> {
  readonly enabled: boolean;
  readonly focusMessages: boolean;
  readonly rightClick: boolean;
  readonly hiddenItems: string;
  readonly width: number;
  readonly maxLinks: number;
  readonly maxPaths: number;
  readonly maxCodeBlocks: number;
  readonly rerunKinds: string;
  readonly pluginItems: boolean;
  readonly persistPins: boolean;
  readonly quotePrefix: string;
}

export function contextMenuConfig(get: ReadSetting): ContextMenuConfig {
  return {
    ...textValues(TEXT, get),
    enabled: get(enabled),
    focusMessages: get(focusMessages),
    rightClick: get(rightClick),
    hiddenItems: get(hiddenItems),
    width: get(width),
    maxLinks: get(maxLinks),
    maxPaths: get(maxPaths),
    maxCodeBlocks: get(maxCodeBlocks),
    rerunKinds: get(rerunKinds),
    pluginItems: get(pluginItems),
    persistPins: get(persistPins),
    quotePrefix: get(quotePrefix),
  };
}

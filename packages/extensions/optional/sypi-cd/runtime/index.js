import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  ActionBar,
  BoardShell,
  legendLine,
  ListDetail,
  mountBoard,
} from "@synthryn/sypi-coding-agent/extension-api";
import { getKeybindings, truncateToWidth } from "@synthryn/sypi-tui";
const DIRECTORY_LIST_MAX_VISIBLE = 8;
const DIRECTORY_PREVIEW_MAX_VISIBLE = 6;
const DIRECTORY_SPLIT_MIN_WIDTH = 72;
const DIRECTORY_ACTION_KEYS = new Set(["c", "h", "l", "r"]);
const CD_BOARD_BINDINGS = [
  {
    kind: "move",
    capability: "cursor",
    keys: [
      ["\x1b[A", -1],
      ["\x1b[B", 1],
      ["k", -1],
      ["j", 1],
    ],
    keyHint: "↑↓/jk",
    pointers: ["wheel", "hover"],
    pointerHint: "wheel",
    action: "move",
  },
  {
    kind: "activate",
    capability: "commit",
    keys: [["\r", 0]],
    keyHint: "enter",
    pointers: ["click"],
    pointerHint: "click",
    action: "choose",
  },
  {
    kind: "activate",
    capability: "commit",
    keys: [
      ["\x1b[D", 0],
      ["h", 0],
    ],
    keyHint: "←/h",
    pointers: [],
    pointerHint: "",
    action: "parent",
  },
  {
    kind: "activate",
    capability: "commit",
    keys: [
      ["\x1b[C", 0],
      ["l", 0],
    ],
    keyHint: "→/l",
    pointers: [],
    pointerHint: "",
    action: "open",
  },
  {
    kind: "activate",
    capability: "commit",
    keys: [["c", 0]],
    keyHint: "c",
    pointers: [],
    pointerHint: "",
    action: "current",
  },
  {
    kind: "activate",
    capability: "commit",
    keys: [["r", 0]],
    keyHint: "r",
    pointers: ["click"],
    pointerHint: "click",
    action: "refresh",
  },
  {
    kind: "cancel",
    capability: "dismiss",
    keys: [
      ["q", 0],
      ["\x1b", 0],
    ],
    keyHint: "q/esc",
    pointers: ["outside"],
    pointerHint: "click outside",
    action: "close",
  },
];
export function cdBoardLegend(width) {
  return legendLine(CD_BOARD_BINDINGS, width);
}
export const CD_BOARD_HINT = cdBoardLegend(Number.MAX_SAFE_INTEGER);
function compareEntryNames(left, right) {
  if (left.kind !== right.kind) return left.kind === "directory" ? -1 : 1;
  const leftLower = left.name.toLowerCase();
  const rightLower = right.name.toLowerCase();
  if (leftLower !== rightLower) return leftLower < rightLower ? -1 : 1;
  if (left.name === right.name) return 0;
  return left.name < right.name ? -1 : 1;
}
function displayEntryName(name) {
  return name.replace(/[\r\n\t]/gu, " ");
}
export async function readDirectory(directory) {
  const resolvedDirectory = resolve(directory);
  const entries = await readdir(resolvedDirectory, { withFileTypes: true });
  return entries
    .map((entry) => ({
      name: displayEntryName(entry.name),
      path: join(resolvedDirectory, entry.name),
      kind: entry.isDirectory() ? "directory" : "file",
    }))
    .toSorted(compareEntryNames);
}
export function formatDirectoryPath(directory, home = homedir()) {
  const resolvedDirectory = resolve(directory);
  const resolvedHome = resolve(home);
  const homeRelative = relative(resolvedHome, resolvedDirectory);
  if (homeRelative === "") return "~";
  if (homeRelative === ".." || homeRelative.startsWith(`..${sep}`)) return resolvedDirectory;
  return `~${sep}${homeRelative}`;
}
function pickerItems(directory, entries) {
  const parent = dirname(directory);
  const items = [];
  if (parent !== directory) {
    items.push({ name: "..", path: parent, kind: "directory", parent: true });
  }
  return items.concat(entries.map((entry) => ({ ...entry, parent: false })));
}
function treeLabel(item, index, count) {
  const branch = index === count - 1 ? "└── " : "├── ";
  const name = item.parent ? "../" : item.kind === "directory" ? `${item.name}/` : item.name;
  return `${branch}${name}`;
}
function previewLabel(entry, index, count) {
  const branch = index === count - 1 ? "└── " : "├── ";
  return `${branch}${entry.kind === "directory" ? `${entry.name}/` : entry.name}`;
}
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
function previewError(error) {
  return errorMessage(error).replace(/[\r\n]+/gu, " ");
}
function compactActionLabel(text) {
  return text.replace(/^(?:> | {2})\[([^\]]+)\]\s+/u, "$1 ");
}
export function createDirectoryPicker(options) {
  const listDirectory = options.listDirectory ?? readDirectory;
  const keybindings = getKeybindings();
  let currentPath = resolve(options.initialDirectory);
  let items = [];
  let list;
  let loading = true;
  let error;
  let status;
  let preview;
  let loadSequence = 0;
  let previewSequence = 0;
  let settled = false;
  let disposed = false;
  const finish = (directory) => {
    if (settled || disposed) return;
    settled = true;
    options.done(directory);
  };
  const selectedItem = () => {
    return list?.getSelection()?.value;
  };
  const loadPreview = () => {
    const selected = selectedItem();
    const sequence = ++previewSequence;
    if (selected === undefined || selected.kind !== "directory") {
      preview = undefined;
      options.host.requestRender();
      return;
    }
    preview = { path: selected.path, loading: true };
    options.host.requestRender();
    void listDirectory(selected.path)
      .then((next) => {
        if (disposed || sequence !== previewSequence) return undefined;
        preview = { path: selected.path, entries: next };
        options.host.requestRender();
        return undefined;
      })
      .catch((reason) => {
        if (disposed || sequence !== previewSequence) return;
        preview = { path: selected.path, error: previewError(reason) };
        options.host.requestRender();
      });
  };
  const buildList = (nextEntries) => {
    items = pickerItems(currentPath, nextEntries);
    const firstDirectory = items.findIndex((item) => item.kind === "directory" && !item.parent);
    const fallbackDirectory = items.findIndex((item) => item.kind === "directory");
    return new ListDetail({
      items: items.map((item, index) => ({
        value: item,
        label: treeLabel(item, index, items.length),
        description: item.parent ? "parent directory" : item.kind,
        ...(item.kind === "file" ? { disabled: true } : {}),
      })),
      maxVisibleRows: DIRECTORY_LIST_MAX_VISIBLE,
      ...(options.listTheme === undefined ? {} : { listTheme: options.listTheme }),
      listLayout: {
        minPrimaryColumnWidth: 24,
        maxPrimaryColumnWidth: 44,
        regionIdPrefix: "select-item",
      },
      listLegend: false,
      listEmptyState: "(empty directory)",
      selectedIndex: firstDirectory >= 0 ? firstDirectory : fallbackDirectory,
      breakpoint: DIRECTORY_SPLIT_MIN_WIDTH,
      gap: 3,
      narrowMode: "active",
      listSize: { kind: "fraction", fraction: 56, minimum: 24 },
      detailSize: { kind: "fraction", fraction: 44, minimum: 1 },
      detailEmptyState: "select a directory to preview",
      renderDetail: (selection, context) => renderPreview(selection.value, context.columns),
      onSelect: (selection) => finish(selection.value.path),
      onCancel: () => finish(undefined),
      onSelectionChange: () => {
        status = undefined;
        loadPreview();
      },
    });
  };
  const loadDirectory = (directory) => {
    const sequence = ++loadSequence;
    currentPath = resolve(directory);
    items = [];
    loading = true;
    error = undefined;
    status = undefined;
    preview = undefined;
    previewSequence += 1;
    list?.dispose();
    list = undefined;
    options.host.requestRender();
    void listDirectory(currentPath)
      .then((nextEntries) => {
        if (disposed || sequence !== loadSequence) return undefined;
        list = buildList(nextEntries);
        loading = false;
        loadPreview();
        options.host.requestRender();
        return undefined;
      })
      .catch((reason) => {
        if (disposed || sequence !== loadSequence) return;
        loading = false;
        error = previewError(reason);
        options.host.requestRender();
      });
  };
  const openSelected = () => {
    const selected = selectedItem();
    if (selected === undefined) return;
    if (selected.kind !== "directory") {
      status = "cd: select a directory";
      options.host.requestRender();
      return;
    }
    loadDirectory(selected.path);
  };
  const goParent = () => {
    const parent = dirname(currentPath);
    if (parent === currentPath) {
      status = "cd: already at filesystem root";
      options.host.requestRender();
      return;
    }
    loadDirectory(parent);
  };
  function renderPreview(selected, width) {
    if (selected.kind !== "directory") return [options.host.fg("dim", "files cannot be opened")];
    if (preview === undefined || preview.path !== selected.path || preview.loading === true) {
      return [options.host.fg("dim", "loading preview …")];
    }
    if (preview.error !== undefined) return [options.host.fg("warning", `cd: ${preview.error}`)];
    const children = preview.entries ?? [];
    const shown = children.slice(0, DIRECTORY_PREVIEW_MAX_VISIBLE);
    const lines = [
      `${options.host.fg("accent", "preview")} ${options.host.fg("muted", formatDirectoryPath(selected.path))}`,
    ];
    if (shown.length === 0) {
      lines.push(options.host.fg("dim", "(empty directory)"));
    } else {
      lines.push(...shown.map((entry, index) => previewLabel(entry, index, shown.length)));
      if (children.length > shown.length) {
        lines.push(options.host.fg("dim", `… ${children.length - shown.length} more`));
      }
    }
    return lines.map((line) => truncateToWidth(line, width, "…"));
  }
  const listSurface = {
    pointerPolicy: "full",
    render(width, context) {
      return list?.render(width, context) ?? [];
    },
    renderViewport(width, rows, context) {
      return list?.renderViewport(width, rows, context) ?? [];
    },
    handleInput(data) {
      list?.handleInput(data);
    },
    invalidate() {
      list?.invalidate();
    },
  };
  const actions = new ActionBar({
    actions: [
      { id: "parent", value: "parent", keys: ["h"], label: "parent" },
      {
        id: "open",
        value: "open",
        keys: ["l"],
        label: "open",
        enabled: (selected) => selected !== undefined,
      },
      { id: "current", value: "current", keys: ["c"], label: "current" },
      { id: "refresh", value: "refresh", keys: ["r"], label: "refresh" },
    ],
    getState: selectedItem,
    onAction: ({ value }) => {
      if (value === "parent") goParent();
      else if (value === "open") openSelected();
      else if (value === "current") finish(currentPath);
      else loadDirectory(currentPath);
    },
    onCancel: () => finish(undefined),
    onFocusChange: () => options.host.requestRender(),
    regionIdPrefix: "cd-action",
    legend: false,
    theme: {
      action: (text) => options.host.fg("dim", compactActionLabel(text)),
      focused: (text) => options.host.fg("accent", text),
      disabled: (text) => options.host.fg("dim", text),
    },
  });
  const shell = new BoardShell({
    childOwnership: "borrowed",
    header: () => [
      `${options.host.fg("accent", "current")} ${options.host.fg("muted", formatDirectoryPath(currentPath))}`,
      ...(status === undefined ? [] : [options.host.fg("warning", status)]),
      "",
    ],
    body: listSurface,
    footer: (width, context) => actions.render(width, context),
    state: () => {
      if (loading) return { kind: "loading", message: "loading directory …" };
      if (error !== undefined) return { kind: "error", message: `cd: ${error}` };
      return items.length === 0
        ? { kind: "empty", message: "(empty directory)" }
        : { kind: "ready" };
    },
    loading: () => [options.host.fg("dim", "loading directory …")],
    error: () => [options.host.fg("warning", `cd: ${error ?? "directory unavailable"}`)],
    empty: () => [options.host.fg("dim", "(empty directory)")],
    minimumBodyRows: 1,
  });
  loadDirectory(currentPath);
  return {
    pointerPolicy: "full",
    render(width, context) {
      return shell.render(width, context);
    },
    renderViewport(width, rows, context) {
      return shell.renderViewport(width, rows, context);
    },
    handleInput(data) {
      if (settled || disposed) return;
      if (data === "q" || keybindings.matches(data, "tui.select.cancel")) {
        actions.handleInput(data);
        return;
      }
      if (
        data === "h" ||
        keybindings.matches(data, "tui.editor.cursorLeft") ||
        keybindings.matches(data, "tui.editor.deleteCharBackward")
      ) {
        goParent();
        return;
      }
      if (data === "l" || keybindings.matches(data, "tui.editor.cursorRight")) {
        openSelected();
        return;
      }
      if (DIRECTORY_ACTION_KEYS.has(data)) {
        actions.handleInput(data);
        return;
      }
      if (list === undefined) return;
      if (data === "j") {
        list.handleInput("down");
        return;
      }
      if (data === "k") {
        list.handleInput("up");
        return;
      }
      list.handleInput(data);
    },
    invalidate() {
      shell.invalidate();
      actions.invalidate();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      loadSequence += 1;
      previewSequence += 1;
      shell.dispose();
      list?.dispose();
      actions.dispose();
    },
  };
}
function stripOuterQuotes(value) {
  const first = value[0];
  return value.length >= 2 && (first === '"' || first === "'") && value.at(-1) === first
    ? value.slice(1, -1)
    : value;
}
export function resolveDirectory(input, cwd, home = homedir()) {
  const value = stripOuterQuotes(input.trim());
  if (value === "~") return resolve(home);
  if (value.startsWith(`~${sep}`) || value.startsWith("~/") || value.startsWith("~\\")) {
    return resolve(home, value.slice(2));
  }
  return resolve(cwd, value);
}
async function requestedDirectory(args, ctx) {
  if (args.trim() !== "") return args;
  if (!ctx.hasUI) {
    ctx.ui.notify("cd: usage /cd <directory>", "warning");
    return undefined;
  }
  if (ctx.mode === "tui") {
    return mountBoard(
      ctx,
      (done, host) =>
        createDirectoryPicker({
          initialDirectory: ctx.cwd,
          done,
          host,
        }),
      {
        height: "centered",
        title: "cd",
        legend: (width) => [cdBoardLegend(width)],
        cancelValue: () => undefined,
        dialog: () => ctx.ui.input("cd: change directory", ctx.cwd),
        headless: () => undefined,
      },
    );
  }
  const selected = await ctx.ui.input("cd: change directory", ctx.cwd);
  if (selected === undefined) return undefined;
  if (selected.trim() === "") {
    ctx.ui.notify("cd: enter a directory", "warning");
    return undefined;
  }
  return selected;
}
export async function changeDirectory(args, ctx) {
  const requested = await requestedDirectory(args, ctx);
  if (requested === undefined) return;
  const target = resolveDirectory(requested, ctx.cwd);
  let directory;
  try {
    directory = (await stat(target)).isDirectory();
  } catch (error) {
    ctx.ui.notify(`cd: ${errorMessage(error)}`, "warning");
    return;
  }
  if (!directory) {
    ctx.ui.notify(`cd: not a directory: ${target}`, "warning");
    return;
  }
  if (target === resolve(ctx.cwd)) {
    ctx.ui.notify(`cd: already in ${target}`, "info");
    return;
  }
  await ctx.changeDirectory(target, {
    withSession: async (next) => {
      next.ui.notify(`cd: changed to ${next.cwd}`, "info");
    },
  });
}
export function registerCd(api) {
  api.registerCommand("cd", {
    description: "Change the active working directory",
    handler: changeDirectory,
  });
}
export default function extension(api) {
  registerCd(api);
}

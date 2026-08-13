import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  clampLines,
  getSelectListTheme,
  mountBoard,
  padTo,
} from "@synthryn/sypi-coding-agent/extension-api";
import { getKeybindings, SelectList, truncateToWidth } from "@synthryn/sypi-tui";
const DIRECTORY_LIST_MAX_VISIBLE = 8;
const DIRECTORY_PREVIEW_MAX_VISIBLE = 6;
const DIRECTORY_SPLIT_MIN_WIDTH = 72;
export const CD_BOARD_HINT =
  "↑↓/jk move · enter choose · ←/h parent · →/l open · c current · esc close";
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
export function createDirectoryPicker(options) {
  const listDirectory = options.listDirectory ?? readDirectory;
  const listTheme = options.listTheme ?? getSelectListTheme();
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
    const value = list?.getSelectedItem()?.value;
    return value === undefined ? undefined : items.find((item) => item.path === value);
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
    const choices = items.map((item, index) => ({
      value: item.path,
      label: treeLabel(item, index, items.length),
      description: item.parent ? "parent directory" : item.kind,
      ...(item.kind === "file" ? { disabled: true } : {}),
    }));
    const nextList = new SelectList(choices, DIRECTORY_LIST_MAX_VISIBLE, listTheme, {
      minPrimaryColumnWidth: 24,
      maxPrimaryColumnWidth: 44,
    });
    nextList.onSelect = (item) => finish(item.value);
    nextList.onCancel = () => finish(undefined);
    nextList.onSelectionChange = () => {
      status = undefined;
      loadPreview();
    };
    const firstDirectory = items.findIndex((item) => item.kind === "directory" && !item.parent);
    const fallbackDirectory = items.findIndex((item) => item.kind === "directory");
    nextList.setSelectedIndex(firstDirectory >= 0 ? firstDirectory : fallbackDirectory);
    return nextList;
  };
  const loadDirectory = (directory) => {
    const sequence = ++loadSequence;
    currentPath = resolve(directory);
    items = [];
    list = undefined;
    loading = true;
    error = undefined;
    status = undefined;
    preview = undefined;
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
  const renderPreview = (width) => {
    const selected = selectedItem();
    if (selected === undefined) return [options.host.fg("dim", "select a directory to preview")];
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
  };
  const renderBody = (width, context) => {
    const pathLine = `${options.host.fg("accent", "current")} ${options.host.fg("muted", formatDirectoryPath(currentPath))}`;
    const lines = [pathLine];
    if (status !== undefined) lines.push(options.host.fg("warning", status));
    if (loading) {
      lines.push("", options.host.fg("dim", "loading directory …"));
      return lines;
    }
    if (error !== undefined) {
      lines.push("", options.host.fg("warning", `cd: ${error}`));
      return lines;
    }
    lines.push("");
    if (list === undefined || items.length === 0) {
      lines.push(options.host.fg("dim", "(empty directory)"));
      return lines;
    }
    const listContext = context?.offset(2 + (status === undefined ? 0 : 1));
    if (width < DIRECTORY_SPLIT_MIN_WIDTH) {
      lines.push(...list.render(width, listContext));
      return lines;
    }
    const gap = 3;
    const listWidth = Math.max(24, Math.floor((width - gap) * 0.56));
    const previewWidth = Math.max(1, width - gap - listWidth);
    const left = list.render(listWidth, listContext);
    const right = renderPreview(previewWidth);
    const rowCount = Math.max(left.length, right.length);
    for (let row = 0; row < rowCount; row += 1) {
      const leftLine = padTo(left[row] ?? "", listWidth);
      const rightLine = right[row] ?? "";
      lines.push(`${leftLine}  ${options.host.fg("dim", "│")} ${rightLine}`);
    }
    return lines;
  };
  loadDirectory(currentPath);
  return {
    pointerPolicy: "full",
    render(width, context) {
      const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
      return clampLines(renderBody(columns, context), columns);
    },
    handleInput(data) {
      if (settled || disposed) return;
      if (data === "q" || keybindings.matches(data, "tui.select.cancel")) {
        finish(undefined);
        return;
      }
      if (data === "c") {
        finish(currentPath);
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
      list?.invalidate();
    },
    dispose() {
      disposed = true;
      loadSequence += 1;
      previewSequence += 1;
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
        legend: () => [CD_BOARD_HINT],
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

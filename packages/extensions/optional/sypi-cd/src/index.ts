import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  clampLines,
  legendLine,
  mountBoard,
  padTo,
  Picker,
  type BoardHost,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type PickerTheme,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  getKeybindings,
  truncateToWidth,
  type Component,
  type RenderContext,
} from "@synthryn/sypi-tui";

const DIRECTORY_LIST_MAX_VISIBLE = 8;
const DIRECTORY_PREVIEW_MAX_VISIBLE = 6;
const DIRECTORY_SPLIT_MIN_WIDTH = 72;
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
] as const satisfies Parameters<typeof legendLine>[0];

export function cdBoardLegend(width: number): string {
  return legendLine(CD_BOARD_BINDINGS, width);
}

export const CD_BOARD_HINT = cdBoardLegend(Number.MAX_SAFE_INTEGER);

export interface DirectoryEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: "directory" | "file";
}

export type DirectoryReader = (directory: string) => Promise<readonly DirectoryEntry[]>;

interface DirectoryPickerItem extends DirectoryEntry {
  readonly parent: boolean;
}

interface DirectoryPreview {
  readonly path: string;
  readonly entries?: readonly DirectoryEntry[];
  readonly error?: string;
  readonly loading?: boolean;
}

export interface DirectoryPickerOptions {
  readonly initialDirectory: string;
  readonly done: (directory: string | undefined) => void;
  readonly host: Pick<BoardHost, "fg" | "requestRender">;
  readonly listDirectory?: DirectoryReader;
  readonly listTheme?: PickerTheme;
}

function compareEntryNames(left: DirectoryEntry, right: DirectoryEntry): number {
  if (left.kind !== right.kind) return left.kind === "directory" ? -1 : 1;
  const leftLower = left.name.toLowerCase();
  const rightLower = right.name.toLowerCase();
  if (leftLower !== rightLower) return leftLower < rightLower ? -1 : 1;
  if (left.name === right.name) return 0;
  return left.name < right.name ? -1 : 1;
}

function displayEntryName(name: string): string {
  return name.replace(/[\r\n\t]/gu, " ");
}

export async function readDirectory(directory: string): Promise<DirectoryEntry[]> {
  const resolvedDirectory = resolve(directory);
  const entries = await readdir(resolvedDirectory, { withFileTypes: true });
  return entries
    .map((entry) => ({
      name: displayEntryName(entry.name),
      path: join(resolvedDirectory, entry.name),
      kind: entry.isDirectory() ? ("directory" as const) : ("file" as const),
    }))
    .toSorted(compareEntryNames);
}

export function formatDirectoryPath(directory: string, home = homedir()): string {
  const resolvedDirectory = resolve(directory);
  const resolvedHome = resolve(home);
  const homeRelative = relative(resolvedHome, resolvedDirectory);
  if (homeRelative === "") return "~";
  if (homeRelative === ".." || homeRelative.startsWith(`..${sep}`)) return resolvedDirectory;
  return `~${sep}${homeRelative}`;
}

function pickerItems(directory: string, entries: readonly DirectoryEntry[]): DirectoryPickerItem[] {
  const parent = dirname(directory);
  const items: DirectoryPickerItem[] = [];
  if (parent !== directory) {
    items.push({ name: "..", path: parent, kind: "directory", parent: true });
  }
  return items.concat(entries.map((entry) => ({ ...entry, parent: false })));
}

function treeLabel(item: DirectoryPickerItem, index: number, count: number): string {
  const branch = index === count - 1 ? "└── " : "├── ";
  const name = item.parent ? "../" : item.kind === "directory" ? `${item.name}/` : item.name;
  return `${branch}${name}`;
}

function previewLabel(entry: DirectoryEntry, index: number, count: number): string {
  const branch = index === count - 1 ? "└── " : "├── ";
  return `${branch}${entry.kind === "directory" ? `${entry.name}/` : entry.name}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function previewError(error: unknown): string {
  return errorMessage(error).replace(/[\r\n]+/gu, " ");
}

export function createDirectoryPicker(options: DirectoryPickerOptions): Component {
  const listDirectory = options.listDirectory ?? readDirectory;
  const keybindings = getKeybindings();
  let currentPath = resolve(options.initialDirectory);
  let items: readonly DirectoryPickerItem[] = [];
  let list: Picker<DirectoryPickerItem> | undefined;
  let loading = true;
  let error: string | undefined;
  let status: string | undefined;
  let preview: DirectoryPreview | undefined;
  let loadSequence = 0;
  let previewSequence = 0;
  let settled = false;
  let disposed = false;

  const finish = (directory: string | undefined): void => {
    if (settled || disposed) return;
    settled = true;
    options.done(directory);
  };

  const selectedItem = (): DirectoryPickerItem | undefined => {
    return list?.getSelection()?.value;
  };

  const loadPreview = (): void => {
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
      .catch((reason: unknown) => {
        if (disposed || sequence !== previewSequence) return;
        preview = { path: selected.path, error: previewError(reason) };
        options.host.requestRender();
      });
  };

  const buildList = (nextEntries: readonly DirectoryEntry[]): Picker<DirectoryPickerItem> => {
    items = pickerItems(currentPath, nextEntries);
    const firstDirectory = items.findIndex((item) => item.kind === "directory" && !item.parent);
    const fallbackDirectory = items.findIndex((item) => item.kind === "directory");
    return new Picker<DirectoryPickerItem>({
      items: items.map((item, index) => ({
        value: item,
        label: treeLabel(item, index, items.length),
        description: item.parent ? "parent directory" : item.kind,
        ...(item.kind === "file" ? { disabled: true } : {}),
      })),
      maxVisibleRows: DIRECTORY_LIST_MAX_VISIBLE,
      ...(options.listTheme === undefined ? {} : { theme: options.listTheme }),
      layout: {
        minPrimaryColumnWidth: 24,
        maxPrimaryColumnWidth: 44,
        regionIdPrefix: "select-item",
      },
      legend: false,
      selectedIndex: firstDirectory >= 0 ? firstDirectory : fallbackDirectory,
      onSelect: (selection): void => finish(selection.value.path),
      onCancel: (): void => finish(undefined),
      onSelectionChange: (): void => {
        status = undefined;
        loadPreview();
      },
    });
  };

  const loadDirectory = (directory: string): void => {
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
      .catch((reason: unknown) => {
        if (disposed || sequence !== loadSequence) return;
        loading = false;
        error = previewError(reason);
        options.host.requestRender();
      });
  };

  const openSelected = (): void => {
    const selected = selectedItem();
    if (selected === undefined) return;
    if (selected.kind !== "directory") {
      status = "cd: select a directory";
      options.host.requestRender();
      return;
    }
    loadDirectory(selected.path);
  };

  const goParent = (): void => {
    const parent = dirname(currentPath);
    if (parent === currentPath) {
      status = "cd: already at filesystem root";
      options.host.requestRender();
      return;
    }
    loadDirectory(parent);
  };

  const renderPreview = (width: number): string[] => {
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

  const renderBody = (width: number, context?: RenderContext): string[] => {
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
    render(width: number, context?: RenderContext): string[] {
      const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
      return clampLines(renderBody(columns, context), columns);
    },
    handleInput(data: string): void {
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
    invalidate(): void {
      list?.invalidate();
    },
    dispose(): void {
      disposed = true;
      loadSequence += 1;
      previewSequence += 1;
    },
  };
}

function stripOuterQuotes(value: string): string {
  const first = value[0];
  return value.length >= 2 && (first === '"' || first === "'") && value.at(-1) === first
    ? value.slice(1, -1)
    : value;
}

export function resolveDirectory(input: string, cwd: string, home = homedir()): string {
  const value = stripOuterQuotes(input.trim());
  if (value === "~") return resolve(home);
  if (value.startsWith(`~${sep}`) || value.startsWith("~/") || value.startsWith("~\\")) {
    return resolve(home, value.slice(2));
  }
  return resolve(cwd, value);
}

async function requestedDirectory(
  args: string,
  ctx: ExtensionCommandContext,
): Promise<string | undefined> {
  if (args.trim() !== "") return args;
  if (!ctx.hasUI) {
    ctx.ui.notify("cd: usage /cd <directory>", "warning");
    return undefined;
  }
  if (ctx.mode === "tui") {
    return mountBoard<string | undefined>(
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
        cancelValue: (): undefined => undefined,
        dialog: (): Promise<string | undefined> => ctx.ui.input("cd: change directory", ctx.cwd),
        headless: (): undefined => undefined,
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

export async function changeDirectory(args: string, ctx: ExtensionCommandContext): Promise<void> {
  const requested = await requestedDirectory(args, ctx);
  if (requested === undefined) return;
  const target = resolveDirectory(requested, ctx.cwd);

  let directory: boolean;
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

export function registerCd(api: ExtensionAPI): void {
  api.registerCommand("cd", {
    description: "Change the active working directory",
    handler: changeDirectory,
  });
}

export default function extension(api: ExtensionAPI): void {
  registerCd(api);
}

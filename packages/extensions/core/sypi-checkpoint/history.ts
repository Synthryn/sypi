import { visibleWidth, type Component, type TuiInputLayer } from "@synthryn/sypi-tui";
import {
  ActionBar,
  BoardShell,
  legend,
  mountBoard,
  SearchablePicker,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  type PickerItem,
} from "@synthryn/sypi-coding-agent/extension-api";

interface HistoryCheckpointRow {
  readonly shortid: string;
  readonly subject: string;
  readonly labels: readonly string[];
}

interface HistoryStore {
  list(): Promise<HistoryCheckpointRow[]>;
  resolveRef(ref: string): Promise<string | undefined>;
  restoreFiles(commit: string): Promise<number>;
}

type HistoryStoreFor = (ctx: ExtensionContext) => HistoryStore;
type HistoryDirection = "older" | "newer";
type HistoryAction = "files" | "tree" | "fork";
type SessionHistoryAction = Exclude<HistoryAction, "files">;
type SessionTreeNode = ReturnType<ExtensionContext["sessionManager"]["getTree"]>[number];
type SessionEntry = SessionTreeNode["entry"];

type SessionHistorySelection =
  | { readonly action: SessionHistoryAction; readonly entryId: string }
  | { readonly action: "files" };

interface SessionPoint {
  readonly entryId: string;
  readonly prompt: string;
  readonly timestamp: string;
  readonly active: boolean;
  readonly savedLabel: string | undefined;
}

const HISTORY_LEGEND = legend({
  bindings: [
    {
      kind: "move",
      capability: "cursor",
      keys: [
        ["\u001b[A", -1],
        ["\u001b[B", 1],
      ],
      keyHint: "↑↓",
      pointers: ["wheel"],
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
      action: "restore",
    },
    {
      kind: "cancel",
      capability: "dismiss",
      keys: [
        ["q", 0],
        ["\u001b", 0],
      ],
      keyHint: "q/esc",
      pointers: ["outside"],
      pointerHint: "click outside",
      action: "close",
    },
  ],
});

function isHistoryDirection(value: string): value is HistoryDirection {
  return (
    value === "older" ||
    value === "back" ||
    value === "undo" ||
    value === "newer" ||
    value === "forward" ||
    value === "redo"
  );
}

function normalizeHistoryDirection(value: string): HistoryDirection {
  return value === "newer" || value === "forward" || value === "redo" ? "newer" : "older";
}

function moveHistoryIndex(current: number, direction: HistoryDirection, length: number): number {
  const delta = direction === "older" ? 1 : -1;
  return Math.min(Math.max(current + delta, 0), length - 1);
}

function isHistoryAction(value: string): value is HistoryAction {
  return value === "files" || value === "tree" || value === "fork";
}

function compactText(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function userMessageText(entry: SessionEntry): string | undefined {
  if (entry.type !== "message" || entry.message.role !== "user") return undefined;
  const content = entry.message.content;
  if (typeof content === "string") return compactText(content);
  return compactText(
    content
      .filter((part) => part.type === "text")
      .map((part) => (part.type === "text" ? part.text : ""))
      .join(""),
  );
}

function newestSessionPointFirst(left: SessionPoint, right: SessionPoint): number {
  if (left.timestamp !== right.timestamp) return left.timestamp < right.timestamp ? 1 : -1;
  if (left.entryId === right.entryId) return 0;
  return left.entryId < right.entryId ? 1 : -1;
}

function collectSessionPoints(
  nodes: readonly SessionTreeNode[],
  activeEntryIds: ReadonlySet<string>,
): SessionPoint[] {
  const points: SessionPoint[] = [];
  const pending = [...nodes];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === undefined) continue;
    pending.push(...node.children);
    const prompt = userMessageText(node.entry);
    if (prompt === undefined || prompt === "") continue;
    points.push({
      entryId: node.entry.id,
      prompt,
      timestamp: node.entry.timestamp,
      active: activeEntryIds.has(node.entry.id),
      savedLabel: node.label,
    });
  }

  const active = points.filter((point) => point.active).toSorted(newestSessionPointFirst);
  const alternate = points.filter((point) => !point.active).toSorted(newestSessionPointFirst);
  return [...active, ...alternate];
}

function sessionPointStatus(point: SessionPoint, activeIndex: number): string {
  const position = point.active
    ? activeIndex === 0
      ? "active · latest"
      : `active · ${activeIndex} back`
    : "alternate";
  return point.savedLabel === undefined ? position : `${position} · ${point.savedLabel}`;
}

function sessionHistoryLegend(width: number, defaultAction: SessionHistoryAction): string[] {
  const defaultKey = defaultAction === "tree" ? "t" : "f";
  const defaultLabel = defaultAction === "tree" ? "go" : "fork";
  const candidates = [
    `↑↓/wheel · enter/click ${defaultLabel} · ${defaultKey}/click ${defaultLabel} · f/click fork · r/click files · esc/click close`,
    `↑↓/wheel · ${defaultKey}/click ${defaultLabel} · f/click fork · r/click files · esc`,
    `↑↓/wheel · ${defaultKey} ${defaultLabel} · f fork · r files · esc`,
    `${defaultKey} ${defaultLabel} · f fork · esc`,
  ];
  return [candidates.find((line) => visibleWidth(line) <= width) ?? candidates.at(-1) ?? ""];
}

function pickerComponent<Value>(
  picker: SearchablePicker<Value>,
  handleHotkey: (data: string) => boolean,
): Component {
  const handleKey = (data: string): void => {
    if (!handleHotkey(data)) picker.handleInput(data);
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event): void => {
      if (event.type === "key") handleKey(event.data);
      else picker.inputLayer.handleInput(event);
    },
  };
  return {
    cancelClaim: picker.cancelClaim,
    inputLayer,
    pointerPolicy: "full",
    render: (width, context): string[] => picker.render(width, context),
    renderViewport: (width, rows, context): string[] => picker.renderViewport(width, rows, context),
    handleInput: handleKey,
    invalidate: (): void => picker.invalidate(),
    dispose: (): void => picker.dispose(),
  };
}

function selectHistoryItem(
  ctx: ExtensionCommandContext,
  title: string,
  items: readonly PickerItem<string>[],
  initialIndex: number,
): Promise<string | undefined> {
  return mountBoard<string | undefined>(
    ctx,
    (done, host) => {
      const picker = new SearchablePicker<string>({
        items,
        selectedIndex: Math.min(Math.max(initialIndex, 0), Math.max(items.length - 1, 0)),
        maxVisibleRows: Math.min(Math.max(items.length, 1), 12),
        legend: false,
        noMatches: "no matching checkpoints",
        theme: {
          selectedPrefix: (text: string): string => host.fg("accent", text),
          selectedText: (text: string): string => host.fg("accent", text),
          description: (text: string): string => host.fg("muted", text),
          scrollInfo: (text: string): string => host.fg("muted", text),
          noMatch: (text: string): string => host.fg("muted", text),
          match: (text: string): string => host.fg("accent", text),
        },
        onSelect: ({ value }): void => done(value),
        onCancel: (): void => done(undefined),
      });
      return pickerComponent(picker, (data) => {
        if (data !== "q") return false;
        done(undefined);
        return true;
      });
    },
    {
      height: "centered",
      title,
      legend: HISTORY_LEGEND,
      cancelValue: (): string | undefined => undefined,
    },
  );
}

function selectSessionHistoryItem(
  ctx: ExtensionCommandContext,
  points: readonly SessionPoint[],
  initialIndex: number,
  defaultAction: SessionHistoryAction,
): Promise<SessionHistorySelection | undefined> {
  let activeIndex = 0;
  const items: PickerItem<string>[] = points.map((point) => {
    const status = sessionPointStatus(point, activeIndex);
    if (point.active) activeIndex += 1;
    return {
      value: point.entryId,
      label: point.prompt,
      description: status,
    };
  });

  return mountBoard<SessionHistorySelection | undefined>(
    ctx,
    (done, host) => {
      const picker = new SearchablePicker<string>({
        items,
        selectedIndex: Math.min(Math.max(initialIndex, 0), Math.max(items.length - 1, 0)),
        maxVisibleRows: Math.min(Math.max(items.length, 1), 12),
        legend: false,
        noMatches: "no matching session points",
        theme: {
          selectedPrefix: (text: string): string => host.fg("accent", text),
          selectedText: (text: string): string => host.fg("accent", text),
          description: (text: string): string => host.fg("muted", text),
          scrollInfo: (text: string): string => host.fg("muted", text),
          noMatch: (text: string): string => host.fg("muted", text),
          match: (text: string): string => host.fg("accent", text),
        },
        layout: {
          minPrimaryColumnWidth: 24,
          maxPrimaryColumnWidth: 56,
        },
        onSelect: ({ value }): void => done({ action: defaultAction, entryId: value }),
        onCancel: (): void => done(undefined),
      });
      type SessionHistoryControl = HistoryAction | "close";
      const actions = new ActionBar<SessionHistoryControl, string | undefined>({
        actions: [
          {
            id: "navigate",
            value: "tree",
            keys: ["t"],
            keyHint: "t",
            label: "navigate selected",
          },
          {
            id: "fork",
            value: "fork",
            keys: ["f"],
            keyHint: "f",
            label: "fork selected",
          },
          {
            id: "files",
            value: "files",
            keys: ["r"],
            keyHint: "r",
            label: "restore files",
          },
          {
            id: "close",
            value: "close",
            keys: ["\u0000"],
            keyHint: "q/esc",
            label: "close history",
          },
        ],
        getState: (): string | undefined => picker.getSelection()?.value,
        onAction: ({ value, state }): void => {
          if (value === "close") {
            done(undefined);
            return;
          }
          if (value === "files") {
            done({ action: "files" });
            return;
          }
          if (state !== undefined) done({ action: value, entryId: state });
        },
        onCancel: (): void => done(undefined),
        layout: "list",
        legend: false,
        regionIdPrefix: "history-action",
        theme: {
          action: (text): string => text,
          focused: (text): string => text,
          disabled: (text): string => text,
        },
      });
      const shell = new BoardShell({
        body: picker,
        footer: (width, context): string[] => actions.render(width, context),
        childOwnership: "borrowed",
      });
      const handleKey = (keyData: string): void => {
        if (keyData === "t" || keyData === "f" || keyData === "r") {
          actions.handleInput(keyData);
          return;
        }
        if (keyData === "q") {
          done(undefined);
          return;
        }
        shell.handleInput(keyData);
      };
      const inputLayer: TuiInputLayer = {
        pointerPolicy: "full",
        handleInput: (event): void => {
          if (event.type === "key") handleKey(event.data);
          else shell.inputLayer?.handleInput(event);
        },
      };
      return {
        cancelClaim: picker.cancelClaim,
        inputLayer,
        pointerPolicy: "full",
        render: (width, context): string[] => shell.render(width, context),
        renderViewport: (width, rows, context): string[] =>
          shell.renderViewport(width, rows, context),
        handleInput: handleKey,
        invalidate(): void {
          shell.invalidate();
          actions.invalidate();
        },
        dispose(): void {
          shell.dispose();
          actions.dispose();
        },
      };
    },
    {
      height: "centered",
      title: "history",
      legend: (width) => sessionHistoryLegend(width, defaultAction),
      cancelValue: (): SessionHistorySelection | undefined => undefined,
    },
  );
}

export function registerHistoryCommands(api: ExtensionAPI, storeFor: HistoryStoreFor): void {
  const historyIndexByCwd = new Map<string, number>();

  const restoreFilesHistory = async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
    try {
      const store = storeFor(ctx);
      const rows = await store.list();
      if (rows.length === 0) {
        ctx.ui.notify("history: no checkpoints yet — nothing to restore", "info");
        return;
      }

      const argument = args.trim();
      const raw = argument.toLowerCase();
      const currentIndex = Math.min(
        Math.max(historyIndexByCwd.get(ctx.cwd) ?? 0, 0),
        rows.length - 1,
      );
      let selectedIndex: number | undefined;
      let commit: string | undefined;

      if (raw === "") {
        const items: PickerItem<string>[] = rows.map((row, index) => {
          const bookmarks = row.labels.length > 0 ? ` @${row.labels.join(" @")}` : "";
          return {
            value: String(index),
            label: `${index === 0 ? "newest" : `older ${index}`}  ${row.shortid}`,
            description: `${row.subject}${bookmarks}`,
          };
        });
        const initialIndex = historyIndexByCwd.has(ctx.cwd)
          ? currentIndex
          : Math.min(1, rows.length - 1);
        const selected = await selectHistoryItem(ctx, "file history", items, initialIndex);
        if (selected === undefined) return;
        const index = Number(selected);
        if (!Number.isInteger(index) || index < 0 || index >= rows.length) {
          ctx.ui.notify("history: selected checkpoint is no longer available", "error");
          return;
        }
        selectedIndex = index;
        commit = await store.resolveRef(String(index));
      } else if (isHistoryDirection(raw)) {
        const direction = normalizeHistoryDirection(raw);
        selectedIndex = moveHistoryIndex(currentIndex, direction, rows.length);
        if (selectedIndex === currentIndex) {
          const edge = direction === "older" ? "oldest" : "newest";
          ctx.ui.notify(`history: already at the ${edge} checkpoint — nothing to restore`, "info");
          return;
        }
        commit = await store.resolveRef(String(selectedIndex));
      } else {
        commit = await store.resolveRef(argument);
        if (commit !== undefined) {
          const numericIndex = /^\d+$/u.test(argument) ? Number(argument) : -1;
          selectedIndex =
            numericIndex >= 0 && numericIndex < rows.length
              ? numericIndex
              : rows.findIndex(
                  (row) =>
                    row.shortid === argument ||
                    row.labels.includes(argument) ||
                    commit?.startsWith(row.shortid) === true,
                );
          if (selectedIndex < 0) selectedIndex = undefined;
        }
      }

      if (commit === undefined) {
        ctx.ui.notify(`history: unknown checkpoint ref: ${argument}`, "error");
        return;
      }
      const files = await store.restoreFiles(commit);
      if (selectedIndex !== undefined) historyIndexByCwd.set(ctx.cwd, selectedIndex);
      ctx.ui.notify(
        `history: restored files to checkpoint ${commit.slice(0, 7)} ` +
          `(${files} file(s) changed) — conversation not rewound`,
        "info",
      );
    } catch (error) {
      ctx.ui.notify(`history: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  };

  const navigateSessionHistory = async (
    args: string,
    ctx: ExtensionCommandContext,
  ): Promise<void> => {
    try {
      const argument = args.trim();
      if (argument === "") {
        await openSessionHistory("tree", ctx);
        return;
      }
      const targetId = ctx.sessionManager.getEntry(argument)?.id;
      if (targetId === undefined) {
        ctx.ui.notify(`history: unknown session point: ${argument}`, "error");
        return;
      }

      if (targetId === ctx.sessionManager.getLeafId()) {
        ctx.ui.notify("history: already at this session point", "info");
        return;
      }
      const result = await ctx.navigateTree(targetId);
      ctx.ui.notify(
        result.cancelled
          ? "history: session navigation cancelled"
          : "history: navigated to selected session point",
        "info",
      );
    } catch (error) {
      ctx.ui.notify(`history: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  };

  const forkSessionHistory = async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
    try {
      const messages = ctx.sessionManager.getEntries().flatMap((entry) => {
        const text = userMessageText(entry);
        return text === undefined || text === "" ? [] : [{ entryId: entry.id, text }];
      });
      if (messages.length === 0) {
        ctx.ui.notify("history: no user messages yet — nothing to fork", "info");
        return;
      }

      const argument = args.trim();
      if (argument === "") {
        await openSessionHistory("fork", ctx);
        return;
      }
      const selectedId = messages.find((message) => message.entryId === argument)?.entryId;
      if (selectedId === undefined) {
        ctx.ui.notify(`history: unknown user message: ${argument}`, "error");
        return;
      }

      const selectedText = messages.find((message) => message.entryId === selectedId)?.text ?? "";
      const result = await ctx.fork(selectedId, {
        withSession: async (nextCtx) => {
          nextCtx.ui.setEditorText(selectedText);
          nextCtx.ui.notify("history: forked session from selected message", "info");
        },
      });
      if (result.cancelled) ctx.ui.notify("history: fork cancelled", "info");
    } catch (error) {
      ctx.ui.notify(`history: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  };

  const openSessionHistory = async (
    defaultAction: SessionHistoryAction,
    ctx: ExtensionCommandContext,
  ): Promise<void> => {
    try {
      const activeEntryIds = new Set(ctx.sessionManager.getBranch().map((entry) => entry.id));
      const points = collectSessionPoints(ctx.sessionManager.getTree(), activeEntryIds);
      if (points.length === 0) {
        ctx.ui.notify("history: no user turns yet — nothing to browse", "info");
        return;
      }

      const selected = await selectSessionHistoryItem(ctx, points, 0, defaultAction);
      if (selected === undefined) return;
      if (selected.action === "files") {
        await restoreFilesHistory("", ctx);
      } else if (selected.action === "tree") {
        await navigateSessionHistory(selected.entryId, ctx);
      } else {
        await forkSessionHistory(selected.entryId, ctx);
      }
    } catch (error) {
      ctx.ui.notify(`history: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  };

  const runHistoryCommand = async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
    const argument = args.trim();
    const [first = "", ...rest] = argument.split(/\s+/u);
    const action =
      first === "undo" || first === "restore"
        ? "files"
        : isHistoryAction(first)
          ? first
          : undefined;
    if (action !== undefined) {
      const remaining = rest.join(" ");
      if (action === "files") await restoreFilesHistory(remaining, ctx);
      else if (action === "tree") {
        if (remaining === "") await openSessionHistory("tree", ctx);
        else await navigateSessionHistory(remaining, ctx);
      } else if (remaining === "") {
        await openSessionHistory("fork", ctx);
      } else {
        await forkSessionHistory(remaining, ctx);
      }
      return;
    }
    if (argument !== "") {
      await restoreFilesHistory(argument, ctx);
      return;
    }

    await openSessionHistory("tree", ctx);
  };

  api.registerCommand("history", {
    description: "move through files and session history: restore, navigate, or fork",
    handler: runHistoryCommand,
  });

  api.registerCommand("undo", {
    description: "restore files through checkpoint history",
    hidden: true,
    handler: async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
      await restoreFilesHistory(args, ctx);
    },
  });
}

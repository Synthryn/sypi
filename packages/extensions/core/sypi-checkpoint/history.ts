import { SelectList, type SelectItem } from "@synthryn/sypi-tui";
import {
  mountBoard,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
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
type SessionTreeNode = ReturnType<ExtensionContext["sessionManager"]["getTree"]>[number];
type SessionEntry = SessionTreeNode["entry"];

interface SessionPoint {
  readonly entryId: string;
  readonly depth: number;
  readonly label: string;
  readonly description: string;
}

const HISTORY_LEGEND = "up/down move · enter/click restore · esc close";
const HISTORY_ACTION_LEGEND = "up/down move · enter/click open · esc close";
const HISTORY_ACTION_ITEMS: readonly SelectItem[] = [
  {
    value: "files",
    label: "restore files",
    description: "move older or newer through checkpoint snapshots",
  },
  {
    value: "tree",
    label: "navigate session",
    description: "move the conversation to another point",
  },
  {
    value: "fork",
    label: "fork session",
    description: "start a new session from a user message",
  },
];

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

function sessionEntryDescription(entry: SessionEntry): string {
  const text = entry.type === "message" ? compactText(userMessageText(entry) ?? "") : "";
  if (text !== "") return text;
  return entry.type.replace(/_/gu, " ");
}

function flattenSessionTree(nodes: readonly SessionTreeNode[], depth = 0): SessionPoint[] {
  const points: SessionPoint[] = [];
  for (const node of nodes) {
    points.push({
      entryId: node.entry.id,
      depth,
      label: node.label ?? node.entry.type.replace(/_/gu, " "),
      description: sessionEntryDescription(node.entry),
    });
    points.push(...flattenSessionTree(node.children, depth + 1));
  }
  return points;
}

function selectHistoryItem(
  ctx: ExtensionCommandContext,
  title: string,
  items: readonly SelectItem[],
  initialIndex: number,
  legend: string,
): Promise<string | undefined> {
  return mountBoard<string | undefined>(
    ctx,
    (done, host) => {
      const list = new SelectList([...items], Math.min(Math.max(items.length, 1), 12), {
        selectedPrefix: (text: string): string => host.fg("accent", text),
        selectedText: (text: string): string => host.fg("accent", text),
        description: (text: string): string => host.fg("muted", text),
        scrollInfo: (text: string): string => host.fg("muted", text),
        noMatch: (text: string): string => host.fg("muted", text),
      });
      list.setSelectedIndex(Math.min(Math.max(initialIndex, 0), Math.max(items.length - 1, 0)));
      list.onSelect = (item): void => done(item.value);
      list.onCancel = (): void => done(undefined);
      return list;
    },
    {
      height: "centered",
      title,
      legend: (): string[] => [legend],
      cancelValue: (): string | undefined => undefined,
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
        const items: SelectItem[] = rows.map((row, index) => {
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
        const selected = await selectHistoryItem(
          ctx,
          "file history",
          items,
          initialIndex,
          HISTORY_LEGEND,
        );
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
      const points = flattenSessionTree(ctx.sessionManager.getTree());
      if (points.length === 0) {
        ctx.ui.notify("history: no session entries yet — nothing to navigate", "info");
        return;
      }

      const argument = args.trim();
      let targetId: string | undefined;
      if (argument !== "") {
        targetId = ctx.sessionManager.getEntry(argument)?.id;
        if (targetId === undefined) {
          ctx.ui.notify(`history: unknown session point: ${argument}`, "error");
          return;
        }
      } else {
        const items: SelectItem[] = points.map((point) => ({
          value: point.entryId,
          label: `${"  ".repeat(point.depth)}${point.label}`,
          description: point.description,
        }));
        const leafId = ctx.sessionManager.getLeafId();
        const initialIndex = Math.max(
          0,
          points.findIndex((point) => point.entryId === leafId),
        );
        targetId = await selectHistoryItem(
          ctx,
          "session history",
          items,
          initialIndex,
          "up/down move · enter/click navigate · esc close",
        );
        if (targetId === undefined) return;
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
      let selectedId: string | undefined;
      if (argument !== "") {
        selectedId = messages.find((message) => message.entryId === argument)?.entryId;
        if (selectedId === undefined) {
          ctx.ui.notify(`history: unknown user message: ${argument}`, "error");
          return;
        }
      } else {
        const items: SelectItem[] = messages.map((message, index) => ({
          value: message.entryId,
          label: `message ${index + 1}`,
          description: message.text,
        }));
        selectedId = await selectHistoryItem(
          ctx,
          "fork history",
          items,
          messages.length - 1,
          "up/down move · enter/click fork · esc close",
        );
        if (selectedId === undefined) return;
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
      else if (action === "tree") await navigateSessionHistory(remaining, ctx);
      else await forkSessionHistory(remaining, ctx);
      return;
    }
    if (argument !== "") {
      await restoreFilesHistory(argument, ctx);
      return;
    }

    const selected = await selectHistoryItem(
      ctx,
      "history",
      HISTORY_ACTION_ITEMS,
      0,
      HISTORY_ACTION_LEGEND,
    );
    if (selected === undefined) return;
    if (!isHistoryAction(selected)) {
      ctx.ui.notify("history: selected action is no longer available", "error");
      return;
    }
    if (selected === "files") await restoreFilesHistory("", ctx);
    else if (selected === "tree") await navigateSessionHistory("", ctx);
    else await forkSessionHistory("", ctx);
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

import type { RenderContext } from "@synthryn/sypi-tui";
import type { BoardData } from "./store.ts";
import { padKanbanLine, ticketCount, type TaskFilterItem } from "./kanban-support.ts";
import type { Fg } from "./surface-shared.ts";

export function renderFilterMenu(options: {
  readonly width: number;
  readonly budget: number;
  readonly context: RenderContext | undefined;
  readonly paint: Fg;
  readonly items: readonly TaskFilterItem[];
  readonly sidebarIndex: number;
  readonly activeKey: string;
  readonly setSidebarIndex: (index: number) => void;
  readonly activate: () => void;
  readonly move: (delta: -1 | 1) => void;
  readonly requestRender: () => void;
}): string[] {
  const inner = Math.max(1, Math.floor(options.width));
  const limit = Math.max(1, Math.floor(options.budget));
  const lines = [
    options.paint(
      "mdHeading",
      padKanbanLine("filter by · ↑↓/wheel move · enter/click apply · esc close", inner),
    ),
  ];
  const visible = Math.min(options.items.length, Math.max(1, limit - 2));
  const start = Math.max(
    0,
    Math.min(options.sidebarIndex - Math.floor(visible / 2), options.items.length - visible),
  );
  const end = Math.min(options.items.length, start + visible);
  for (let index = start; index < end && lines.length < limit - 1; index += 1) {
    const item = options.items[index];
    if (item === undefined) continue;
    const active = item.key === options.activeKey;
    const selected = index === options.sidebarIndex;
    const marker = selected ? ">" : active ? "·" : " ";
    const row = lines.length;
    const text = `${marker} ${item.label} ${item.count}`;
    lines.push(options.paint(selected || active ? "accent" : "text", padKanbanLine(text, inner)));
    options.context?.publish({
      id: `task-filter-${item.key}`,
      column: 0,
      row,
      width: inner,
      height: 1,
      activateOnRelease: true,
      handlePointer: (intent): void => {
        if (intent.kind === "hover") {
          options.setSidebarIndex(index);
          options.requestRender();
        } else if (intent.kind === "activate") {
          options.setSidebarIndex(index);
          options.activate();
        } else if (intent.kind === "scroll") {
          options.move(intent.delta < 0 ? -1 : 1);
        }
      },
    });
  }
  if (start > 0 || end < options.items.length) {
    const remaining = `${start > 0 ? `+${start} above` : ""}${start > 0 && end < options.items.length ? " · " : ""}${end < options.items.length ? `+${options.items.length - end} below` : ""}`;
    if (lines.length < limit) lines.push(options.paint("dim", padKanbanLine(remaining, inner)));
  }
  return lines.slice(0, limit);
}

export function renderFilterButton(options: {
  readonly width: number;
  readonly context: RenderContext | undefined;
  readonly view: BoardData;
  readonly allData: BoardData;
  readonly filterLabel: string;
  readonly paint: Fg;
  readonly sidebarFocused: boolean;
  readonly focusSidebar: () => void;
  readonly open: () => void;
  readonly move: (delta: -1 | 1) => void;
  readonly requestRender: () => void;
}): string[] {
  const inner = Math.max(1, Math.floor(options.width));
  const shown = ticketCount(options.view);
  const total = ticketCount(options.allData);
  const marker = options.sidebarFocused ? ">" : " ";
  const text = `${marker} [ filters ] ${options.filterLabel} · ${shown}/${total}`;
  const line = options.paint(
    options.sidebarFocused ? "accent" : "muted",
    padKanbanLine(text, inner),
  );
  options.context?.publish({
    id: "task-filter-button",
    column: 0,
    row: 0,
    width: inner,
    height: 1,
    activateOnRelease: true,
    handlePointer: (intent): void => {
      if (intent.kind === "hover") {
        options.focusSidebar();
        options.requestRender();
      } else if (intent.kind === "activate") {
        options.open();
      } else if (intent.kind === "scroll") {
        options.open();
        options.move(intent.delta < 0 ? -1 : 1);
      }
    },
  });
  return [line];
}

export function renderSearchBar(options: {
  readonly width: number;
  readonly shown: number;
  readonly total: number;
  readonly context: RenderContext | undefined;
  readonly searchMode: boolean;
  readonly searchQuery: string;
  readonly paint: Fg;
  readonly activate: () => void;
}): string[] {
  const inner = Math.max(1, Math.floor(options.width));
  const value = options.searchQuery === "" ? "type / to search" : options.searchQuery;
  const hint = options.searchMode
    ? "enter/click apply · esc cancel"
    : `${options.shown}/${options.total} tickets · / search`;
  const line = `${options.searchMode ? ">" : " "} search  ${value} · ${hint}`;
  options.context?.publish({
    id: "task-search",
    column: 0,
    row: 0,
    width: inner,
    height: 1,
    clickOnly: true,
    handlePointer: (intent): void => {
      if (intent.kind === "activate") options.activate();
    },
  });
  return [options.paint(options.searchMode ? "accent" : "muted", padKanbanLine(line, inner))];
}

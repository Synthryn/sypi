import type { ClientState } from "../../state/client-store.ts";
import { CONNECTING_SESSION } from "../../runtime/pending.ts";
import { graphemes } from "../../text/graphemes.ts";
import { joinBlocks } from "../transcript/failure.ts";

/** One open session. `title` is its first request (empty until there is one), `label` the session's own name. */
export interface Tab {
  readonly id: string;
  readonly title: string;
  readonly label: string;
}

/** What a tab's marker says, most urgent first. */
export type Mark = "approval" | "running" | "failed" | "done";

export interface TabsState {
  readonly tabs: readonly Tab[];
  /** The first tab drawn when the strip scrolls. */
  readonly first: number;
  /** The strip scrolls to keep the active tab in sight (until an arrow is used). */
  readonly follow: boolean;
  /** Background tabs whose run ended while they were not shown, until they are shown. */
  readonly unread: Readonly<Record<string, "failed" | "done">>;
}

export const EMPTY_TABS: TabsState = { tabs: [], first: 0, follow: true, unread: {} };

/** Client sessions that are views of something else (a saved admission, the split pane) or a stand-in get no tab. */
export const isTabSession = (id: string): boolean =>
  id !== CONNECTING_SESSION && !id.includes("#") && !id.startsWith("split:");

export function addTab(
  tabs: readonly Tab[],
  tab: Tab,
  max: number,
  keep: (id: string) => boolean,
): readonly Tab[] {
  const next = [...tabs, tab];
  // The oldest tab that is neither the new one nor in use goes first.
  while (next.length > max) {
    const at = next.findIndex((item) => item.id !== tab.id && !keep(item.id));
    if (at < 0) break;
    next.splice(at, 1);
  }
  return next;
}

export function moveTab(tabs: readonly Tab[], id: string, delta: number): readonly Tab[] {
  const from = tabs.findIndex((tab) => tab.id === id);
  const to = Math.min(Math.max(from + delta, 0), tabs.length - 1);
  if (from < 0 || to === from) return tabs;
  const next = [...tabs];
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) next.splice(to, 0, moved);
  return next;
}

/** The tab `step` places after `id`, wrapping round; the first when `id` is not open. */
export function neighbour(
  tabs: readonly Tab[],
  id: string | undefined,
  step: number,
): Tab | undefined {
  if (tabs.length === 0) return undefined;
  const at = tabs.findIndex((tab) => tab.id === id);
  return tabs[(((at < 0 ? 0 : at + step) % tabs.length) + tabs.length) % tabs.length];
}

/** The first line of the session's first request, or "" while it has none. */
export function firstRequest(state: ClientState, sessionId: string): string {
  for (const id of state.entities.sessions[sessionId]?.messageIds ?? []) {
    if (state.entities.messages[id]?.role !== "user") continue;
    const line = joinBlocks(state, id)
      .split("\n")
      .find((text) => text.trim() !== "");
    if (line !== undefined) return line.trim();
  }
  return "";
}

/** What the tab is called: the setting picks between the request and the session name; the other fills in. */
export function tabTitle(
  tab: Tab,
  from: "message" | "session",
  untitled: string,
  max: number,
): string {
  const text = (from === "message" ? tab.title || tab.label : tab.label || tab.title) || untitled;
  const cells = graphemes(text);
  return cells.length > max ? `${cells.slice(0, max - 1).join("")}\u2026` : text;
}

/** The marker a tab shows. A shown tab needs no approval dot or news: those are for the others. */
export function markOf(
  state: ClientState,
  tab: Tab,
  unread: TabsState["unread"],
): Mark | undefined {
  const { entities, activeSessionId } = state;
  const shown = tab.id === activeSessionId;
  if (
    !shown &&
    (Object.values(entities.approvals).some(
      (item) => item.sessionId === tab.id && item.status === "pending",
    ) ||
      Object.values(entities.asks).some(
        (item) => item.sessionId === tab.id && item.status === "pending",
      ))
  ) {
    return "approval";
  }
  if (
    Object.values(entities.runs).some((run) => run.sessionId === tab.id && run.status === "running")
  ) {
    return "running";
  }
  return shown ? undefined : unread[tab.id];
}

/** Cells between tabs, and what an arrow button takes. */
export const TAB_GAP = 1;
export const ARROW_CELLS = 3;

export interface Range {
  readonly first: number;
  readonly last: number;
  readonly overflow: boolean;
}

/**
 * The tabs that fit in `available` cells. Everything shows when it fits; otherwise two arrows take
 * room and the window starts at `first`, moved just far enough to show `active` when it is given.
 */
export function visibleRange(
  widths: readonly number[],
  available: number,
  first: number,
  active: number,
): Range {
  const count = widths.length;
  if (count === 0) return { first: 0, last: -1, overflow: false };
  const total = widths.reduce((sum, width) => sum + width, 0) + (count - 1) * TAB_GAP;
  if (total <= available) return { first: 0, last: count - 1, overflow: false };
  const room = Math.max(1, available - 2 * ARROW_CELLS);
  const lastFrom = (from: number): number => {
    let used = 0;
    let last = from;
    for (let at = from; at < count; at++) {
      const need = (widths[at] ?? 0) + (at > from ? TAB_GAP : 0);
      if (at > from && used + need > room) break;
      used += need;
      last = at;
    }
    return last;
  };
  let start = Math.min(Math.max(first, 0), count - 1);
  if (active >= 0 && active < start) start = active;
  if (active >= 0) {
    while (start < active && lastFrom(start) < active) start += 1;
  }
  return { first: start, last: lastFrom(start), overflow: true };
}

/** Reads the tabs a file kept (`{"tabs": [...]}`); anything malformed reads as no tabs. */
export function decodeTabs(text: string | undefined, max: number): readonly Tab[] {
  if (text === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || !("tabs" in parsed)) return [];
    if (!Array.isArray(parsed.tabs)) return [];
    const seen = new Set<string>();
    const tabs: Tab[] = [];
    for (const item of parsed.tabs as unknown[]) {
      if (typeof item !== "object" || item === null || !("id" in item)) continue;
      const { id } = item;
      if (typeof id !== "string" || !isTabSession(id) || seen.has(id)) continue;
      seen.add(id);
      tabs.push({
        id,
        title: "title" in item && typeof item.title === "string" ? item.title : "",
        label: "label" in item && typeof item.label === "string" ? item.label : "",
      });
    }
    return tabs.slice(0, max);
  } catch {
    return [];
  }
}

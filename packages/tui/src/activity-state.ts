/** Pure root/child activity aggregation for terminal session surfaces. */

import { selectTuiBlocker, type TuiBlockerState } from "./blocker-state.ts";

export type TuiActivityStatus = "idle" | "running" | "waiting" | "blocked" | "completed" | "failed";

export type TuiActivityAttention = "none" | "activity" | "unread" | "success" | "error" | "blocked";

export interface TuiActivityNode {
  readonly id: string;
  readonly parentId?: string;
  readonly status: TuiActivityStatus;
  readonly focused: boolean;
  readonly unread: boolean;
  readonly attention?: TuiActivityAttention;
  readonly blocker?: TuiBlockerState;
}

export interface TuiActivityAggregate {
  readonly rootId: string;
  readonly nodeIds: readonly string[];
  readonly focused: boolean;
  readonly focusedNodeId: string | undefined;
  readonly focusedCount: number;
  readonly busy: boolean;
  readonly activeCount: number;
  readonly unread: boolean;
  readonly unreadCount: number;
  readonly blocker: TuiBlockerState;
  readonly attention: TuiActivityAttention;
  readonly attentionCount: number;
}

function lexicalCompare(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function attentionPriority(attention: TuiActivityAttention): number {
  switch (attention) {
    case "blocked":
      return 5;
    case "error":
      return 4;
    case "unread":
      return 3;
    case "success":
      return 2;
    case "activity":
      return 1;
    case "none":
      return 0;
  }
}

function effectiveAttention(node: TuiActivityNode): TuiActivityAttention {
  if (node.blocker !== undefined && node.blocker.kind !== "none") return "blocked";
  if (node.attention !== undefined) return node.attention;
  if (node.status === "blocked") return "blocked";
  if (node.status === "failed") return "error";
  if (node.unread) return "unread";
  if (node.status === "running" || node.status === "waiting") return "activity";
  return "none";
}

function isBusy(status: TuiActivityStatus): boolean {
  return status === "running" || status === "waiting";
}

function isActive(status: TuiActivityStatus): boolean {
  return status === "running" || status === "waiting" || status === "blocked";
}

function hasBlocker(node: TuiActivityNode): boolean {
  return node.blocker !== undefined && node.blocker.kind !== "none";
}

function emptyAggregate(rootId: string): TuiActivityAggregate {
  return {
    rootId,
    nodeIds: [],
    focused: false,
    focusedNodeId: undefined,
    focusedCount: 0,
    busy: false,
    activeCount: 0,
    unread: false,
    unreadCount: 0,
    blocker: { kind: "none" },
    attention: "none",
    attentionCount: 0,
  };
}

/** Return the root's state including every reachable child, independent of input order. */
export function aggregateTuiActivity(
  rootId: string,
  nodes: readonly TuiActivityNode[],
): TuiActivityAggregate {
  const byId = new Map<string, TuiActivityNode>();
  for (const node of nodes) {
    if (!byId.has(node.id)) byId.set(node.id, node);
  }

  const included = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of byId.values()) {
      if (included.has(node.id) || node.parentId === undefined || !included.has(node.parentId)) {
        continue;
      }
      included.add(node.id);
      changed = true;
    }
  }

  const selected = [...included]
    .map((id) => byId.get(id))
    .filter((node): node is TuiActivityNode => node !== undefined)
    .toSorted((left, right) => lexicalCompare(left.id, right.id));
  if (selected.length === 0) return emptyAggregate(rootId);

  const focused = selected.filter((node) => node.focused);
  const unread = selected.filter((node) => node.unread);
  const blocker = selectTuiBlocker(selected.map((node) => node.blocker ?? { kind: "none" }));
  const attentionValues = selected.map(effectiveAttention);
  let attention: TuiActivityAttention = "none";
  for (const candidate of attentionValues) {
    if (attentionPriority(candidate) > attentionPriority(attention)) attention = candidate;
  }

  return {
    rootId,
    nodeIds: selected.map((node) => node.id),
    focused: focused.length > 0,
    focusedNodeId: focused[0]?.id,
    focusedCount: focused.length,
    busy: selected.some((node) => isBusy(node.status)),
    activeCount: selected.filter((node) => isActive(node.status) || hasBlocker(node)).length,
    unread: unread.length > 0,
    unreadCount: unread.length,
    blocker,
    attention,
    attentionCount: attentionValues.filter((value) => value !== "none").length,
  };
}

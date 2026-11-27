import type { PublicClientNode } from "../../../../packages/protocol/src/public-session-contract.ts";
import type { MemoryItem, PendingReflection } from "./memory.ts";

export const textOf = (node: PublicClientNode): string => (node.kind === "text" ? node.text : "");

/** Reads the memory package's list panel (one labelled group per record) back into items. */
export function parseMemoryPanel(root: PublicClientNode): MemoryItem[] {
  if (root.kind !== "group") return [];
  return root.children.flatMap((group) => {
    if (group.kind !== "group" || !group.nodeId.startsWith("record-")) return [];
    const part = (suffix: string): string =>
      textOf(group.children.find((child) => child.nodeId.endsWith(suffix)) ?? group);
    let provenance: { writtenAt?: unknown; sessionId?: unknown } = {};
    try {
      provenance = JSON.parse(part("-by").replace(/^Written by: /u, "")) as typeof provenance;
    } catch {
      // A record without readable provenance is still listed.
    }
    const { writtenAt, sessionId } = provenance;
    return [
      {
        id: group.label,
        text: part("-text"),
        source: part("-source").replace(/^Source \(package-supplied\): /u, ""),
        ...(typeof writtenAt === "number" ? { learnedAt: writtenAt } : {}),
        ...(typeof sessionId === "string" ? { where: sessionId } : {}),
      },
    ];
  });
}

/** The summary the memory package's list panel offers for approval, when it has one. */
export function parsePendingReflection(root: PublicClientNode): PendingReflection | undefined {
  if (root.kind !== "group") return undefined;
  const group = root.children.find((child) => child.kind === "group" && child.nodeId === "pending");
  if (group?.kind !== "group") return undefined;
  const part = (id: string): string =>
    textOf(group.children.find((child) => child.nodeId === id) ?? group);
  const sources = part("pending-sources").replace(/^From: /u, "");
  return {
    id: group.label,
    text: part("pending-text"),
    sources: sources === "" ? [] : sources.split(", "),
  };
}

/** The cursor of the page after this one, from the list panel's count line; `undefined` on the last. */
export function nextMemoryPage(root: PublicClientNode): string | undefined {
  if (root.kind !== "group") return undefined;
  const count = root.children.find((child) => child.nodeId === "count");
  return /\nNext: (.+)$/u.exec(count === undefined ? "" : textOf(count))?.[1];
}

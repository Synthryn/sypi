import type { StoredHistory } from "./store.ts";

/**
 * The messages of an imported session's last branch, oldest first: user and assistant text only.
 * Tool calls, results and reasoning stay in the store; nothing here is admitted to a model.
 */
export function importedTurns(
  history: StoredHistory,
): { readonly role: "user" | "assistant"; readonly text: string }[] {
  const byId = new Map(history.nodes.map((node) => [node.id, node]));
  const branch: StoredHistory["nodes"][number][] = [];
  // The step bound also ends a parent cycle in a damaged file.
  for (
    let node = history.nodes.at(-1);
    node !== undefined && branch.length <= history.nodes.length;
    node = node.parentId === null ? undefined : byId.get(node.parentId)
  )
    branch.push(node);
  return branch.toReversed().flatMap((node) => {
    if (node.role !== "user" && node.role !== "assistant") return [];
    const text = node.parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n");
    return text === "" ? [] : [{ role: node.role, text }];
  });
}

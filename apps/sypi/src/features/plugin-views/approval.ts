import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import type { PublicView } from "../../../../../packages/protocol/src/public-session-methods.ts";

/** Whether a button in `node` approves what the view says. */
export const asksApproval = (node: PublicClientNode): boolean =>
  node.kind === "group"
    ? node.children.some(asksApproval)
    : node.kind === "button" && node.approves === true;

/** What is in a node, without what a person types into its fields. */
const saidBy = (node: PublicClientNode): unknown =>
  node.kind === "group"
    ? { ...node, children: node.children.map(saidBy) }
    : node.kind === "input"
      ? { ...node, value: "" }
      : node;

/** Names all a view says, for a button that approves it. */
export const wordsOf = ({ rich, root }: Pick<PublicView, "rich" | "root">): string =>
  JSON.stringify([rich, saidBy(root)]);

import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-contract.ts";

const PREFIX = "payload:";

/** A text node whose id starts `payload:` is not drawn: it holds text a button's `client:` intent names. */
export const isPayloadNode = (node: PublicClientNode): boolean =>
  node.kind === "text" && node.nodeId.startsWith(PREFIX);

/** A text node whose id starts `wake:` asks the runtime to run a package command later (docs/plugin-sdk.md, Wake at); the client only hides it. */
export const isWakeNode = (node: PublicClientNode): boolean =>
  node.kind === "text" && node.nodeId.startsWith("wake:");

/** Whether a text node is data for the client rather than something to draw. */
export const isHiddenNode = (node: PublicClientNode): boolean =>
  isPayloadNode(node) || isWakeNode(node);

/**
 * The texts a view holds for its buttons, by the id after `payload:`; at most `limit` of them, each
 * at most `maxBytes` long (a longer one is left out, so its button is refused rather than cut short).
 */
export function payloadsOf(
  root: PublicClientNode,
  limit: number,
  maxBytes: number,
): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const visit = (node: PublicClientNode): void => {
    if (found.size >= limit) return;
    if (node.kind === "text" && isPayloadNode(node) && Buffer.byteLength(node.text) <= maxBytes)
      found.set(node.nodeId.slice(PREFIX.length), node.text);
    if (node.kind === "group") node.children.forEach(visit);
  };
  visit(root);
  return found;
}

/** The id a button's text names (`payload:<id>`), or undefined for ordinary text. */
export const payloadRef = (text: string): string | undefined =>
  text.startsWith(PREFIX) ? text.slice(PREFIX.length) : undefined;

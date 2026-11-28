import type { ContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";
import { captureContributionDelivery } from "../../../protocol/src/plugin-contribution-snapshot.ts";

/** The parts of a package's `host.effect.admit` frame read here; the frame is parsed JSON, not yet validated. */
interface PublishFrame {
  readonly method?: unknown;
  readonly params?: {
    readonly effect?: {
      readonly kind?: unknown;
      readonly delivery?: { readonly view?: { readonly root?: unknown } };
    };
  };
}
interface TreeNode {
  readonly nodeId?: unknown;
  readonly children?: unknown;
}

/** Names the first thing wrong with a view's node tree, with where it is; undefined when none is found. */
function treeViolation(root: unknown): string | undefined {
  const seen = new Set<string>();
  let count = 0;
  const visit = (input: unknown, path: string, depth: number): string | undefined => {
    if (typeof input !== "object" || input === null) return `${path} is not a node`;
    const node: TreeNode = input;
    count += 1;
    if (count > 128) return `${path}: more than 128 nodes`;
    if (depth > 16) return `${path}: nested deeper than 16 levels`;
    if (typeof node.nodeId === "string") {
      if (seen.has(node.nodeId)) return `node id "${node.nodeId}" is used twice (at ${path})`;
      seen.add(node.nodeId);
    }
    if (!Array.isArray(node.children)) return undefined;
    if (node.children.length > 32) return `${path}: more than 32 children`;
    for (const [index, child] of node.children.entries()) {
      const found = visit(child, `${path}.children[${index}]`, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return visit(root, "root", 1);
}

/**
 * Judges a package's `host.effect.admit` frame: `undefined` when it is not a view publication,
 * `null` when the view meets the frame contract, else why it does not (bounded text, for people).
 */
export function viewViolation(frame: unknown, mode: ContributionMode): string | null | undefined {
  const effect = (frame as PublishFrame | null)?.params?.effect;
  if ((frame as PublishFrame | null)?.method !== "host.effect.admit") return undefined;
  if (effect?.kind !== "presentation.publish") return undefined;
  if (captureContributionDelivery(effect.delivery, mode) !== undefined) return null;
  const found = treeViolation(effect.delivery?.view?.root);
  return (found ?? "the view breaks the host frame contract").slice(0, 300);
}

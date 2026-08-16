import type { SessionTreeNode } from "../../../core/session-manager.ts";
import type { FlatNode, GutterInfo, ToolCallInfo } from "./tree-selector-render.ts";

export function flattenTree(
  roots: SessionTreeNode[],
  currentLeafId: string | null,
  toolCallMap: Map<string, ToolCallInfo>,
): FlatNode[] {
  const result: FlatNode[] = [];
  toolCallMap.clear();

  // Indentation rules:
  // - At indent 0: stay at 0 unless parent has >1 children (then +1)
  // - At indent 1: children always go to indent 2 (visual grouping of subtree)
  // - At indent 2+: stay flat for single-child chains, +1 only if parent branches

  // Stack items: [node, indent, justBranched, showConnector, isLast, gutters, isVirtualRootChild]
  type StackItem = [SessionTreeNode, number, boolean, boolean, boolean, GutterInfo[], boolean];
  const stack: StackItem[] = [];

  // Determine which subtrees contain the active leaf (to sort current branch first)
  // Use iterative post-order traversal to avoid stack overflow
  const containsActive = new Map<SessionTreeNode, boolean>();
  {
    // Build list in pre-order, then process in reverse for post-order effect
    const allNodes: SessionTreeNode[] = [];
    const preOrderStack: SessionTreeNode[] = [...roots];
    while (preOrderStack.length > 0) {
      const node = preOrderStack.pop();
      if (node === undefined) continue;
      allNodes.push(node);
      // Push children in reverse so they're processed left-to-right
      for (let i = node.children.length - 1; i >= 0; i--) {
        const child = node.children[i];
        if (child !== undefined) preOrderStack.push(child);
      }
    }
    // Process in reverse (post-order): children before parents
    for (let i = allNodes.length - 1; i >= 0; i--) {
      const node = allNodes[i];
      if (node === undefined) continue;
      let has = currentLeafId !== null && node.entry.id === currentLeafId;
      for (const child of node.children) {
        if (containsActive.get(child)) has = true;
      }
      containsActive.set(node, has);
    }
  }

  // Add roots in reverse order, prioritizing the one containing the active leaf
  // If multiple roots, treat them as children of a virtual root that branches
  const multipleRoots = roots.length > 1;
  const orderedRoots = [...roots].toSorted(
    (a, b) => Number(containsActive.get(b)) - Number(containsActive.get(a)),
  );
  for (let i = orderedRoots.length - 1; i >= 0; i--) {
    const root = orderedRoots[i];
    if (root === undefined) continue;
    const isLast = i === orderedRoots.length - 1;
    stack.push([
      root,
      multipleRoots ? 1 : 0,
      multipleRoots,
      multipleRoots,
      isLast,
      [],
      multipleRoots,
    ]);
  }

  while (stack.length > 0) {
    const item = stack.pop();
    if (item === undefined) continue;
    const [node, indent, justBranched, showConnector, isLast, gutters, isVirtualRootChild] = item;

    // Extract tool calls from assistant messages for later lookup
    const entry = node.entry;
    if (entry.type === "message" && entry.message.role === "assistant") {
      const content = (entry.message as { content?: unknown }).content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (
            typeof block === "object" &&
            block !== null &&
            "type" in block &&
            block.type === "toolCall"
          ) {
            const tc = block as { id: string; name: string; arguments: Record<string, unknown> };
            toolCallMap.set(tc.id, { name: tc.name, arguments: tc.arguments });
          }
        }
      }
    }

    result.push({ node, indent, showConnector, isLast, gutters, isVirtualRootChild });

    const children = node.children;
    const multipleChildren = children.length > 1;

    // Order children so the branch containing the active leaf comes first
    const orderedChildren = (() => {
      const prioritized: SessionTreeNode[] = [];
      const rest: SessionTreeNode[] = [];
      for (const child of children) {
        if (containsActive.get(child)) prioritized.push(child);
        else rest.push(child);
      }
      return [...prioritized, ...rest];
    })();

    // Calculate child indent
    let childIndent: number;
    if (multipleChildren) {
      // Parent branches: children get +1
      childIndent = indent + 1;
    } else if (justBranched && indent > 0) {
      // First generation after a branch: +1 for visual grouping
      childIndent = indent + 1;
    } else {
      // Single-child chain: stay flat
      childIndent = indent;
    }

    // Build gutters for children
    // If this node showed a connector, add a gutter entry for descendants
    // Only add gutter if connector is actually displayed (not suppressed for virtual root children)
    const connectorDisplayed = showConnector && !isVirtualRootChild;
    // Connector is at position (displayIndent - 1), so gutter should be there too
    const currentDisplayIndent = multipleRoots ? Math.max(0, indent - 1) : indent;
    const connectorPosition = Math.max(0, currentDisplayIndent - 1);
    const childGutters: GutterInfo[] = connectorDisplayed
      ? [...gutters, { position: connectorPosition, show: !isLast }]
      : gutters;

    // Add children in reverse order
    for (let i = orderedChildren.length - 1; i >= 0; i--) {
      const child = orderedChildren[i];
      if (child === undefined) continue;
      const childIsLast = i === orderedChildren.length - 1;
      stack.push([
        child,
        childIndent,
        multipleChildren,
        multipleChildren,
        childIsLast,
        childGutters,
        false,
      ]);
    }
  }

  return result;
}

export function recalculateVisualStructure(
  flatNodes: FlatNode[],
  filteredNodes: FlatNode[],
): {
  multipleRoots: boolean;
  visibleParentMap: Map<string, string | null>;
  visibleChildrenMap: Map<string | null, string[]>;
} {
  if (filteredNodes.length === 0) {
    return {
      multipleRoots: false,
      visibleParentMap: new Map(),
      visibleChildrenMap: new Map(),
    };
  }

  const visibleIds = new Set(filteredNodes.map((n) => n.node.entry.id));

  // Build entry map for efficient parent lookup (using full tree)
  const entryMap = new Map<string, FlatNode>();
  for (const flatNode of flatNodes) entryMap.set(flatNode.node.entry.id, flatNode);

  // Find nearest visible ancestor for a node
  const findVisibleAncestor = (nodeId: string): string | null => {
    let currentId = entryMap.get(nodeId)?.node.entry.parentId ?? null;
    while (currentId !== null) {
      if (visibleIds.has(currentId)) return currentId;
      currentId = entryMap.get(currentId)?.node.entry.parentId ?? null;
    }
    return null;
  };

  // Build visible tree structure:
  // - visibleParent: nodeId → nearest visible ancestor (or null for roots)
  // - visibleChildren: parentId → list of visible children (in filteredNodes order)
  const visibleParent = new Map<string, string | null>();
  const visibleChildren = new Map<string | null, string[]>();
  visibleChildren.set(null, []);

  for (const flatNode of filteredNodes) {
    const nodeId = flatNode.node.entry.id;
    const ancestorId = findVisibleAncestor(nodeId);
    visibleParent.set(nodeId, ancestorId);

    let siblings = visibleChildren.get(ancestorId);
    if (!siblings) {
      siblings = [];
      visibleChildren.set(ancestorId, siblings);
    }
    siblings.push(nodeId);
  }

  const visibleRootIds = visibleChildren.get(null) ?? [];
  const multipleRoots = visibleRootIds.length > 1;

  // Build a map for quick lookup: nodeId → FlatNode
  const filteredNodeMap = new Map<string, FlatNode>();
  for (const flatNode of filteredNodes) filteredNodeMap.set(flatNode.node.entry.id, flatNode);

  // DFS over the visible tree using flattenTree() indentation semantics
  // Stack items: [nodeId, indent, justBranched, showConnector, isLast, gutters, isVirtualRootChild]
  type StackItem = [string, number, boolean, boolean, boolean, GutterInfo[], boolean];
  const stack: StackItem[] = [];

  // Add visible roots in reverse order (to process in forward order via stack)
  for (let i = visibleRootIds.length - 1; i >= 0; i--) {
    const rootId = visibleRootIds[i];
    if (rootId === undefined) continue;
    const isLast = i === visibleRootIds.length - 1;
    stack.push([
      rootId,
      multipleRoots ? 1 : 0,
      multipleRoots,
      multipleRoots,
      isLast,
      [],
      multipleRoots,
    ]);
  }

  while (stack.length > 0) {
    const item = stack.pop();
    if (item === undefined) continue;
    const [nodeId, indent, justBranched, showConnector, isLast, gutters, isVirtualRootChild] = item;

    const flatNode = filteredNodeMap.get(nodeId);
    if (!flatNode) continue;

    // Update this node's visual properties
    flatNode.indent = indent;
    flatNode.showConnector = showConnector;
    flatNode.isLast = isLast;
    flatNode.gutters = gutters;
    flatNode.isVirtualRootChild = isVirtualRootChild;

    // Get visible children of this node
    const children = visibleChildren.get(nodeId) ?? [];
    const multipleChildren = children.length > 1;

    // Child indent follows flattenTree(): branch points (and first generation after a branch) shift +1
    let childIndent: number;
    if (multipleChildren) childIndent = indent + 1;
    else if (justBranched && indent > 0) childIndent = indent + 1;
    else childIndent = indent;

    // Child gutters follow flattenTree() connector/gutter rules
    const connectorDisplayed = showConnector && !isVirtualRootChild;
    const currentDisplayIndent = multipleRoots ? Math.max(0, indent - 1) : indent;
    const connectorPosition = Math.max(0, currentDisplayIndent - 1);
    const childGutters: GutterInfo[] = connectorDisplayed
      ? [...gutters, { position: connectorPosition, show: !isLast }]
      : gutters;

    // Add children in reverse order (to process in forward order via stack)
    for (let i = children.length - 1; i >= 0; i--) {
      const childId = children[i];
      if (childId === undefined) continue;
      const childIsLast = i === children.length - 1;
      stack.push([
        childId,
        childIndent,
        multipleChildren,
        multipleChildren,
        childIsLast,
        childGutters,
        false,
      ]);
    }
  }

  return {
    multipleRoots,
    visibleParentMap: visibleParent,
    visibleChildrenMap: visibleChildren,
  };
}

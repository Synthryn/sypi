import type { StructuredToolPart } from "./structured-tool-parts.ts";

const STRUCTURED_TOOL_PART_BLOCK_SIZE = 64;
interface StoredPart {
  readonly slot: number;
  readonly part: StructuredToolPart;
}

interface PartTreeNode {
  readonly key: number;
  readonly block: readonly StoredPart[];
  readonly left: PartTreeNode | null;
  readonly right: PartTreeNode | null;
  readonly height: number;
  readonly count: number;
}

type StoreRemoval = { readonly store: PartStore; readonly removed: StoredPart };

/** Persistent block tree: append/update copies O(log n) fixed-size blocks. */
export class PartStore {
  readonly count: number;
  readonly firstKey: number | null;
  readonly lastKey: number | null;
  readonly #root: PartTreeNode | null;

  private constructor(
    root: PartTreeNode | null,
    count: number,
    firstKey: number | null,
    lastKey: number | null,
  ) {
    this.#root = root;
    this.count = count;
    this.firstKey = firstKey;
    this.lastKey = lastKey;
  }

  static from(parts: readonly StructuredToolPart[]): PartStore {
    const blocks: Array<readonly StoredPart[]> = [];
    for (let index = 0; index < parts.length; index += STRUCTURED_TOOL_PART_BLOCK_SIZE) {
      const block: StoredPart[] = [];
      const end = Math.min(parts.length, index + STRUCTURED_TOOL_PART_BLOCK_SIZE);
      for (let partIndex = index; partIndex < end; partIndex += 1) {
        const part = parts[partIndex];
        if (part !== undefined) block.push(Object.freeze({ slot: partIndex, part }));
      }
      if (block.length > 0) blocks.push(Object.freeze(block));
    }
    const root = buildPartTree(blocks, 0, blocks.length);
    return new PartStore(
      root,
      parts.length,
      root === null ? null : 0,
      root === null ? null : blocks.length - 1,
    );
  }

  append(slot: number, part: StructuredToolPart): PartStore {
    if (this.#root === null || this.lastKey === null) {
      return new PartStore(makePartNode(0, [storedPart(slot, part)], null, null), 1, 0, 0);
    }
    const tail = maxPartNode(this.#root);
    const value = storedPart(slot, part);
    if (tail.block.length < STRUCTURED_TOOL_PART_BLOCK_SIZE) {
      return new PartStore(
        replacePartBlock(this.#root, tail.key, [...tail.block, value]),
        this.count + 1,
        this.firstKey,
        this.lastKey,
      );
    }
    const key = this.lastKey + 1;
    return new PartStore(
      insertPartBlock(this.#root, key, [value]),
      this.count + 1,
      this.firstKey,
      key,
    );
  }

  replace(slot: number, blockKey: number, part: StructuredToolPart): PartStore {
    const node = findPartNode(this.#root, blockKey);
    if (node === null) throw new Error("structured tool part block is missing");
    const index = node.block.findIndex((candidate) => candidate.slot === slot);
    if (index < 0) throw new Error("structured tool part slot is missing");
    const block = node.block.slice();
    block[index] = storedPart(slot, part);
    return new PartStore(
      replacePartBlock(this.#root, blockKey, block),
      this.count,
      this.firstKey,
      this.lastKey,
    );
  }

  removeFirst(): StoreRemoval | null {
    const first = this.#root === null ? null : minPartNode(this.#root);
    const value = first?.block[0];
    return first === null || value === undefined ? null : this.removeSlot(first.key, value.slot);
  }

  removeSecond(): StoreRemoval | null {
    const root = this.#root;
    if (root === null) return null;
    const first = minPartNode(root);
    const value = first.block[1] ?? minPartAfter(root);
    if (value === undefined) return null;
    const key = first.block[1] === undefined ? partBlockKeyFor(value.slot, root) : first.key;
    return key === undefined ? null : this.removeSlot(key, value.slot);
  }

  removeSlot(blockKey: number, slot: number): StoreRemoval | null {
    const node = findPartNode(this.#root, blockKey);
    if (node === null) throw new Error("structured tool part block is missing");
    const index = node.block.findIndex((candidate) => candidate.slot === slot);
    const removed = node.block[index];
    if (index < 0 || removed === undefined) return null;
    const block = [...node.block.slice(0, index), ...node.block.slice(index + 1)];
    let root: PartTreeNode | null;
    let firstKey = this.firstKey;
    let lastKey = this.lastKey;
    if (block.length === 0) {
      root = removePartBlock(this.#root, blockKey);
      if (root === null) {
        firstKey = null;
        lastKey = null;
      } else {
        firstKey = minPartNode(root).key;
        lastKey = maxPartNode(root).key;
      }
    } else {
      root = replacePartBlock(this.#root, blockKey, block);
    }
    return { store: new PartStore(root, this.count - 1, firstKey, lastKey), removed };
  }

  get(slot: number, blockKey: number): StructuredToolPart | undefined {
    return findPartNode(this.#root, blockKey)?.block.find((value) => value.slot === slot)?.part;
  }

  blockKeyForSlot(slot: number): number | undefined {
    return partBlockKeyFor(slot, this.#root);
  }

  at(index: number): StoredPart | undefined {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.count) return undefined;
    return atPartNode(this.#root, index);
  }
}

export function createPartsView(store: PartStore): readonly StructuredToolPart[] {
  const target: StructuredToolPart[] = [];
  target.length = store.count;
  return new Proxy(target, {
    get(current, property, receiver): unknown {
      const index = typeof property === "string" ? arrayIndex(property) : undefined;
      if (index !== undefined) return store.at(index)?.part;
      return Reflect.get(current, property, receiver);
    },
    has(current, property): boolean {
      const index = typeof property === "string" ? arrayIndex(property) : undefined;
      return index === undefined ? Reflect.has(current, property) : index < store.count;
    },
    ownKeys(): Array<string | symbol> {
      return ["length", ...Array.from({ length: store.count }, (_value, index) => String(index))];
    },
    getOwnPropertyDescriptor(current, property): PropertyDescriptor | undefined {
      const existing = Reflect.getOwnPropertyDescriptor(current, property);
      if (existing !== undefined) return existing;
      const index = typeof property === "string" ? arrayIndex(property) : undefined;
      const part = index === undefined ? undefined : store.at(index)?.part;
      return part === undefined
        ? undefined
        : { configurable: true, enumerable: true, value: part, writable: false };
    },
    set(): boolean {
      return false;
    },
    defineProperty(): boolean {
      return false;
    },
    deleteProperty(): boolean {
      return false;
    },
  });
}

function arrayIndex(property: string): number | undefined {
  const index = Number(property);
  return Number.isSafeInteger(index) &&
    index >= 0 &&
    index < 4_294_967_295 &&
    String(index) === property
    ? index
    : undefined;
}

function storedPart(slot: number, part: StructuredToolPart): StoredPart {
  return Object.freeze({ slot, part });
}

function buildPartTree(
  blocks: readonly (readonly StoredPart[])[],
  start: number,
  end: number,
): PartTreeNode | null {
  if (start >= end) return null;
  const middle = start + Math.floor((end - start) / 2);
  const block = blocks[middle];
  if (block === undefined || block.length === 0) return buildPartTree(blocks, middle + 1, end);
  return makePartNode(
    middle,
    block,
    buildPartTree(blocks, start, middle),
    buildPartTree(blocks, middle + 1, end),
  );
}

function makePartNode(
  key: number,
  block: readonly StoredPart[],
  left: PartTreeNode | null,
  right: PartTreeNode | null,
): PartTreeNode {
  const frozenBlock = Object.isFrozen(block) ? block : Object.freeze([...block]);
  return Object.freeze({
    key,
    block: frozenBlock,
    left,
    right,
    height: Math.max(partTreeHeight(left), partTreeHeight(right)) + 1,
    count: partTreeCount(left) + frozenBlock.length + partTreeCount(right),
  });
}

function partTreeHeight(node: PartTreeNode | null): number {
  return node?.height ?? 0;
}
function partTreeCount(node: PartTreeNode | null): number {
  return node?.count ?? 0;
}

function rebalancePart(node: PartTreeNode): PartTreeNode {
  const balance = partTreeHeight(node.left) - partTreeHeight(node.right);
  if (balance > 1 && node.left !== null) {
    return partTreeHeight(node.left.left) < partTreeHeight(node.left.right)
      ? rotatePartRight(makePartNode(node.key, node.block, rotatePartLeft(node.left), node.right))
      : rotatePartRight(node);
  }
  if (balance < -1 && node.right !== null) {
    return partTreeHeight(node.right.right) < partTreeHeight(node.right.left)
      ? rotatePartLeft(makePartNode(node.key, node.block, node.left, rotatePartRight(node.right)))
      : rotatePartLeft(node);
  }
  return node;
}

function rotatePartLeft(node: PartTreeNode): PartTreeNode {
  const right = node.right;
  return right === null
    ? node
    : makePartNode(
        right.key,
        right.block,
        makePartNode(node.key, node.block, node.left, right.left),
        right.right,
      );
}

function rotatePartRight(node: PartTreeNode): PartTreeNode {
  const left = node.left;
  return left === null
    ? node
    : makePartNode(
        left.key,
        left.block,
        left.left,
        makePartNode(node.key, node.block, left.right, node.right),
      );
}

function insertPartBlock(
  root: PartTreeNode | null,
  key: number,
  block: readonly StoredPart[],
): PartTreeNode {
  if (root === null) return makePartNode(key, block, null, null);
  return rebalancePart(
    key < root.key
      ? makePartNode(root.key, root.block, insertPartBlock(root.left, key, block), root.right)
      : makePartNode(root.key, root.block, root.left, insertPartBlock(root.right, key, block)),
  );
}

function replacePartBlock(
  root: PartTreeNode | null,
  key: number,
  block: readonly StoredPart[],
): PartTreeNode {
  if (root === null) throw new Error("structured tool part block is missing");
  if (key === root.key) return makePartNode(key, block, root.left, root.right);
  return rebalancePart(
    key < root.key
      ? makePartNode(root.key, root.block, replacePartBlock(root.left, key, block), root.right)
      : makePartNode(root.key, root.block, root.left, replacePartBlock(root.right, key, block)),
  );
}

function removePartBlock(root: PartTreeNode | null, key: number): PartTreeNode | null {
  if (root === null) throw new Error("structured tool part block is missing");
  if (key < root.key)
    return rebalancePart(
      makePartNode(root.key, root.block, removePartBlock(root.left, key), root.right),
    );
  if (key > root.key)
    return rebalancePart(
      makePartNode(root.key, root.block, root.left, removePartBlock(root.right, key)),
    );
  if (root.left === null) return root.right;
  if (root.right === null) return root.left;
  const successor = minPartNode(root.right);
  return rebalancePart(
    makePartNode(
      successor.key,
      successor.block,
      root.left,
      removePartBlock(root.right, successor.key),
    ),
  );
}

function findPartNode(root: PartTreeNode | null, key: number): PartTreeNode | null {
  let current = root;
  while (current !== null) {
    if (key === current.key) return current;
    current = key < current.key ? current.left : current.right;
  }
  return null;
}

function minPartNode(root: PartTreeNode): PartTreeNode {
  let current = root;
  while (current.left !== null) current = current.left;
  return current;
}
function maxPartNode(root: PartTreeNode): PartTreeNode {
  let current = root;
  while (current.right !== null) current = current.right;
  return current;
}

function minPartAfter(root: PartTreeNode): StoredPart | undefined {
  const first = minPartNode(root);
  if (first.right !== null) return minPartNode(first.right).block[0];
  let successor: PartTreeNode | null = null;
  let current: PartTreeNode | null = root;
  while (current !== null) {
    if (first.key < current.key) {
      successor = current;
      current = current.left;
    } else current = current.right;
  }
  return successor?.block[0];
}

function partBlockKeyFor(slot: number, root: PartTreeNode | null): number | undefined {
  let current = root;
  while (current !== null) {
    const first = current.block[0]?.slot;
    const last = current.block.at(-1)?.slot;
    if (first === undefined || last === undefined) return undefined;
    if (slot < first) current = current.left;
    else if (slot > last) current = current.right;
    else return current.block.some((value) => value.slot === slot) ? current.key : undefined;
  }
  return undefined;
}

function atPartNode(root: PartTreeNode | null, index: number): StoredPart | undefined {
  if (root === null) return undefined;
  const leftCount = partTreeCount(root.left);
  if (index < leftCount) return atPartNode(root.left, index);
  const blockIndex = index - leftCount;
  return blockIndex < root.block.length
    ? root.block[blockIndex]
    : atPartNode(root.right, blockIndex - root.block.length);
}

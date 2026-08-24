import type { AgentStreamEntry } from "./agent-stream.ts";

const AGENT_STREAM_BLOCK_SIZE = 64;

interface StoredEntry {
  readonly slot: number;
  readonly entry: AgentStreamEntry;
}

interface EntryTreeNode {
  readonly key: number;
  readonly block: readonly StoredEntry[];
  readonly left: EntryTreeNode | null;
  readonly right: EntryTreeNode | null;
  readonly height: number;
  readonly count: number;
}

type StoreRemoval = { readonly store: EntryStore; readonly removed: StoredEntry };

export class EntryStore {
  readonly count: number;
  readonly firstKey: number | null;
  readonly lastKey: number | null;
  readonly #root: EntryTreeNode | null;

  private constructor(
    root: EntryTreeNode | null,
    count: number,
    firstKey: number | null,
    lastKey: number | null,
  ) {
    this.#root = root;
    this.count = count;
    this.firstKey = firstKey;
    this.lastKey = lastKey;
  }

  static from(entries: readonly AgentStreamEntry[]): EntryStore {
    const blocks: Array<readonly StoredEntry[]> = [];
    for (let index = 0; index < entries.length; index += AGENT_STREAM_BLOCK_SIZE) {
      const block: StoredEntry[] = [];
      const end = Math.min(entries.length, index + AGENT_STREAM_BLOCK_SIZE);
      for (let entryIndex = index; entryIndex < end; entryIndex += 1) {
        const entry = entries[entryIndex];
        if (entry === undefined) continue;
        block.push(Object.freeze({ slot: entryIndex, entry }));
      }
      if (block.length > 0) blocks.push(Object.freeze(block));
    }
    const root = buildTree(blocks, 0, blocks.length);
    return new EntryStore(root, entries.length, root === null ? null : 0, blocks.length - 1);
  }

  append(slot: number, entry: AgentStreamEntry): EntryStore {
    if (this.#root === null || this.lastKey === null) {
      const root = makeNode(0, [storedEntry(slot, entry)], null, null);
      return new EntryStore(root, 1, 0, 0);
    }
    const tail = maxNode(this.#root);
    const value = storedEntry(slot, entry);
    if (tail.block.length < AGENT_STREAM_BLOCK_SIZE) {
      const block = [...tail.block, value];
      const root = replaceBlock(this.#root, tail.key, block);
      return new EntryStore(root, this.count + 1, this.firstKey, this.lastKey);
    }
    const key = this.lastKey + 1;
    const root = insertBlock(this.#root, key, [value]);
    return new EntryStore(root, this.count + 1, this.firstKey, key);
  }

  replace(slot: number, blockKey: number, entry: AgentStreamEntry): EntryStore {
    const node = findNode(this.#root, blockKey);
    if (node === null) throw new Error("stream entry block is missing");
    const index = node.block.findIndex((candidate) => candidate.slot === slot);
    if (index < 0) throw new Error("stream entry slot is missing");
    const block = node.block.slice();
    block[index] = storedEntry(slot, entry);
    return new EntryStore(
      replaceBlock(this.#root, blockKey, block),
      this.count,
      this.firstKey,
      this.lastKey,
    );
  }

  removeFirst(): StoreRemoval | null {
    const first = this.#root === null ? null : minNode(this.#root);
    const value = first?.block[0];
    if (first === null || value === undefined) return null;
    return this.removeSlot(first.key, value.slot);
  }

  removeSecond(): StoreRemoval | null {
    const first = this.#root === null ? null : minNode(this.#root);
    if (first === null) return null;
    const value = first.block[1] ?? (this.#root === null ? undefined : minNodeAfter(this.#root));
    if (value === undefined) return null;
    const blockKey = first.block[1] === undefined ? blockKeyFor(value.slot, this.#root) : first.key;
    if (blockKey === undefined) return null;
    return this.removeSlot(blockKey, value.slot);
  }

  removeSlot(blockKey: number, slot: number): StoreRemoval | null {
    const node = findNode(this.#root, blockKey);
    if (node === null) throw new Error("stream entry block is missing");
    const index = node.block.findIndex((candidate) => candidate.slot === slot);
    const removed = node.block[index];
    if (index < 0 || removed === undefined) return null;
    const block = [...node.block.slice(0, index), ...node.block.slice(index + 1)];
    let root: EntryTreeNode | null;
    let firstKey = this.firstKey;
    let lastKey = this.lastKey;
    if (block.length === 0) {
      root = removeBlock(this.#root, blockKey);
      if (root === null) {
        firstKey = null;
        lastKey = null;
      } else {
        firstKey = minNode(root).key;
        lastKey = maxNode(root).key;
      }
    } else {
      root = replaceBlock(this.#root, blockKey, block);
    }
    return {
      store: new EntryStore(root, this.count - 1, firstKey, lastKey),
      removed,
    };
  }

  get(slot: number, blockKey: number): AgentStreamEntry | undefined {
    const node = findNode(this.#root, blockKey);
    return node?.block.find((candidate) => candidate.slot === slot)?.entry;
  }

  blockKeyForSlot(slot: number): number | undefined {
    return blockKeyFor(slot, this.#root);
  }

  at(index: number): StoredEntry | undefined {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.count) return undefined;
    return atNode(this.#root, index);
  }

  reverseFind(predicate: (entry: AgentStreamEntry) => boolean): StoredEntry | undefined {
    return reverseFindNode(this.#root, predicate);
  }
}

function storedEntry(slot: number, entry: AgentStreamEntry): StoredEntry {
  return Object.freeze({ slot, entry });
}

function buildTree(
  blocks: readonly (readonly StoredEntry[])[],
  start: number,
  end: number,
): EntryTreeNode | null {
  if (start >= end) return null;
  const middle = start + Math.floor((end - start) / 2);
  const block = blocks[middle];
  if (block === undefined || block.length === 0) return buildTree(blocks, middle + 1, end);
  return makeNode(
    middle,
    block,
    buildTree(blocks, start, middle),
    buildTree(blocks, middle + 1, end),
  );
}

function makeNode(
  key: number,
  block: readonly StoredEntry[],
  left: EntryTreeNode | null,
  right: EntryTreeNode | null,
): EntryTreeNode {
  const frozenBlock = Object.isFrozen(block) ? block : Object.freeze([...block]);
  return Object.freeze({
    key,
    block: frozenBlock,
    left,
    right,
    height: Math.max(treeHeight(left), treeHeight(right)) + 1,
    count: treeCount(left) + frozenBlock.length + treeCount(right),
  });
}

function treeHeight(node: EntryTreeNode | null): number {
  return node?.height ?? 0;
}

function treeCount(node: EntryTreeNode | null): number {
  return node?.count ?? 0;
}

function balanceFactor(node: EntryTreeNode | null): number {
  return node === null ? 0 : treeHeight(node.left) - treeHeight(node.right);
}

function rebalance(node: EntryTreeNode): EntryTreeNode {
  const balance = balanceFactor(node);
  if (balance > 1) {
    const left = node.left;
    if (left === null) return node;
    if (balanceFactor(left) < 0) {
      const rotatedLeft = rotateLeft(left);
      return rotateRight(makeNode(node.key, node.block, rotatedLeft, node.right));
    }
    return rotateRight(node);
  }
  if (balance < -1) {
    const right = node.right;
    if (right === null) return node;
    if (balanceFactor(right) > 0) {
      const rotatedRight = rotateRight(right);
      return rotateLeft(makeNode(node.key, node.block, node.left, rotatedRight));
    }
    return rotateLeft(node);
  }
  return node;
}

function rotateLeft(node: EntryTreeNode): EntryTreeNode {
  const right = node.right;
  if (right === null) return node;
  return makeNode(
    right.key,
    right.block,
    makeNode(node.key, node.block, node.left, right.left),
    right.right,
  );
}

function rotateRight(node: EntryTreeNode): EntryTreeNode {
  const left = node.left;
  if (left === null) return node;
  return makeNode(
    left.key,
    left.block,
    left.left,
    makeNode(node.key, node.block, left.right, node.right),
  );
}

function insertBlock(
  root: EntryTreeNode | null,
  key: number,
  block: readonly StoredEntry[],
): EntryTreeNode {
  if (root === null) return makeNode(key, block, null, null);
  if (key === root.key) throw new Error("duplicate stream entry block");
  if (key < root.key) {
    return rebalance(
      makeNode(root.key, root.block, insertBlock(root.left, key, block), root.right),
    );
  }
  return rebalance(makeNode(root.key, root.block, root.left, insertBlock(root.right, key, block)));
}

function replaceBlock(
  root: EntryTreeNode | null,
  key: number,
  block: readonly StoredEntry[],
): EntryTreeNode {
  if (root === null) throw new Error("stream entry block is missing");
  if (key === root.key) return makeNode(key, block, root.left, root.right);
  if (key < root.key) {
    return rebalance(
      makeNode(root.key, root.block, replaceBlock(root.left, key, block), root.right),
    );
  }
  return rebalance(makeNode(root.key, root.block, root.left, replaceBlock(root.right, key, block)));
}

function removeBlock(root: EntryTreeNode | null, key: number): EntryTreeNode | null {
  if (root === null) throw new Error("stream entry block is missing");
  if (key < root.key) {
    return rebalance(makeNode(root.key, root.block, removeBlock(root.left, key), root.right));
  }
  if (key > root.key) {
    return rebalance(makeNode(root.key, root.block, root.left, removeBlock(root.right, key)));
  }
  if (root.left === null) return root.right;
  if (root.right === null) return root.left;
  const successor = minNode(root.right);
  return rebalance(
    makeNode(successor.key, successor.block, root.left, removeBlock(root.right, successor.key)),
  );
}

function findNode(root: EntryTreeNode | null, key: number): EntryTreeNode | null {
  let current = root;
  while (current !== null) {
    if (key === current.key) return current;
    current = key < current.key ? current.left : current.right;
  }
  return null;
}

function minNode(root: EntryTreeNode): EntryTreeNode {
  let current = root;
  while (current.left !== null) current = current.left;
  return current;
}

function maxNode(root: EntryTreeNode): EntryTreeNode {
  let current = root;
  while (current.right !== null) current = current.right;
  return current;
}

function minNodeAfter(root: EntryTreeNode): StoredEntry | undefined {
  const first = minNode(root);
  if (first.right !== null) return minNode(first.right).block[0];
  let successor: EntryTreeNode | null = null;
  let current: EntryTreeNode | null = root;
  while (current !== null) {
    if (first.key < current.key) {
      successor = current;
      current = current.left;
    } else {
      current = current.right;
    }
  }
  return successor?.block[0];
}

function blockKeyFor(slot: number, root: EntryTreeNode | null): number | undefined {
  let current = root;
  while (current !== null) {
    const first = current.block[0]?.slot;
    const last = current.block.at(-1)?.slot;
    if (first === undefined || last === undefined) return undefined;
    if (slot < first) {
      current = current.left;
    } else if (slot > last) {
      current = current.right;
    } else {
      return current.block.some((entry) => entry.slot === slot) ? current.key : undefined;
    }
  }
  return undefined;
}

function atNode(root: EntryTreeNode | null, index: number): StoredEntry | undefined {
  if (root === null) return undefined;
  const leftCount = treeCount(root.left);
  if (index < leftCount) return atNode(root.left, index);
  const blockIndex = index - leftCount;
  if (blockIndex < root.block.length) return root.block[blockIndex];
  return atNode(root.right, blockIndex - root.block.length);
}

function reverseFindNode(
  root: EntryTreeNode | null,
  predicate: (entry: AgentStreamEntry) => boolean,
): StoredEntry | undefined {
  if (root === null) return undefined;
  const right = reverseFindNode(root.right, predicate);
  if (right !== undefined) return right;
  for (let index = root.block.length - 1; index >= 0; index -= 1) {
    const value = root.block[index];
    if (value !== undefined && predicate(value.entry)) return value;
  }
  return reverseFindNode(root.left, predicate);
}

export function createEntriesView(store: EntryStore): readonly AgentStreamEntry[] {
  const target: AgentStreamEntry[] = [];
  target.length = store.count;
  return new Proxy(target, {
    get(current, property, receiver): unknown {
      const index = typeof property === "string" ? arrayIndex(property) : undefined;
      if (index !== undefined) return store.at(index)?.entry;
      return Reflect.get(current, property, receiver);
    },
    has(current, property): boolean {
      const index = typeof property === "string" ? arrayIndex(property) : undefined;
      if (index !== undefined) return index < store.count;
      return Reflect.has(current, property);
    },
    ownKeys(): Array<string | symbol> {
      if (!Reflect.isExtensible(target)) return Reflect.ownKeys(target);
      return ["length", ...Array.from({ length: store.count }, (_value, index) => String(index))];
    },
    getOwnPropertyDescriptor(current, property): PropertyDescriptor | undefined {
      const existing = Reflect.getOwnPropertyDescriptor(current, property);
      if (existing !== undefined) return existing;
      const index = typeof property === "string" ? arrayIndex(property) : undefined;
      if (index !== undefined && index < store.count) {
        const entry = store.at(index)?.entry;
        if (entry === undefined) return undefined;
        return {
          configurable: true,
          enumerable: true,
          value: entry,
          writable: false,
        };
      }
      return undefined;
    },
    set(): boolean {
      return false;
    },
    defineProperty(current, property, descriptor): boolean {
      if (!Reflect.isExtensible(target)) {
        return Reflect.defineProperty(current, property, descriptor);
      }
      return false;
    },
    deleteProperty(current, property): boolean {
      if (!Reflect.isExtensible(current)) return Reflect.deleteProperty(current, property);
      return false;
    },
    preventExtensions(current): boolean {
      for (let index = 0; index < store.count; index += 1) {
        const property = String(index);
        const entry = store.at(index)?.entry;
        if (entry === undefined) continue;
        Reflect.defineProperty(current, property, {
          configurable: true,
          enumerable: true,
          value: entry,
          writable: true,
        });
      }
      return Reflect.preventExtensions(current);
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

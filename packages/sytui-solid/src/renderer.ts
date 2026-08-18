import { createRenderer, type Renderer, type RendererOptions } from "solid-js/universal";
import { createElement, type UIElement, type UIElementKind, type UIPropValue } from "@sytui/jsx";

const MAX_CHILDREN = 65_536;
const MAX_PROPS = 256;
const MAX_DEPTH = 32;
const MAX_TEXT = 65_536;

export interface SolidHostElement {
  readonly kind: "element";
  readonly type: string;
  readonly props: Map<string, UIPropValue>;
  readonly callbacks: Map<string, unknown>;
  readonly children: SolidHostNode[];
  parent: SolidHostElement | null;
  key: string | null;
}

export interface SolidHostText {
  readonly kind: "text";
  text: string;
  parent: SolidHostElement | null;
}

export type SolidHostNode = SolidHostElement | SolidHostText;

export interface SolidHostRenderer {
  readonly renderer: Renderer<SolidHostNode>;
  readonly createRoot: () => SolidHostElement;
  readonly toElement: (root: SolidHostElement) => UIElement;
  readonly clear: (root: SolidHostElement) => void;
}

export function createSolidHostRenderer(onMutation: () => void): SolidHostRenderer {
  const options: RendererOptions<SolidHostNode> = {
    createElement(type) {
      if (type.length === 0 || type.length > 256) {
        throw new SolidHostError("element type is outside the supported length");
      }
      return {
        kind: "element",
        type,
        props: new Map<string, UIPropValue>(),
        callbacks: new Map<string, unknown>(),
        children: [],
        parent: null,
        key: null,
      };
    },
    createTextNode(value) {
      if (value.length > MAX_TEXT) throw new SolidHostError("text exceeds the adapter limit");
      return { kind: "text", text: value, parent: null };
    },
    replaceText(textNode, value) {
      if (textNode.kind !== "text") throw new SolidHostError("text update targeted an element");
      if (value.length > MAX_TEXT) throw new SolidHostError("text exceeds the adapter limit");
      textNode.text = value;
      onMutation();
    },
    isTextNode(node) {
      return node.kind === "text";
    },
    setProperty<T>(node: SolidHostNode, name: string, value: T, _previous?: T) {
      if (node.kind !== "element") throw new SolidHostError("property update targeted a text node");
      setProperty(node, name, value, onMutation);
    },
    insertNode(parent, node, anchor: SolidHostNode | null | undefined) {
      if (parent.kind !== "element") throw new SolidHostError("insert parent is not an element");
      if (anchor !== undefined && anchor !== null && anchor.parent !== parent) {
        throw new SolidHostError("insert anchor is not owned by its parent");
      }
      detach(node);
      const index =
        anchor === undefined || anchor === null
          ? parent.children.length
          : parent.children.indexOf(anchor);
      if (index < 0) throw new SolidHostError("insert anchor is not owned by its parent");
      if (parent.children.length >= MAX_CHILDREN) {
        throw new SolidHostError("child count exceeds the adapter limit");
      }
      parent.children.splice(index, 0, node);
      node.parent = parent;
      onMutation();
    },
    removeNode(parent, node) {
      if (parent.kind !== "element") throw new SolidHostError("remove parent is not an element");
      if (node.parent !== parent) return;
      const index = parent.children.indexOf(node);
      if (index >= 0) parent.children.splice(index, 1);
      node.parent = null;
      onMutation();
    },
    getParentNode(node) {
      return node.parent ?? undefined;
    },
    getFirstChild(node) {
      return node.kind === "element" ? node.children[0] : undefined;
    },
    getNextSibling(node) {
      const parent = node.parent;
      if (parent === null) return undefined;
      const index = parent.children.indexOf(node);
      return index < 0 ? undefined : parent.children[index + 1];
    },
  };
  const renderer = createRenderer(options);
  return Object.freeze({
    renderer,
    createRoot,
    toElement: rootToElement,
    clear: clearRoot,
  });
}

function setProperty(
  node: SolidHostElement,
  name: string,
  value: unknown,
  onMutation: () => void,
): void {
  if (name === "children") return;
  if (name === "key") {
    node.key = keyValue(value);
    return;
  }
  if (name.startsWith("on")) {
    if (value === null || value === undefined) node.callbacks.delete(name);
    else if (typeof value === "function") node.callbacks.set(name, value);
    else throw new SolidHostError(`callback property ${name} is not callable`);
    onMutation();
    return;
  }
  if (value === undefined) {
    node.props.delete(name);
    onMutation();
    return;
  }
  if (!isUIPropValue(value))
    throw new SolidHostError(`property ${name} is not a bounded terminal value`);
  if (node.props.size >= MAX_PROPS && !node.props.has(name)) {
    throw new SolidHostError("property count exceeds the adapter limit");
  }
  node.props.set(name, value);
  onMutation();
}

function createRoot(): SolidHostElement {
  return {
    kind: "element",
    type: "root",
    props: new Map<string, UIPropValue>(),
    callbacks: new Map<string, unknown>(),
    children: [],
    parent: null,
    key: null,
  };
}

function clearRoot(root: SolidHostElement): void {
  for (const child of root.children) child.parent = null;
  root.children.length = 0;
}

function detach(node: SolidHostNode): void {
  const parent = node.parent;
  if (parent === null) return;
  const index = parent.children.indexOf(node);
  if (index >= 0) parent.children.splice(index, 1);
  node.parent = null;
}

function rootToElement(root: SolidHostElement): UIElement {
  const children = root.children.flatMap((child) => {
    const element = nodeToElement(child, 0);
    return element === null ? [] : [element];
  });
  if (children.length === 1) {
    const first = children[0];
    if (first !== undefined) return first;
  }
  return createElement("fragment", {}, children);
}

function nodeToElement(node: SolidHostNode, depth: number): UIElement | null {
  if (node.kind === "text") return createElement("text", { text: node.text });
  if (depth >= MAX_DEPTH) throw new SolidHostError("host tree depth exceeds the adapter limit");
  if (!isTerminalKind(node.type))
    throw new SolidHostError(`unsupported Solid host element ${node.type}`);
  const props: { [key: string]: UIPropValue } = {};
  for (const [key, value] of node.props) props[key] = value;
  const children = node.children.flatMap((child) => {
    const element = nodeToElement(child, depth + 1);
    return element === null ? [] : [element];
  });
  return createElement(node.type, props, children, node.key);
}

function isTerminalKind(value: string): value is UIElementKind {
  return (
    value === "custom-surface" ||
    value === "input" ||
    value === "overlay" ||
    value === "portal" ||
    value === "scroll-area" ||
    value === "text" ||
    value === "view"
  );
}

function keyValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") {
    throw new SolidHostError("Solid keys must be bounded strings, numbers, or bigints");
  }
  const normalized = String(value);
  if (normalized.length > 256) throw new SolidHostError("Solid keys exceed the adapter limit");
  return normalized;
}

function isUIPropValue(value: unknown, depth = 0): value is UIPropValue {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "bigint" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return true;
  }
  if (depth >= MAX_DEPTH || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.length <= MAX_CHILDREN && value.every((item) => isUIPropValue(item, depth + 1));
  }
  const entries = Object.entries(value);
  return (
    entries.length <= MAX_PROPS &&
    entries.every(([key, item]) => key.length <= 256 && isUIPropValue(item, depth + 1))
  );
}

class SolidHostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SolidHostError";
  }
}

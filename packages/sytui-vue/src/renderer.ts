import { createRenderer, type Renderer } from "@vue/runtime-core";
import { createElement, type UIElement, type UIElementKind, type UIPropValue } from "@sytui/jsx";

const MAX_CHILDREN = 65_536;
const MAX_PROPS = 256;
const MAX_DEPTH = 32;

export interface VueHostElement {
  readonly kind: "element";
  readonly type: string;
  readonly props: Map<string, UIPropValue>;
  readonly callbacks: Map<string, unknown>;
  readonly children: VueHostNode[];
  parent: VueHostElement | null;
  key: string | null;
}

interface VueHostText {
  readonly kind: "text";
  text: string;
  parent: VueHostElement | null;
}

interface VueHostComment {
  readonly kind: "comment";
  readonly text: string;
  parent: VueHostElement | null;
}

export type VueHostNode = VueHostElement | VueHostText | VueHostComment;

export interface VueHostRenderer {
  readonly createApp: Renderer<VueHostElement>["createApp"];
  readonly createRoot: () => VueHostElement;
  readonly toElement: (root: VueHostElement) => UIElement;
  readonly clear: (root: VueHostElement) => void;
}

export function createVueHostRenderer(onMutation: () => void): VueHostRenderer {
  const renderer = createRenderer<VueHostNode, VueHostElement>({
    patchProp(element, key, _previous, next) {
      if (key === "key") return;
      if (key.startsWith("on")) {
        if (element.callbacks.size >= MAX_PROPS && !element.callbacks.has(key)) {
          throw new HostRendererError("callback count exceeds the adapter limit");
        }
        if (next === null || next === undefined) element.callbacks.delete(key);
        else if (typeof next === "function") element.callbacks.set(key, next);
        else throw new HostRendererError(`callback property ${key} is not callable`);
        return;
      }
      if (next === undefined) element.props.delete(key);
      else if (isUIPropValue(next)) {
        if (element.props.size >= MAX_PROPS && !element.props.has(key)) {
          throw new HostRendererError("property count exceeds the adapter limit");
        }
        element.props.set(key, next);
      } else throw new HostRendererError(`property ${key} is not a bounded terminal value`);
      onMutation();
    },
    insert(node, parent, anchor) {
      detach(node);
      const index =
        anchor === null || anchor === undefined
          ? parent.children.length
          : parent.children.indexOf(anchor);
      if (index < 0) throw new HostRendererError("insert anchor is not owned by its parent");
      if (parent.children.length >= MAX_CHILDREN) {
        throw new HostRendererError("child count exceeds the adapter limit");
      }
      parent.children.splice(index, 0, node);
      node.parent = parent;
      onMutation();
    },
    remove(node) {
      detach(node);
      clearNode(node);
      onMutation();
    },
    createElement(type, _namespace, _isCustomizedBuiltIn, vnodeProps) {
      return {
        kind: "element",
        type,
        props: new Map<string, UIPropValue>(),
        callbacks: new Map<string, unknown>(),
        children: [],
        parent: null,
        key: keyFromVNodeProps(vnodeProps),
      };
    },
    createText(text) {
      return { kind: "text", text, parent: null };
    },
    createComment(text) {
      return { kind: "comment", text, parent: null };
    },
    setText(node, text) {
      if (node.kind !== "text") throw new HostRendererError("text update targeted a non-text node");
      node.text = text;
      onMutation();
    },
    setElementText(element, text) {
      for (const child of element.children) child.parent = null;
      element.children.length = 0;
      if (text !== "") {
        const node: VueHostText = { kind: "text", text, parent: element };
        element.children.push(node);
      }
      onMutation();
    },
    parentNode(node) {
      return node.parent;
    },
    nextSibling(node) {
      const parent = node.parent;
      if (parent === null) return null;
      const index = parent.children.indexOf(node);
      return index < 0 ? null : (parent.children[index + 1] ?? null);
    },
  });

  return Object.freeze({
    createApp: renderer.createApp,
    createRoot: () => createRoot(),
    toElement: rootToElement,
    clear: clearRoot,
  });
}

function createRoot(): VueHostElement {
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

function detach(node: VueHostNode): void {
  const parent = node.parent;
  if (parent === null) return;
  const index = parent.children.indexOf(node);
  if (index >= 0) parent.children.splice(index, 1);
  node.parent = null;
}

function clearRoot(root: VueHostElement): void {
  clearNode(root);
}

function clearNode(node: VueHostNode): void {
  node.parent = null;
  if (node.kind !== "element") return;
  for (const child of node.children) clearNode(child);
  node.children.length = 0;
  node.props.clear();
  node.callbacks.clear();
}

function rootToElement(root: VueHostElement): UIElement {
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

function nodeToElement(node: VueHostNode, depth: number): UIElement | null {
  if (node.kind === "comment") return null;
  if (node.kind === "text") return createElement("text", { text: node.text });
  if (depth >= MAX_DEPTH) throw new HostRendererError("host tree depth exceeds the adapter limit");
  if (!isTerminalKind(node.type)) {
    throw new HostRendererError(`unsupported Vue host element ${node.type}`);
  }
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

function keyFromVNodeProps(value: unknown): string | null {
  if (!isUnknownRecord(value)) return null;
  const key = value.key;
  if (key === null || key === undefined) return null;
  if (typeof key === "string" || typeof key === "number" || typeof key === "bigint") {
    const normalized = String(key);
    if (normalized.length <= 256) return normalized;
  }
  throw new HostRendererError("Vue keys must be bounded strings, numbers, or bigints");
}

function isUnknownRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

class HostRendererError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostRendererError";
  }
}

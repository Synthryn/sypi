import { createContext, type ReactNode } from "react";
import ReactReconciler from "react-reconciler";
import { ConcurrentRoot, DefaultEventPriority } from "react-reconciler/constants.js";
import { createElement, type UIElement, type UIElementKind, type UIPropValue } from "@sytui/jsx";

const MAX_CHILDREN = 65_536;
const MAX_DEPTH = 32;
const MAX_PROPS = 256;
const MAX_STRING_LENGTH = 1_048_576;

export type ReactPrimitiveType = Exclude<UIElementKind, "fragment">;
type ReactHostProps = Readonly<Record<string, unknown>>;

interface ReactHostRoot {
  readonly kind: "root";
  readonly children: ReactHostNode[];
  readonly onCommit: () => void;
}

interface ReactHostElement {
  readonly kind: "element";
  readonly type: ReactPrimitiveType;
  readonly props: Map<string, UIPropValue>;
  readonly callbacks: Map<string, (...args: readonly unknown[]) => unknown>;
  readonly children: ReactHostNode[];
  parent: ReactHostParent | null;
  hidden: boolean;
}

interface ReactHostText {
  readonly kind: "text";
  text: string;
  parent: ReactHostParent | null;
  hidden: boolean;
}

type ReactHostNode = ReactHostElement | ReactHostText;
type ReactHostParent = ReactHostElement | ReactHostRoot;

export interface ReactPrimitiveHandle {
  readonly kind: ReactPrimitiveType | "text";
  readonly id: string | null;
}

export interface ReactHostRootController {
  render(element: ReactNode): void;
  flush(): void;
  flushSync(action: () => void): void;
  unmount(): void;
  toElement(): UIElement;
  clear(): void;
}

type HostConfig = ReactReconciler.HostConfig<
  string,
  ReactHostProps,
  ReactHostRoot,
  ReactHostElement,
  ReactHostText,
  never,
  never,
  never,
  ReactPrimitiveHandle,
  ReactHostContext,
  never,
  ReturnType<typeof setTimeout>,
  null,
  null
>;

interface ReactHostContext {
  readonly renderer: "sytui";
}

const HOST_CONTEXT: ReactHostContext = Object.freeze({ renderer: "sytui" });
let currentUpdatePriority = DefaultEventPriority;
const hostTransitionContextCandidate: unknown = createContext<null>(null);
if (!isReactContext<null>(hostTransitionContextCandidate))
  throw new Error("react host transition context is unavailable");
const hostTransitionContext = hostTransitionContextCandidate;

const hostConfig: HostConfig = {
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  isPrimaryRenderer: false,
  warnsIfNotActing: false,
  supportsMicrotasks: true,
  noTimeout: null,
  NotPendingTransition: null,
  HostTransitionContext: hostTransitionContext,

  createInstance(type, props) {
    if (!isPrimitiveType(type)) throw new ReactHostError(`unsupported React host element ${type}`);
    return createHostElement(type, props);
  },
  createTextInstance(text) {
    validateText(text);
    return { kind: "text", text, parent: null, hidden: false };
  },
  appendInitialChild(parent, child) {
    appendNode(parent, child);
  },
  finalizeInitialChildren() {
    return false;
  },
  shouldSetTextContent() {
    return false;
  },
  getRootHostContext() {
    return HOST_CONTEXT;
  },
  getChildHostContext(parent) {
    return parent;
  },
  getPublicInstance(instance) {
    return publicHandle(instance);
  },
  prepareForCommit() {
    return null;
  },
  resetAfterCommit(container) {
    container.onCommit();
  },
  preparePortalMount() {
    return undefined;
  },
  scheduleTimeout(fn, delay) {
    return setTimeout(fn, delay);
  },
  cancelTimeout(id) {
    clearTimeout(id);
  },
  scheduleMicrotask(fn) {
    queueMicrotask(fn);
  },
  getInstanceFromNode(_node: unknown) {
    return null;
  },
  beforeActiveInstanceBlur() {
    return undefined;
  },
  afterActiveInstanceBlur() {
    return undefined;
  },
  prepareScopeUpdate(_scope: unknown, _instance: unknown) {
    return undefined;
  },
  getInstanceFromScope(_scope: unknown) {
    return null;
  },
  detachDeletedInstance(node) {
    detach(node);
  },
  appendChild(parent, child) {
    appendNode(parent, child);
  },
  appendChildToContainer(container, child) {
    appendNode(container, child);
  },
  insertBefore(parent, child, beforeChild) {
    insertNode(parent, child, beforeChild);
  },
  insertInContainerBefore(container, child, beforeChild) {
    insertNode(container, child, beforeChild);
  },
  removeChild(parent, child) {
    removeNode(parent, child);
  },
  removeChildFromContainer(container, child) {
    removeNode(container, child);
  },
  resetTextContent(instance) {
    clearChildren(instance);
  },
  commitTextUpdate(instance, _previous, next) {
    validateText(next);
    instance.text = next;
  },
  commitUpdate(instance, type, _previous, next) {
    if (instance.type !== type) throw new ReactHostError("host element type changed in place");
    replaceProps(instance, next);
  },
  hideInstance(instance) {
    instance.hidden = true;
  },
  hideTextInstance(instance) {
    instance.hidden = true;
  },
  unhideInstance(instance) {
    instance.hidden = false;
  },
  unhideTextInstance(instance, text) {
    validateText(text);
    instance.text = text;
    instance.hidden = false;
  },
  clearContainer(container) {
    clearChildren(container);
  },
  setCurrentUpdatePriority(priority) {
    currentUpdatePriority = priority;
  },
  getCurrentUpdatePriority() {
    return currentUpdatePriority;
  },
  resolveUpdatePriority() {
    return currentUpdatePriority;
  },
  resetFormInstance(_form: never) {
    return undefined;
  },
  requestPostPaintCallback(callback) {
    queueMicrotask(() => callback(-1));
  },
  shouldAttemptEagerTransition() {
    return false;
  },
  trackSchedulerEvent() {
    return undefined;
  },
  resolveEventType() {
    return null;
  },
  resolveEventTimeStamp() {
    return -1;
  },
  maySuspendCommit() {
    return false;
  },
  preloadInstance() {
    return false;
  },
  startSuspendingCommit() {
    return undefined;
  },
  suspendInstance() {
    return undefined;
  },
  waitForCommitToBeReady() {
    return null;
  },
};

const reconciler = ReactReconciler(hostConfig);

export function createReactHostRoot(
  onCommit: () => void,
  onError: (error: Error) => void,
): ReactHostRootController {
  const container: ReactHostRoot = { kind: "root", children: [], onCommit };
  const rootCandidate: unknown = reconciler.createContainer(
    container,
    ConcurrentRoot,
    null,
    false,
    null,
    "sytui-react-",
    onError,
    onError,
    onError,
    () => undefined,
  );
  if (!isOpaqueRoot(rootCandidate)) throw new Error("react host root is unavailable");
  const root = rootCandidate;

  return Object.freeze({
    render(element: ReactNode): void {
      reconciler.updateContainerSync(element, root, null);
      reconciler.flushSyncWork();
      reconciler.flushPassiveEffects();
      reconciler.flushSyncWork();
    },
    flush(): void {
      reconciler.flushSyncWork();
      reconciler.flushPassiveEffects();
      reconciler.flushSyncWork();
    },
    flushSync(action: () => void): void {
      reconciler.flushSyncFromReconciler(action);
      reconciler.flushSyncWork();
      reconciler.flushPassiveEffects();
      reconciler.flushSyncWork();
    },
    unmount(): void {
      reconciler.updateContainerSync(null, root, null);
      reconciler.flushSyncWork();
      reconciler.flushPassiveEffects();
    },
    toElement(): UIElement {
      return rootToElement(container);
    },
    clear(): void {
      clearChildren(container);
    },
  });
}

function createHostElement(type: ReactPrimitiveType, props: ReactHostProps): ReactHostElement {
  const element: ReactHostElement = {
    kind: "element",
    type,
    props: new Map<string, UIPropValue>(),
    callbacks: new Map<string, (...args: readonly unknown[]) => unknown>(),
    children: [],
    parent: null,
    hidden: false,
  };
  replaceProps(element, props);
  return element;
}

function replaceProps(element: ReactHostElement, props: ReactHostProps): void {
  const entries = Object.entries(props);
  if (entries.length > MAX_PROPS + 3) {
    throw new ReactHostError("property count exceeds the adapter limit");
  }
  const nextProps = new Map<string, UIPropValue>();
  const nextCallbacks = new Map<string, (...args: readonly unknown[]) => unknown>();
  for (const [key, value] of entries) {
    if (key === "children" || key === "key" || key === "ref") continue;
    if (key.startsWith("on")) {
      if (!isCallback(value)) {
        throw new ReactHostError(`callback property ${key} is not callable`);
      }
      nextCallbacks.set(key, value);
      continue;
    }
    if (key.length > 256) throw new ReactHostError("property name exceeds the adapter limit");
    nextProps.set(key, clonePropValue(value, 0));
  }
  if (nextProps.size > MAX_PROPS || nextCallbacks.size > MAX_PROPS) {
    throw new ReactHostError("property count exceeds the adapter limit");
  }
  element.props.clear();
  element.callbacks.clear();
  for (const [key, value] of nextProps) element.props.set(key, value);
  for (const [key, value] of nextCallbacks) element.callbacks.set(key, value);
}

function clonePropValue(value: unknown, depth: number): UIPropValue {
  if (value === null || typeof value === "boolean" || typeof value === "bigint") return value;
  if (typeof value === "string") {
    validateText(value);
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ReactHostError("numeric properties must be finite");
    return value;
  }
  if (depth >= MAX_DEPTH || typeof value !== "object") {
    throw new ReactHostError("property is not a bounded terminal value");
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_CHILDREN) throw new ReactHostError("array property exceeds the limit");
    return Object.freeze(value.map((item) => clonePropValue(item, depth + 1)));
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new ReactHostError("property objects must use a plain prototype");
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_PROPS) throw new ReactHostError("object property exceeds the limit");
  const result: Record<string, UIPropValue> = {};
  for (const [key, item] of entries) {
    if (key.length > 256) throw new ReactHostError("nested property name exceeds the limit");
    result[key] = clonePropValue(item, depth + 1);
  }
  return Object.freeze(result);
}

function isCallback(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === "function";
}

function isOpaqueRoot(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

function isReactContext<T>(value: unknown): value is ReactReconciler.ReactContext<T> {
  return (
    value !== null &&
    typeof value === "object" &&
    "$$typeof" in value &&
    "Consumer" in value &&
    "Provider" in value &&
    "_currentValue" in value &&
    "_currentValue2" in value &&
    "_threadCount" in value
  );
}

function appendNode(parent: ReactHostParent, child: ReactHostNode): void {
  if (child.parent !== parent && parent.children.length >= MAX_CHILDREN) {
    throw new ReactHostError("child count exceeds the adapter limit");
  }
  detach(child);
  parent.children.push(child);
  child.parent = parent;
}

function insertNode(
  parent: ReactHostParent,
  child: ReactHostNode,
  beforeChild: ReactHostNode,
): void {
  if (child === beforeChild) return;
  if (beforeChild.parent !== parent) {
    throw new ReactHostError("insert anchor is not owned by its parent");
  }
  if (child.parent !== parent && parent.children.length >= MAX_CHILDREN) {
    throw new ReactHostError("child count exceeds the adapter limit");
  }
  detach(child);
  const index = parent.children.indexOf(beforeChild);
  if (index < 0) throw new ReactHostError("insert anchor is not owned by its parent");
  parent.children.splice(index, 0, child);
  child.parent = parent;
}

function removeNode(parent: ReactHostParent, child: ReactHostNode): void {
  const index = parent.children.indexOf(child);
  if (index < 0) throw new ReactHostError("removed child is not owned by its parent");
  parent.children.splice(index, 1);
  child.parent = null;
}

function detach(node: ReactHostNode): void {
  const parent = node.parent;
  if (parent === null) return;
  const index = parent.children.indexOf(node);
  if (index >= 0) parent.children.splice(index, 1);
  node.parent = null;
}

function clearChildren(parent: ReactHostParent): void {
  for (const child of parent.children) child.parent = null;
  parent.children.length = 0;
}

function rootToElement(root: ReactHostRoot): UIElement {
  const children = root.children.flatMap((child) => {
    const element = nodeToElement(child, 0);
    return element === null ? [] : [element];
  });
  if (children.length === 1) {
    const child = children[0];
    if (child !== undefined) return child;
  }
  return createElement("fragment", {}, children);
}

function nodeToElement(node: ReactHostNode, depth: number): UIElement | null {
  if (node.hidden) return null;
  if (node.kind === "text") return createElement("text", { text: node.text });
  if (depth >= MAX_DEPTH) throw new ReactHostError("host tree depth exceeds the adapter limit");
  const props: Record<string, UIPropValue> = {};
  for (const [key, value] of node.props) props[key] = value;
  const children = node.children.flatMap((child) => {
    const element = nodeToElement(child, depth + 1);
    return element === null ? [] : [element];
  });
  return createElement(node.type, props, children);
}

function publicHandle(node: ReactHostNode): ReactPrimitiveHandle {
  if (node.kind === "text") return Object.freeze({ kind: "text", id: null });
  const id = node.props.get("id");
  const normalized =
    typeof id === "string" || typeof id === "number" || typeof id === "bigint" ? String(id) : null;
  return Object.freeze({ kind: node.type, id: normalized });
}

function validateText(value: string): void {
  if (value.length > MAX_STRING_LENGTH) throw new ReactHostError("text exceeds the adapter limit");
}

function isPrimitiveType(value: string): value is ReactPrimitiveType {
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

class ReactHostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReactHostError";
  }
}

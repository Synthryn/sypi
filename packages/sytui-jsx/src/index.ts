const MAX_CHILDREN = 65_536;
const MAX_PROPS = 256;
const MAX_PROP_DEPTH = 32;
const MAX_MOUNT_REQUESTS = 1_024;
const MAX_MOUNT_LISTENERS = 4_096;

export type UIKey = string | number | bigint;

export type UILength =
  | Readonly<{ readonly kind: "auto" }>
  | Readonly<{ readonly kind: "cells"; readonly value: number }>
  | Readonly<{ readonly kind: "percent"; readonly basisPoints: number }>
  | Readonly<{ readonly kind: "fraction"; readonly weight: number }>;

export interface UILayoutStyle {
  readonly direction?: "column" | "row";
  readonly width?: UILength;
  readonly height?: UILength;
  readonly gap?: number;
  readonly padding?: number;
  readonly overflow?: "clip" | "scroll" | "visible";
}

export interface UIPaintStyle {
  readonly foreground?: string;
  readonly background?: string;
  readonly emphasis?: readonly ("bold" | "dim" | "inverse" | "italic" | "underline")[];
}

export interface UIInteractionStyle {
  readonly disabled?: boolean;
  readonly focusable?: boolean;
  readonly pointerEvents?: "auto" | "none";
}

export interface UIStyle {
  readonly layout?: UILayoutStyle;
  readonly paint?: UIPaintStyle;
  readonly interaction?: UIInteractionStyle;
}

export type UISemanticRole =
  | "application"
  | "button"
  | "chart"
  | "dialog"
  | "document"
  | "grid"
  | "heading"
  | "link"
  | "list"
  | "listitem"
  | "log"
  | "menu"
  | "menuitem"
  | "progressbar"
  | "region"
  | "status"
  | "tab"
  | "tablist"
  | "tabpanel"
  | "textbox"
  | "tree"
  | "treeitem";

export interface UISemanticState {
  readonly checked?: boolean | null;
  readonly disabled?: boolean;
  readonly expanded?: boolean | null;
  readonly selected?: boolean;
}

export interface UISemantics {
  readonly role: UISemanticRole;
  readonly name?: string;
  readonly description?: string;
  readonly value?: string;
  readonly state?: UISemanticState;
  readonly relationships?: readonly UIKey[];
  readonly live?: "assertive" | "off" | "polite";
  readonly sensitive?: boolean;
}

export interface UIKeyboardRoute {
  readonly keys: readonly string[];
}

export interface UIPointerRoute {
  readonly gesture: "activate" | "context" | "drag" | "scroll";
  readonly button?: "auxiliary" | "primary" | "secondary" | null;
}

export interface UIActionBinding {
  readonly actionId?: UIKey;
  readonly commandId: string;
  readonly title?: string;
  readonly disabled?: boolean;
  readonly keyboardRoutes?: readonly UIKeyboardRoute[];
  readonly pointerRoutes?: readonly UIPointerRoute[];
}

export type UIElementKind =
  | "custom-surface"
  | "fragment"
  | "input"
  | "overlay"
  | "portal"
  | "scroll-area"
  | "text"
  | "view";

export type UIPropValue =
  | boolean
  | bigint
  | null
  | number
  | string
  | readonly UIPropValue[]
  | Readonly<{ readonly [key: string]: UIPropValue }>;

export type UIChild = UIElement | boolean | null | number | string | bigint | readonly UIChild[];

export type UIProps = Readonly<{ readonly [key: string]: unknown }>;

export interface UIElement {
  readonly kind: UIElementKind;
  readonly key: string | null;
  readonly props: Readonly<{ readonly [key: string]: UIPropValue }>;
  readonly children: readonly UIElement[];
}

export type UIComponent = (props: UIProps) => UIElement;
export type UIElementType = UIElementKind | UIComponent;

export interface UICommonProps extends UIProps {
  readonly children?: UIChild;
  readonly id?: UIKey;
  readonly style?: UIStyle;
  readonly semantics?: UISemantics;
  readonly bindings?: readonly UIActionBinding[];
}

export interface ViewProps extends UICommonProps {
  readonly children?: UIChild;
  readonly label?: string;
}

export interface TextProps extends UICommonProps {
  readonly children?: UIChild;
  readonly text?: string;
  readonly selectable?: boolean;
}

export interface InputProps extends UICommonProps {
  readonly children?: UIChild;
  readonly value?: string;
  readonly placeholder?: string;
  readonly multiline?: boolean;
}

export interface ScrollAreaProps extends UICommonProps {
  readonly children?: UIChild;
  readonly offsetColumn?: number;
  readonly offsetRow?: number;
}

export interface PortalProps extends UICommonProps {
  readonly children?: UIChild;
  readonly target?: string;
}

export interface OverlayProps extends UICommonProps {
  readonly children?: UIChild;
  readonly layer?: "chrome" | "popover" | "modal" | "system";
}

export interface CustomSurfaceProps extends UICommonProps {
  readonly children?: UIChild;
  readonly protocol?: string;
  readonly alt?: string;
}

export namespace JSX {
  export type Element = UIElement;
  export interface ElementChildrenAttribute {
    readonly children: UIChild;
  }
  export interface IntrinsicAttributes {
    readonly key?: UIKey;
  }
  export interface IntrinsicElements {
    readonly "custom-surface": CustomSurfaceProps;
    readonly input: InputProps;
    readonly overlay: OverlayProps;
    readonly portal: PortalProps;
    readonly "scroll-area": ScrollAreaProps;
    readonly text: TextProps;
    readonly view: ViewProps;
  }
}

class UIInputError extends Error {
  readonly code = "sytui-jsx-invalid-input" as const;

  constructor(message: string) {
    super(message);
    this.name = "UIInputError";
  }
}

export interface MountError {
  readonly code:
    | "mount-disposed"
    | "mount-invalid-input"
    | "mount-limit-exceeded"
    | "mount-source-failed"
    | "mount-listener-failed";
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly redacted: true;
}

export type MountResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: MountError }>;

export interface AppSource<State> {
  getSnapshot(): State;
  subscribe(listener: () => void): () => void;
  render(state: State): UIElement;
  dispose(): void;
}

export type MountRequest =
  | Readonly<{ readonly kind: "focus"; readonly nodeId: string; readonly revision: bigint }>
  | Readonly<{
      readonly kind: "scroll";
      readonly nodeId: string;
      readonly column: number;
      readonly row: number;
      readonly revision: bigint;
    }>
  | Readonly<{ readonly kind: "measure"; readonly nodeId: string; readonly revision: bigint }>
  | Readonly<{
      readonly kind: "command";
      readonly nodeId: string;
      readonly commandId: string;
      readonly arguments: Readonly<Record<string, boolean | number | string | null>>;
      readonly revision: bigint;
    }>;

export interface MountMeasurement {
  readonly nodeId: string;
  readonly revision: bigint;
  readonly bounds: null;
}

export interface MountedSnapshot<State> {
  readonly sessionGeneration: bigint;
  readonly revision: bigint;
  readonly state: State;
  readonly element: UIElement;
  readonly status: "active" | "failed" | "disposed";
  readonly error: MountError | null;
}

export type MountListener<State> = (snapshot: MountedSnapshot<State>) => void;

export class NodeHandle<State> {
  readonly #app: MountedApp<State>;
  readonly #nodeId: string;
  readonly #generation: bigint;

  constructor(app: MountedApp<State>, nodeId: string) {
    this.#app = app;
    this.#nodeId = nodeId;
    this.#generation = app.sessionGeneration;
  }

  get nodeId(): string {
    return this.#nodeId;
  }

  focus(): MountResult<null> {
    return this.#app.enqueueHandleRequest(this.#generation, {
      kind: "focus",
      nodeId: this.#nodeId,
      revision: this.#app.revision,
    });
  }

  scrollTo(column: number, row: number): MountResult<null> {
    if (!isFiniteInteger(column) || !isFiniteInteger(row) || column < 0 || row < 0) {
      return failure(
        mountError(
          "mount-invalid-input",
          "handle.scroll",
          ["non-negative integer coordinates"],
          [`${column},${row}`],
          "request scrolling with bounded cell coordinates",
        ),
      );
    }
    return this.#app.enqueueHandleRequest(this.#generation, {
      kind: "scroll",
      nodeId: this.#nodeId,
      column,
      row,
      revision: this.#app.revision,
    });
  }

  measure(): MountResult<MountMeasurement> {
    const queued = this.#app.enqueueHandleRequest(this.#generation, {
      kind: "measure",
      nodeId: this.#nodeId,
      revision: this.#app.revision,
    });
    if (!queued.ok) return queued;
    return success(
      Object.freeze({ nodeId: this.#nodeId, revision: this.#app.revision, bounds: null }),
    );
  }

  command(
    commandId: string,
    args: Readonly<Record<string, boolean | number | string | null>> = {},
  ): MountResult<null> {
    if (!/^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(commandId)) {
      return failure(
        mountError(
          "mount-invalid-input",
          "handle.command",
          ["a bounded command ID"],
          [commandId],
          "send the stable semantic command ID registered by the application",
        ),
      );
    }
    return this.#app.enqueueHandleRequest(this.#generation, {
      kind: "command",
      nodeId: this.#nodeId,
      commandId,
      arguments: Object.freeze({ ...args }),
      revision: this.#app.revision,
    });
  }
}

export interface MountOptions {
  readonly sessionGeneration?: bigint;
  readonly maxRequests?: number;
}

export class MountedApp<State> {
  readonly #source: AppSource<State>;
  readonly #sessionGeneration: bigint;
  readonly #maxRequests: number;
  readonly #listeners: MountListener<State>[] = [];
  readonly #requests: MountRequest[] = [];
  #unsubscribe: (() => void) | null;
  #snapshot: MountedSnapshot<State>;
  #disposed = false;

  constructor(source: AppSource<State>, options: MountOptions = {}) {
    this.#source = source;
    this.#sessionGeneration = options.sessionGeneration ?? 1n;
    this.#maxRequests = boundedLimit(options.maxRequests ?? MAX_MOUNT_REQUESTS, MAX_MOUNT_REQUESTS);
    const state = source.getSnapshot();
    const element = source.render(state);
    this.#snapshot = Object.freeze({
      sessionGeneration: this.#sessionGeneration,
      revision: 1n,
      state,
      element,
      status: "active" as const,
      error: null,
    });
    this.#unsubscribe = source.subscribe(() => {
      this.refresh();
    });
  }

  get sessionGeneration(): bigint {
    return this.#sessionGeneration;
  }

  get revision(): bigint {
    return this.#snapshot.revision;
  }

  get snapshot(): MountedSnapshot<State> {
    return this.#snapshot;
  }

  get element(): UIElement {
    return this.#snapshot.element;
  }

  subscribe(listener: MountListener<State>): () => void {
    if (this.#disposed) return () => undefined;
    if (this.#listeners.length >= MAX_MOUNT_LISTENERS) {
      throw new UIInputError(`at most ${MAX_MOUNT_LISTENERS} mount listeners are supported`);
    }
    this.#listeners.push(listener);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      const index = this.#listeners.indexOf(listener);
      if (index >= 0) this.#listeners.splice(index, 1);
    };
  }

  refresh(): MountResult<MountedSnapshot<State>> {
    if (this.#disposed)
      return failure(
        mountError(
          "mount-disposed",
          "mount.refresh",
          ["an active mount"],
          ["disposed"],
          "create a new mount",
        ),
      );
    try {
      const state = this.#source.getSnapshot();
      const element = this.#source.render(state);
      this.#snapshot = Object.freeze({
        sessionGeneration: this.#sessionGeneration,
        revision: this.#snapshot.revision + 1n,
        state,
        element,
        status: "active" as const,
        error: null,
      });
      this.notify();
      return success(this.#snapshot);
    } catch (cause: unknown) {
      const error = mountError(
        "mount-source-failed",
        "mount.refresh",
        ["a source that returns a UIElement without throwing"],
        [describeCause(cause)],
        "repair the application source and refresh the mount again",
      );
      this.#snapshot = Object.freeze({ ...this.#snapshot, status: "failed" as const, error });
      this.notify();
      return failure(error);
    }
  }

  handle(nodeId: string): NodeHandle<State> {
    if (nodeId.length === 0 || nodeId.length > 256) {
      throw new UIInputError("node IDs must be non-empty and bounded");
    }
    return new NodeHandle(this, nodeId);
  }

  drainRequests(): readonly MountRequest[] {
    const requests = Object.freeze([...this.#requests]);
    this.#requests.length = 0;
    return requests;
  }

  dispose(): MountResult<null> {
    if (this.#disposed) return success(null);
    this.#disposed = true;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#listeners.length = 0;
    let sourceError: MountError | null = null;
    try {
      this.#source.dispose();
    } catch (cause: unknown) {
      sourceError = mountError(
        "mount-source-failed",
        "mount.dispose",
        ["a non-throwing source disposer"],
        [describeCause(cause)],
        "repair the source disposer before mounting again",
      );
    }
    this.#snapshot = Object.freeze({
      ...this.#snapshot,
      status: "disposed" as const,
      error: sourceError,
    });
    return sourceError === null ? success(null) : failure(sourceError);
  }

  enqueueHandleRequest(generation: bigint, request: MountRequest): MountResult<null> {
    if (this.#disposed)
      return failure(
        mountError(
          "mount-disposed",
          "mount.request",
          ["an active mount"],
          ["disposed"],
          "create a new mount",
        ),
      );
    if (generation !== this.#sessionGeneration) {
      return failure(
        mountError(
          "mount-invalid-input",
          "mount.request",
          ["the current session generation"],
          [String(generation)],
          "recreate the handle from the active mount",
        ),
      );
    }
    if (request.nodeId.length === 0 || request.nodeId.length > 256) {
      return failure(
        mountError(
          "mount-invalid-input",
          "mount.request",
          ["a non-empty bounded node ID"],
          [request.nodeId],
          "create the handle with the semantic node ID from the admitted tree",
        ),
      );
    }
    if (this.#requests.length >= this.#maxRequests) {
      return failure(
        mountError(
          "mount-limit-exceeded",
          "mount.request",
          [`at most ${this.#maxRequests} pending requests`],
          [String(this.#requests.length + 1)],
          "drain pending requests before enqueueing another",
        ),
      );
    }
    this.#requests.push(Object.freeze(request));
    return success(null);
  }

  private notify(): void {
    for (const listener of this.#listeners) {
      try {
        listener(this.#snapshot);
      } catch (cause: unknown) {
        const error = mountError(
          "mount-listener-failed",
          "mount.notify",
          ["a non-throwing mount subscriber"],
          [describeCause(cause)],
          "repair or remove the subscriber before refreshing",
        );
        this.#snapshot = Object.freeze({ ...this.#snapshot, error });
      }
    }
  }
}

export function mount<State>(
  source: AppSource<State>,
  options: MountOptions = {},
): MountedApp<State> {
  try {
    return new MountedApp(source, options);
  } catch (cause: unknown) {
    throw new MountInputError(describeCause(cause));
  }
}

export function tryMount<State>(
  source: AppSource<State>,
  options: MountOptions = {},
): MountResult<MountedApp<State>> {
  try {
    return success(new MountedApp(source, options));
  } catch (cause: unknown) {
    return failure(
      mountError(
        "mount-source-failed",
        "mount.create",
        ["a valid app source and bounded mount options"],
        [describeCause(cause)],
        "repair the source or mount options before retrying",
      ),
    );
  }
}

class MountInputError extends Error {
  readonly code = "mount-invalid-input" as const;

  constructor(message: string) {
    super(message);
    this.name = "MountInputError";
  }
}

function success<Value>(value: Value): MountResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: MountError): MountResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function mountError(
  code: MountError["code"],
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): MountError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    redacted: true as const,
  });
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}:${cause.message.length}`;
  return typeof cause;
}

function isFiniteInteger(value: number): boolean {
  return Number.isFinite(value) && Number.isInteger(value);
}

function boundedLimit(value: number, maximum: number): number {
  if (!isFiniteInteger(value) || value < 1 || value > maximum) {
    throw new UIInputError(`limit must be between 1 and ${maximum}`);
  }
  return value;
}

function keyValue(value: UIKey | null | undefined): string | null {
  return value === null || value === undefined ? null : String(value);
}

function readChildren(props: UIProps): UIChild | undefined {
  const value = props.children;
  if (value === undefined || isUIChild(value)) return value;
  throw new UIInputError("children must be text, UIElements, or bounded child arrays");
}

function readString(props: UIProps, name: string, fallback: string): string {
  const value = props[name];
  return typeof value === "string" ? value : fallback;
}

function readBoolean(props: UIProps, name: string, fallback: boolean): boolean {
  const value = props[name];
  return typeof value === "boolean" ? value : fallback;
}

function readNumber(props: UIProps, name: string, fallback: number): number {
  const value = props[name];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function isUIElement(value: unknown): value is UIElement {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const kind = objectProperty(value, "kind");
  const key = objectProperty(value, "key");
  const children = objectProperty(value, "children");
  const props = objectProperty(value, "props");
  return (
    typeof kind === "string" &&
    isElementKind(kind) &&
    (typeof key === "string" || key === null) &&
    Array.isArray(children) &&
    typeof props === "object" &&
    props !== null
  );
}

function objectProperty(value: object, name: string): unknown {
  for (const [key, item] of Object.entries(value)) if (key === name) return item;
  return undefined;
}

function isUIChild(value: unknown, depth = 0): value is UIChild {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "bigint"
  )
    return true;
  if (isUIElement(value)) return true;
  return (
    depth < MAX_PROP_DEPTH &&
    Array.isArray(value) &&
    value.length <= MAX_CHILDREN &&
    value.every((child) => isUIChild(child, depth + 1))
  );
}

function normalizeChildren(value: unknown, depth = 0): readonly UIElement[] {
  if (depth > MAX_PROP_DEPTH) throw new UIInputError("child nesting exceeds the supported limit");
  if (value === null || value === undefined || typeof value === "boolean") return Object.freeze([]);
  if (isUIElement(value)) return Object.freeze([value]);
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    return Object.freeze([createElement("text", { text: String(value) })]);
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_CHILDREN)
      throw new UIInputError("child count exceeds the supported limit");
    const children: UIElement[] = [];
    for (const child of value) children.push(...normalizeChildren(child, depth + 1));
    return Object.freeze(children);
  }
  throw new UIInputError("children must be text, UIElements, or bounded child arrays");
}

function isUIPropValue(value: unknown, depth = 0): value is UIPropValue {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "bigint" ||
    typeof value === "number" ||
    typeof value === "string"
  )
    return true;
  if (depth > MAX_PROP_DEPTH || typeof value !== "object") return false;
  if (Array.isArray(value))
    return value.length <= MAX_CHILDREN && value.every((item) => isUIPropValue(item, depth + 1));
  return Object.entries(value).every(
    ([key, item]) => key.length <= 256 && isUIPropValue(item, depth + 1),
  );
}

function normalizePropValue(value: unknown, depth = 0): UIPropValue {
  if (!isUIPropValue(value, depth))
    throw new UIInputError("props must contain bounded terminal-safe values");
  if (Array.isArray(value))
    return Object.freeze(value.map((item) => normalizePropValue(item, depth + 1)));
  if (value !== null && typeof value === "object") {
    const record: { [key: string]: UIPropValue } = {};
    for (const [key, item] of Object.entries(value))
      record[key] = normalizePropValue(item, depth + 1);
    return Object.freeze(record);
  }
  return value;
}

function normalizeProps(props: UIProps): Readonly<{ readonly [key: string]: UIPropValue }> {
  const entries = Object.entries(props).filter(([key]) => key !== "children");
  if (entries.length > MAX_PROPS) throw new UIInputError("prop count exceeds the supported limit");
  const normalized: { [key: string]: UIPropValue } = {};
  for (const [key, value] of entries) normalized[key] = normalizePropValue(value);
  return Object.freeze(normalized);
}

export function createElement(
  kind: UIElementKind,
  props: UIProps = {},
  children: UIChild | undefined = readChildren(props),
  key?: UIKey | null,
): UIElement {
  return Object.freeze({
    kind,
    key: keyValue(key),
    props: normalizeProps(props),
    children: normalizeChildren(children),
  });
}

function withKey(element: UIElement, key: UIKey | null | undefined): UIElement {
  const normalizedKey = keyValue(key);
  return normalizedKey === null || element.key === normalizedKey
    ? element
    : Object.freeze({ ...element, key: normalizedKey });
}

export function jsx(type: UIElementType, props: UIProps = {}, key?: UIKey | null): UIElement {
  if (typeof type === "function") return withKey(type(props), key);
  if (!isElementKind(type)) throw new UIInputError(`unsupported intrinsic element ${String(type)}`);
  return createElement(type, props, readChildren(props), key);
}

export function jsxs(type: UIElementType, props: UIProps = {}, key?: UIKey | null): UIElement {
  return jsx(type, props, key);
}

export function jsxDEV(
  type: UIElementType,
  props: UIProps = {},
  key?: UIKey | null,
  _isStaticChildren?: boolean,
  _source?: unknown,
  _self?: unknown,
): UIElement {
  return jsx(type, props, key);
}

export const Fragment: UIComponent = (props) =>
  createElement("fragment", props, readChildren(props));

export const View: UIComponent = (props) =>
  createElement("view", { ...props, label: readString(props, "label", "") }, readChildren(props));

export const Text: UIComponent = (props) =>
  createElement(
    "text",
    {
      ...props,
      text: readString(props, "text", ""),
      selectable: readBoolean(props, "selectable", false),
    },
    readChildren(props),
  );

export const Input: UIComponent = (props) =>
  createElement(
    "input",
    {
      ...props,
      value: readString(props, "value", ""),
      placeholder: readString(props, "placeholder", ""),
      multiline: readBoolean(props, "multiline", false),
    },
    readChildren(props),
  );

export const ScrollArea: UIComponent = (props) =>
  createElement(
    "scroll-area",
    {
      ...props,
      offsetColumn: readNumber(props, "offsetColumn", 0),
      offsetRow: readNumber(props, "offsetRow", 0),
    },
    readChildren(props),
  );

export const Portal: UIComponent = (props) =>
  createElement(
    "portal",
    { ...props, target: readString(props, "target", "") },
    readChildren(props),
  );

export const Overlay: UIComponent = (props) =>
  createElement("overlay", { ...props, layer: readLayer(props) }, readChildren(props));

export const CustomSurface: UIComponent = (props) =>
  createElement(
    "custom-surface",
    {
      ...props,
      protocol: readString(props, "protocol", "sytui.custom-surface/0.1"),
      alt: readString(props, "alt", "custom surface"),
    },
    readChildren(props),
  );

function readLayer(props: UIProps): "chrome" | "popover" | "modal" | "system" {
  const value = props.layer;
  return value === "chrome" || value === "popover" || value === "modal" || value === "system"
    ? value
    : "popover";
}

const ELEMENT_KINDS: readonly string[] = [
  "custom-surface",
  "fragment",
  "input",
  "overlay",
  "portal",
  "scroll-area",
  "text",
  "view",
];

function isElementKind(value: string): value is UIElementKind {
  return ELEMENT_KINDS.includes(value);
}

export { projectElement } from "./scene.ts";
export type { SceneProjectionOptions } from "./scene.ts";
export { renderElement, renderScene } from "./render.ts";
export type { RenderedElement, SceneRenderOptions } from "./render.ts";
export { createActionRegistry, UIActionRegistry } from "./actions.ts";
export type {
  UIActionContext,
  UIActionDispatch,
  UIActionError,
  UIActionErrorCode,
  UIActionHandler,
  UIActionInput,
  UIActionRegistryOptions,
  UIActionResult,
} from "./actions.ts";

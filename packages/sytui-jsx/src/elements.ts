import { UIInputError, MAX_CHILDREN, MAX_PROP_DEPTH, MAX_PROPS } from "./shared.ts";
import type {
  UIChild,
  UIComponent,
  UIComponentProps,
  UIComponentShape,
  UIElement,
  UIElementKind,
  UIElementType,
  UIKey,
  UIPropValue,
  UICommonProps,
  ViewProps,
  TextProps,
  InputProps,
  ScrollAreaProps,
  PortalProps,
  OverlayProps,
  CustomSurfaceProps,
  RenderContext,
} from "./types.ts";

type RawProps = Readonly<object>;

const MAX_VIEWPORT_RESOLUTION = 8;
const viewportFactories = new WeakMap<UIElement, ViewportElementFactory>();

/** Builds a tree only after the renderer has supplied its live viewport. */
export type ViewportElementFactory = (context: RenderContext) => UIElement;

export function createViewportElement(
  factory: ViewportElementFactory,
  children?: UIChild,
  key?: UIKey | null,
  fallback?: UIElement,
): UIElement {
  if (typeof factory !== "function") {
    throw new UIInputError("viewport element factory must be a function");
  }
  const element = fallback ?? createElement("fragment", {}, children, key);
  viewportFactories.set(element, factory);
  return element;
}

/** Resolve nested viewport factories with a bounded renderer-owned context. */
export function resolveViewportElement(element: UIElement, context: RenderContext): UIElement {
  let current = element;
  for (let depth = 0; depth < MAX_VIEWPORT_RESOLUTION; depth += 1) {
    const factory = viewportFactories.get(current);
    if (factory === undefined) return current;
    const next = factory(context);
    if (!isUIElement(next)) {
      throw new UIInputError("viewport element factory must return a UIElement");
    }
    current = next;
  }
  throw new UIInputError("viewport element nesting exceeds the supported limit");
}

function keyValue(value: UIKey | null | undefined): string | null {
  return value === null || value === undefined ? null : String(value);
}

function readChildren(props: RawProps): UIChild | undefined {
  const value = objectProperty(props, "children");
  if (value === undefined || isUIChild(value)) return value;
  throw new UIInputError("children must be text, UIElements, or bounded child arrays");
}

function readString(props: RawProps, name: string, fallback: string): string {
  const value = objectProperty(props, name);
  return typeof value === "string" ? value : fallback;
}

function readBoolean(props: RawProps, name: string, fallback: boolean): boolean {
  const value = objectProperty(props, name);
  return typeof value === "boolean" ? value : fallback;
}

function readNumber(props: RawProps, name: string, fallback: number): number {
  const value = objectProperty(props, name);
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

function normalizeProps(props: RawProps): Readonly<{ readonly [key: string]: UIPropValue }> {
  const entries = Object.entries(props).filter(([key]) => key !== "children");
  if (entries.length > MAX_PROPS) throw new UIInputError("prop count exceeds the supported limit");
  const normalized: { [key: string]: UIPropValue } = {};
  for (const [key, value] of entries) normalized[key] = normalizePropValue(value);
  return Object.freeze(normalized);
}

export function createElement(
  kind: UIElementKind,
  props: RawProps = {},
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

export function jsx<
  Component extends (...args: never[]) => UIElement,
  Input extends UIComponentShape<Component> = UIComponentShape<Component>,
>(
  type: Component,
  props?: UIComponentProps<UIComponentShape<Component>, Input>,
  key?: UIKey | null,
): UIElement;
export function jsx(type: UIElementKind, props?: RawProps, key?: UIKey | null): UIElement;
export function jsx(type: UIElementType, props: RawProps = {}, key?: UIKey | null): UIElement {
  return renderJSX(type, props, key);
}

function renderJSX(type: UIElementType, props: RawProps, key?: UIKey | null): UIElement {
  if (isComponent(type)) return withKey(type(props), key);
  if (typeof type !== "string")
    throw new UIInputError("component type must be a string or function");
  if (!isElementKind(type)) throw new UIInputError(`unsupported intrinsic element ${String(type)}`);
  return createElement(type, props, readChildren(props), key);
}

function isComponent(type: UIElementType): type is (props: RawProps) => UIElement {
  return typeof type === "function";
}

export function jsxs<
  Component extends (...args: never[]) => UIElement,
  Input extends UIComponentShape<Component> = UIComponentShape<Component>,
>(
  type: Component,
  props?: UIComponentProps<UIComponentShape<Component>, Input>,
  key?: UIKey | null,
): UIElement;
export function jsxs(type: UIElementKind, props?: RawProps, key?: UIKey | null): UIElement;
export function jsxs(type: UIElementType, props: RawProps = {}, key?: UIKey | null): UIElement {
  return renderJSX(type, props, key);
}

export function jsxDEV<
  Component extends (...args: never[]) => UIElement,
  Input extends UIComponentShape<Component> = UIComponentShape<Component>,
>(
  type: Component,
  props?: UIComponentProps<UIComponentShape<Component>, Input>,
  key?: UIKey | null,
  _isStaticChildren?: boolean,
  _source?: unknown,
  _self?: unknown,
): UIElement;
export function jsxDEV(
  type: UIElementKind,
  props?: RawProps,
  key?: UIKey | null,
  _isStaticChildren?: boolean,
  _source?: unknown,
  _self?: unknown,
): UIElement;
export function jsxDEV(
  type: UIElementType,
  props: RawProps = {},
  key?: UIKey | null,
  _isStaticChildren?: boolean,
  _source?: unknown,
  _self?: unknown,
): UIElement {
  return renderJSX(type, props, key);
}

export const Fragment: UIComponent<UICommonProps> = (props) =>
  createElement("fragment", props, readChildren(props));

export const View: UIComponent<ViewProps> = (props) =>
  createElement("view", { ...props, label: readString(props, "label", "") }, readChildren(props));

export const Text: UIComponent<TextProps> = (props) =>
  createElement(
    "text",
    {
      ...props,
      text: readString(props, "text", ""),
      selectable: readBoolean(props, "selectable", false),
    },
    readChildren(props),
  );

export const Input: UIComponent<InputProps> = (props) =>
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

export const ScrollArea: UIComponent<ScrollAreaProps> = (props) =>
  createElement(
    "scroll-area",
    {
      ...props,
      offsetColumn: readNumber(props, "offsetColumn", 0),
      offsetRow: readNumber(props, "offsetRow", 0),
    },
    readChildren(props),
  );

export const Portal: UIComponent<PortalProps> = (props) =>
  createElement(
    "portal",
    { ...props, target: readString(props, "target", "") },
    readChildren(props),
  );

export const Overlay: UIComponent<OverlayProps> = (props) =>
  createElement("overlay", { ...props, layer: readLayer(props) }, readChildren(props));

export const CustomSurface: UIComponent<CustomSurfaceProps> = (props) =>
  createElement(
    "custom-surface",
    {
      ...props,
      protocol: readString(props, "protocol", "sytui.custom-surface/0.1"),
      alt: readString(props, "alt", "custom surface"),
    },
    readChildren(props),
  );

function readLayer(props: RawProps): "chrome" | "popover" | "modal" | "system" {
  const value = objectProperty(props, "layer");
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

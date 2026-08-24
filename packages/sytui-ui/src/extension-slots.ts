import {
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIViewport,
} from "@sytui/jsx";

import { cells, mergeLayout, withRole } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { RichText, type RichTextRun } from "./rich-text.ts";
import { Text } from "./controls.ts";
import type { CatalogueComponent, TextProps } from "./component-types.ts";

/** Maximum number of app-local extension registrations in one scope. */
export const MAX_EXTENSION_SLOTS = 64;
/** Maximum UTF-16 code units in an extension id or label. */
export const MAX_EXTENSION_LABEL_LENGTH = 4_096;
/** Maximum UTF-16 code units in a single extension text value. */
export const MAX_EXTENSION_TEXT_LENGTH = 1_000_000;
/** Maximum child values admitted from one custom-cell renderer. */
export const MAX_EXTENSION_CHILDREN = 512;
/** Maximum UI elements admitted from one custom-cell renderer result. */
export const MAX_EXTENSION_ELEMENTS = 512;
/** Maximum nested values inspected at an extension boundary. */
export const MAX_EXTENSION_DEPTH = 16;
/** Maximum terminal-cell width requested by one extension. */
export const MAX_EXTENSION_WIDTH = 32_768;

const DEFAULT_EXTENSION_SLOTS = 16;
const DEFAULT_EXTENSION_COLUMNS = 80;
const DEFAULT_EXTENSION_ROWS = 24;
const DEFAULT_EXTENSION_FALLBACK = "extension unavailable";
const MAX_EXTENSION_PROPS = 256;
const MAX_EXTENSION_PROP_DEPTH = 8;
const MAX_EXTENSION_ID_LENGTH = 128;

export type ExtensionSlotKind = "custom-cell" | "rich-run";

/** Context supplied to app-local extension renderers. */
export interface ExtensionRenderContext {
  readonly id: string;
  readonly kind: ExtensionSlotKind;
  readonly viewport: UIViewport;
  /** Effective width after the requested width and viewport were bounded. */
  readonly maxWidth: number;
}

/** Props shared by all app-local extension components. */
export interface ExtensionSlotProps<Value> extends UICommonProps {
  readonly value: Value;
  readonly label?: string;
  /** Maximum visual width in terminal cells; content is clipped by the host. */
  readonly maxWidth?: number;
  /** Viewport supplied by the app render loop when it is available. */
  readonly viewport?: UIViewport;
  /** Text shown when the renderer is disposed, rejects its result, or throws. */
  readonly fallback?: string;
}

/** Produces bounded UI content for a typed custom cell. */
export type CustomCellRenderer<Value> = (value: Value, context: ExtensionRenderContext) => UIChild;

/** Produces one bounded inline run for a typed rich-run extension. */
export type RichRunRenderer<Value> = (value: Value, context: ExtensionRenderContext) => RichTextRun;

export interface ExtensionRegistrationOptions {
  /** Fallback used when a component call does not provide one. */
  readonly fallback?: string;
  /** App-owned cleanup invoked once when this registration is disposed. */
  readonly onDispose?: () => void;
}

export type ExtensionSlot<Value, Kind extends ExtensionSlotKind> = CatalogueComponent<
  ExtensionSlotProps<Value>
> & {
  readonly id: string;
  readonly kind: Kind;
  readonly dispose: () => void;
};

/** An isolated registry of typed extension slots owned by one application. */
export interface ExtensionScope {
  readonly customCell: <Value>(
    id: string,
    renderer: CustomCellRenderer<Value>,
    options?: ExtensionRegistrationOptions,
  ) => ExtensionSlot<Value, "custom-cell">;
  readonly richRun: <Value>(
    id: string,
    renderer: RichRunRenderer<Value>,
    options?: ExtensionRegistrationOptions,
  ) => ExtensionSlot<Value, "rich-run">;
  readonly dispose: () => void;
  readonly isDisposed: boolean;
  readonly size: number;
}

export interface ExtensionScopeOptions {
  /** Maximum registrations retained by this scope. Defaults to 16. */
  readonly maxSlots?: number;
  /** Fallback text used by registrations without a local fallback. */
  readonly fallback?: string;
  /** Initial viewport used when a component call omits one. */
  readonly viewport?: UIViewport;
}

interface Registration {
  readonly id: string;
  readonly kind: ExtensionSlotKind;
  readonly fallback: string;
  readonly onDispose: (() => void) | undefined;
  active: boolean;
}

interface ExtensionBoundary {
  elements: number;
}

/**
 * Creates a bounded app-local extension scope.
 *
 * Registrations are intentionally not process-global: the returned scope owns
 * their lifetime, duplicate ids, and cleanup callbacks. A disposed scope keeps
 * its callable components safe by rendering semantic fallback surfaces.
 */
export function createExtensionScope(options: ExtensionScopeOptions = {}): ExtensionScope {
  const maxSlots = boundedInteger(
    options.maxSlots,
    DEFAULT_EXTENSION_SLOTS,
    1,
    MAX_EXTENSION_SLOTS,
  );
  const fallback = boundedText(options.fallback, DEFAULT_EXTENSION_FALLBACK);
  const viewport = boundedViewport(options.viewport);
  const registrations = new Map<string, Registration>();
  let disposed = false;

  function register<Value, Kind extends ExtensionSlotKind>(
    kind: Kind,
    sourceId: string,
    renderer: (value: Value, context: ExtensionRenderContext) => unknown,
    registrationOptions: ExtensionRegistrationOptions | undefined,
  ): ExtensionSlot<Value, Kind> {
    if (disposed) throw new Error("cannot register an extension after scope disposal");
    const id = boundedId(sourceId);
    if (registrations.has(id)) throw new RangeError(`extension id already registered: ${id}`);
    if (registrations.size >= maxSlots) {
      throw new RangeError(`extension scope accepts at most ${String(maxSlots)} registrations`);
    }
    const registration: Registration = {
      id,
      kind,
      fallback: boundedText(registrationOptions?.fallback, fallback),
      onDispose: registrationOptions?.onDispose,
      active: true,
    };
    registrations.set(id, registration);
    return createExtensionComponent(
      kind,
      registration,
      renderer,
      () => disposed,
      viewport,
      () => disposeRegistration(registration),
    );
  }

  function disposeRegistration(registration: Registration): void {
    if (!registration.active) return;
    registration.active = false;
    registrations.delete(registration.id);
    registration.onDispose?.();
  }

  function disposeScope(): void {
    if (disposed) return;
    disposed = true;
    let firstFailure: unknown;
    for (const registration of registrations.values()) {
      try {
        disposeRegistration(registration);
      } catch (cause: unknown) {
        firstFailure ??= cause;
      }
    }
    if (firstFailure instanceof Error) throw firstFailure;
    if (firstFailure !== undefined) throw new Error("extension disposal failed");
  }

  const scope: ExtensionScope = {
    customCell: <Value>(
      id: string,
      renderer: CustomCellRenderer<Value>,
      registrationOptions: ExtensionRegistrationOptions | undefined,
    ) => register("custom-cell", id, renderer, registrationOptions),
    richRun: <Value>(
      id: string,
      renderer: RichRunRenderer<Value>,
      registrationOptions: ExtensionRegistrationOptions | undefined,
    ) => register("rich-run", id, renderer, registrationOptions),
    dispose: disposeScope,
    get isDisposed() {
      return disposed;
    },
    get size() {
      return registrations.size;
    },
  };
  return Object.freeze(scope);
}

function createExtensionComponent<Value, Kind extends ExtensionSlotKind>(
  kind: Kind,
  registration: Registration,
  renderer: (value: Value, context: ExtensionRenderContext) => unknown,
  isScopeDisposed: () => boolean,
  viewport: UIViewport,
  dispose: () => void,
): ExtensionSlot<Value, Kind> {
  const renderComponent: CatalogueComponent<ExtensionSlotProps<Value>> = (
    props: ExtensionSlotProps<Value>,
  ): UIElement => {
    const sourceLabel = props.label ?? registration.id;
    const label = boundedText(sourceLabel, `${registration.id} extension`);
    const width = extensionWidth(props.maxWidth, props.viewport?.columns ?? viewport.columns);
    const renderViewport = boundedViewport(props.viewport ?? viewport);
    const context: ExtensionRenderContext = Object.freeze({
      id: registration.id,
      kind,
      viewport: renderViewport,
      maxWidth: width,
    });
    const localFallback = boundedText(props.fallback, registration.fallback);
    const {
      children,
      fallback: _fallback,
      label: _label,
      maxWidth: _maxWidth,
      value: valueToRender,
      viewport: _viewport,
      ...rest
    } = props;
    if (!registration.active || isScopeDisposed()) {
      return fallbackSurface(kind, rest, children, label, localFallback, width);
    }
    try {
      const rendered = renderer(valueToRender, context);
      if (kind === "rich-run") {
        return isRichTextRun(rendered)
          ? richRunSurface(rest, children, label, rendered, width)
          : fallbackSurface(kind, rest, children, label, localFallback, width);
      }
      return isBoundedChild(rendered)
        ? cellSurface(rest, children, label, rendered, width)
        : fallbackSurface(kind, rest, children, label, localFallback, width);
    } catch {
      return fallbackSurface(kind, rest, children, label, localFallback, width);
    }
  };
  return Object.assign(renderComponent, { id: registration.id, kind, dispose });
}

function cellSurface(
  rest: UICommonProps,
  children: UIChild | undefined,
  label: string,
  rendered: UIChild,
  width: number,
): UIElement {
  return NativeView(
    cleanProps({
      ...rest,
      children: [rendered, ...(children === undefined ? [] : [children])],
      label,
      style: mergeLayout(rest.style, { width: cells(width), overflow: "clip" }),
      semantics: withRole(rest.semantics, "cell", label),
    }),
  );
}

function richRunSurface(
  rest: UICommonProps,
  children: UIChild | undefined,
  label: string,
  rendered: RichTextRun,
  width: number,
): UIElement {
  return RichText({
    ...rest,
    ...(children === undefined ? {} : { children }),
    label,
    runs: [boundedRichTextRun(rendered)],
    style: mergeLayout(rest.style, {
      direction: "row",
      width: cells(width),
      overflow: "clip",
    }),
  });
}

function fallbackSurface(
  kind: ExtensionSlotKind,
  rest: UICommonProps,
  children: UIChild | undefined,
  label: string,
  fallback: string,
  width: number,
): UIElement {
  const semantics = withRole(
    { ...rest.semantics, value: rest.semantics?.value ?? fallback },
    kind === "custom-cell" ? "cell" : "document",
    label,
  );
  return NativeView(
    cleanProps({
      ...rest,
      children: [
        Text({
          label: `${label} fallback`,
          text: fallback,
          tone: "muted",
          semantics: { role: "status", name: `${label} fallback`, value: fallback, live: "polite" },
        }),
        ...(children === undefined ? [] : [children]),
      ],
      label,
      style: mergeLayout(rest.style, {
        direction: "row",
        width: cells(width),
        overflow: "clip",
      }),
      semantics,
    }),
  );
}

function boundedRichTextRun(value: RichTextRun): RichTextRun {
  return {
    text: boundedRunText(value.text),
    ...(value.className === undefined ? {} : { className: value.className }),
    ...(value.style === undefined ? {} : { style: value.style }),
    ...(value.tone === undefined ? {} : { tone: value.tone }),
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRichTextRun(value: unknown): value is RichTextRun {
  if (
    !isRecord(value) ||
    typeof value.text !== "string" ||
    value.text.length > MAX_EXTENSION_TEXT_LENGTH
  ) {
    return false;
  }
  if (
    value.className !== undefined &&
    (typeof value.className !== "string" || value.className.length > MAX_EXTENSION_LABEL_LENGTH)
  )
    return false;
  if (value.tone !== undefined && !isTextTone(value.tone)) return false;
  return value.style === undefined || isBoundedData(value.style);
}

function isTextTone(value: unknown): value is NonNullable<TextProps["tone"]> {
  return (
    value === "default" ||
    value === "muted" ||
    value === "accent" ||
    value === "danger" ||
    value === "success"
  );
}

function isBoundedChild(
  value: unknown,
  depth = 0,
  boundary: ExtensionBoundary = { elements: 0 },
): value is UIChild {
  if (depth > MAX_EXTENSION_DEPTH) return false;
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "bigint"
  )
    return true;
  if (typeof value === "string") return value.length <= MAX_EXTENSION_TEXT_LENGTH;
  if (Array.isArray(value)) {
    return (
      value.length <= MAX_EXTENSION_CHILDREN &&
      value.every((child) => isBoundedChild(child, depth + 1, boundary))
    );
  }
  if (typeof value !== "object") return false;
  return isBoundedElement(value, depth + 1, boundary);
}

function isBoundedElement(
  value: unknown,
  depth: number,
  boundary: ExtensionBoundary,
): value is UIElement {
  if (depth > MAX_EXTENSION_DEPTH || !isRecord(value)) return false;
  boundary.elements += 1;
  if (boundary.elements > MAX_EXTENSION_ELEMENTS) return false;
  const record = value;
  const kind = record.kind;
  if (
    kind !== "custom-surface" &&
    kind !== "fragment" &&
    kind !== "input" &&
    kind !== "overlay" &&
    kind !== "portal" &&
    kind !== "scroll-area" &&
    kind !== "text" &&
    kind !== "view"
  )
    return false;
  if (record.key !== null && typeof record.key !== "string") return false;
  if (!Array.isArray(record.children) || record.children.length > MAX_EXTENSION_CHILDREN)
    return false;
  if (!isBoundedData(record.props)) return false;
  return record.children.every((child) => isBoundedElement(child, depth + 1, boundary));
}

function isBoundedData(value: unknown, depth = 0): boolean {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "bigint"
  )
    return true;
  if (typeof value === "string") return value.length <= MAX_EXTENSION_TEXT_LENGTH;
  if (depth > MAX_EXTENSION_PROP_DEPTH || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return (
      value.length <= MAX_EXTENSION_CHILDREN &&
      value.every((item) => isBoundedData(item, depth + 1))
    );
  }
  if (!isRecord(value)) return false;
  const record = value;
  const entries = Object.entries(record);
  return (
    entries.length <= MAX_EXTENSION_PROPS &&
    entries.every(
      ([key, item]) => key.length <= MAX_EXTENSION_LABEL_LENGTH && isBoundedData(item, depth + 1),
    )
  );
}

function boundedId(value: string): string {
  const normalized = boundedText(value, "").trim();
  if (normalized.length === 0) throw new RangeError("extension id must not be empty");
  return truncate(normalized, MAX_EXTENSION_ID_LENGTH);
}

function boundedText(value: string | undefined, fallback: string): string {
  const normalized = value === undefined ? fallback : value;
  if (normalized.length === 0) return fallback;
  return truncate(normalized, MAX_EXTENSION_LABEL_LENGTH);
}

function boundedRunText(value: string): string {
  return truncate(value, MAX_EXTENSION_TEXT_LENGTH);
}

function truncate(value: string, maximum: number): string {
  if (value.length <= maximum) return value;
  const result = value.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined || !Number.isFinite(value) || !Number.isSafeInteger(value))
    return fallback;
  return Math.min(maximum, Math.max(minimum, value));
}

function boundedViewport(value: UIViewport | undefined): UIViewport {
  return Object.freeze({
    columns: boundedInteger(value?.columns, DEFAULT_EXTENSION_COLUMNS, 1, MAX_EXTENSION_WIDTH),
    rows: boundedInteger(value?.rows, DEFAULT_EXTENSION_ROWS, 1, MAX_EXTENSION_WIDTH),
  });
}

function extensionWidth(value: number | undefined, columns: number): number {
  const requested = boundedInteger(value, columns, 1, MAX_EXTENSION_WIDTH);
  return Math.min(requested, columns);
}

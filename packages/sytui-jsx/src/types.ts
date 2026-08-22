export type UIKey = string | number | bigint;

export type { StyleEnvironment } from "@sytui/core";
export type { StyleTheme, ThemeGlyph } from "@sytui/core";

/** A stable role name resolved by the renderer's active theme registry. */
export type UIThemeGlyphName =
  | "horizontal"
  | "vertical"
  | "corner"
  | "bullet"
  | "border"
  | "selection"
  | (string & Readonly<Record<never, never>>);

/** Terminal cell dimensions supplied to an application source render. */
export interface UIViewport {
  readonly columns: number;
  readonly rows: number;
}

/** Host-neutral context for source renders. */
export interface RenderContext {
  readonly viewport: UIViewport;
}

/** Familiar alias for callers that prefer an app-specific name. */
export type AppRenderContext = RenderContext;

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
  /** Name of a theme glyph when the text is semantic UI decoration. */
  readonly glyph?: UIThemeGlyphName;
}

export interface InputProps extends UICommonProps {
  readonly children?: UIChild;
  readonly value?: string;
  readonly placeholder?: string;
  readonly multiline?: boolean;
  /** UTF-16 caret offset used to project the focused terminal cursor. */
  readonly cursor?: number;
  /** Optional UTF-16 selection bounds; the frame renders the active endpoint as a caret. */
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
  readonly selection?: Readonly<{ readonly start?: number; readonly end?: number }>;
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
  /**
   * Render the current state for the active terminal viewport.
   *
   * The context remains optional so existing one-argument sources continue to
   * type-check; hosts always provide it when invoking a source.
   */
  render(state: State, context?: RenderContext): UIElement;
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
export interface MountOptions {
  readonly sessionGeneration?: bigint;
  readonly maxRequests?: number;
  readonly viewport?: UIViewport;
}

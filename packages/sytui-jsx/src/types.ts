import type {
  ContractError,
  DeclaredStyle,
  LengthValue,
  SemanticRole,
  SemanticRoleSemantics,
} from "@sytui/spec";
import type {
  AuthorStyle,
  StyleAttribute,
  StyleCompiler,
  StyleCompileInput,
  StyleEnvironment,
  StyleState,
  StyleUtilityLeaf,
  StyleUtilityVariantPrefix,
  StyleTheme,
} from "@sytui/core";

export type UIKey = string | number | bigint;

/** Semantic token names supplied by the default terminal theme. */
export type UIStyleTokenName =
  | "default"
  | "canvas"
  | "surface"
  | "raised"
  | "text"
  | "muted"
  | "heading"
  | "accent"
  | "focus"
  | "selection"
  | "border"
  | "success"
  | "warning"
  | "danger";

/** A compiler-checked class list returned by the public `cx` helper. */
export type ComposedClassName = string & {
  /** Stable structural brand shared by source and packed declaration graphs. */
  readonly __sytuiComposedClassName: true;
};

/** Keep the public class contract finite; longer/dynamic chains use {@link cx}. */
type StyleStateVariantPrefix =
  | "focus"
  | "focus-within"
  | "hover"
  | "selected"
  | "active"
  | "disabled";
type StyleCapabilityVariantPrefix =
  | "mono"
  | "ansi16"
  | "ansi256"
  | "truecolor"
  | "mouse"
  | "reduced-motion";
type StyleUtilityVariantPair =
  | `${StyleStateVariantPrefix}:${StyleStateVariantPrefix}`
  | `${StyleStateVariantPrefix}:${StyleCapabilityVariantPrefix}`
  | `${StyleCapabilityVariantPrefix}:${StyleStateVariantPrefix}`;

export type StyleUtilityToken<TokenName extends string = UIStyleTokenName> =
  | StyleUtilityLeaf<TokenName>
  | `${StyleUtilityVariantPrefix}:${StyleUtilityLeaf<TokenName>}`
  | `${StyleUtilityVariantPair}:${StyleUtilityLeaf<TokenName>}`;

type StyleUtilityAliasToken<AliasName extends string> =
  | StyleUtilityAliasName<AliasName>
  | `${StyleUtilityVariantPrefix}:${StyleUtilityAliasName<AliasName>}`
  | `${StyleUtilityVariantPair}:${StyleUtilityAliasName<AliasName>}`;

/** Alias names occupy the utility body and cannot contain a variant separator. */
type StyleUtilityAliasName<Name extends string> = Name extends `${string}:${string}` ? never : Name;

type StyleClassToken<TokenName extends string, AliasName extends string> =
  | StyleUtilityToken<TokenName>
  | StyleUtilityAliasToken<AliasName>;

type StyleClassBody<TokenName extends string, AliasName extends string> =
  | StyleUtilityLeaf<TokenName>
  | StyleUtilityAliasName<AliasName>;

type StyleClassPair<
  TokenName extends string,
  AliasName extends string,
> = `${StyleClassBody<TokenName, AliasName>} ${StyleClassBody<TokenName, AliasName>}`;

/**
 * A bounded, space-separated Tailwind-like class list for JSX props.
 *
 * The default token set catches misspelled built-in color names while the
 * generic form lets a component library opt in to its theme's token names.
 * Two static utility bodies are admitted without expanding the template union
 * across every variant combination. Longer or dynamic class lists use the
 * branded result of {@link cx}; runtime compilation remains authoritative for
 * aliases, numeric bounds, and those dynamic values.
 */
export type StyleClassName<
  TokenName extends string = UIStyleTokenName,
  AliasName extends string = never,
> =
  | StyleClassToken<TokenName, AliasName>
  | StyleClassPair<TokenName, AliasName>
  | ComposedClassName;

type ThemeTokenNames<Theme extends StyleTheme> =
  | (keyof Theme["tokens"] & string)
  | (keyof NonNullable<Theme["tokenAliases"]> & string);
type ThemeUtilityAliasNames<Theme extends StyleTheme> = keyof NonNullable<Theme["utilityAliases"]> &
  string;
type ThemeRecipeNames<Theme extends StyleTheme> = keyof NonNullable<Theme["recipes"]> & string;

/**
 * Class list type derived from a literal theme definition. Alias names are
 * optional so default component props keep misspelling checks without
 * widening every class list to `string`. A theme represented by broad record
 * keys intentionally falls back to the open compiler boundary; there is no
 * literal vocabulary for TypeScript to complete in that case.
 */
export type StyleClassNameForTheme<Theme extends StyleTheme> = string extends
  | ThemeTokenNames<Theme>
  | ThemeUtilityAliasNames<Theme>
  ? StyleClassName<string, string>
  : StyleClassName<ThemeTokenNames<Theme>, ThemeUtilityAliasNames<Theme>>;

/**
 * Style metadata specialized to a literal theme's vocabulary.
 *
 * This keeps theme aliases, custom tokens, and recipe names checked at the
 * authoring boundary while dynamic callers can continue using `UIStyle`.
 * Runtime compilation remains authoritative for values assembled at runtime.
 */
export type UIStyleForTheme<Theme extends StyleTheme> = Omit<UIStyle, "recipe" | "utilities"> & {
  readonly recipe?: ThemeRecipeNames<Theme>;
  readonly utilities?: StyleClassNameForTheme<Theme> | readonly StyleClassNameForTheme<Theme>[];
};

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
  readonly minWidth?: number;
  readonly minHeight?: number;
}

export interface UIPaintStyle {
  readonly foreground?: string;
  readonly background?: string;
  readonly emphasis?: readonly ("bold" | "dim" | "inverse" | "italic" | "underline")[];
  readonly border?: string;
  readonly truncate?: boolean;
}

export interface UIInteractionStyle {
  readonly disabled?: boolean;
  readonly focusable?: boolean;
  readonly pointerEvents?: "auto" | "none";
}

/** A closed typed patch consumed by the canonical core style compiler. */
export interface UIStylePatch {
  readonly layout?: UILayoutStyle;
  readonly paint?: UIPaintStyle;
  readonly interaction?: UIInteractionStyle;
  readonly glyphProfile?: "unicode" | "ascii";
}

export type UIStyleErrorCode =
  | "style-compilation-failed"
  | "style-invalid-value"
  | "style-unknown-key"
  | "style-unknown-utility";

/**
 * Identifies a rejected style authoring value without widening the style
 * contract.  The fields are safe to show in a development error boundary and
 * retain the core compiler code when the failure came from a utility.
 */
export class UIStyleInputError extends Error {
  readonly code: UIStyleErrorCode;
  readonly path: string;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
  readonly coreCode: ContractError["code"] | null;

  constructor(input: {
    readonly code: UIStyleErrorCode;
    readonly path: string;
    readonly expected: string;
    readonly received: string;
    readonly remedy: string;
    readonly coreCode?: ContractError["code"];
  }) {
    super(
      `style ${input.path} received ${input.received}; expected ${input.expected}; ${input.remedy}`,
    );
    this.name = "UIStyleInputError";
    this.code = input.code;
    this.path = input.path;
    this.expected = input.expected;
    this.received = input.received;
    this.remedy = input.remedy;
    this.coreCode = input.coreCode ?? null;
  }
}

/**
 * Per-node style authoring. Utility strings are deliberately bounded at the
 * element boundary and are lowered with recipes, variants, and conditions by
 * the core compiler; arbitrary style keys are not part of this contract.
 */
export interface UIStyle extends UIStylePatch {
  readonly utilities?: string | readonly string[];
  readonly recipe?: string;
  readonly variant?: UIStylePatch;
  readonly conditions?: readonly string[];
}

/** Public role vocabulary kept in lockstep with the framework-neutral spec. */
export type UISemanticRole = SemanticRole;

/** Role-specific state and live-region guidance for component authors. */
export type UISemanticRoleSemantics = SemanticRoleSemantics;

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

export interface UIElement {
  readonly kind: UIElementKind;
  readonly key: string | null;
  readonly props: Readonly<{ readonly [key: string]: UIPropValue }>;
  readonly children: readonly UIElement[];
}

export interface UICommonProps {
  readonly children?: UIChild;
  /** Tailwind-like utility shorthand lowered by the canonical style compiler. */
  readonly className?: StyleClassName;
  readonly id?: UIKey;
  readonly style?: UIStyle;
  readonly semantics?: UISemantics;
  readonly bindings?: readonly UIActionBinding[];
}

/** Common props specialized for a literal theme's tokens and utility aliases. */
export type UICommonPropsForTheme<Theme extends StyleTheme> = Omit<
  UICommonProps,
  "className" | "style"
> & {
  readonly className?: StyleClassNameForTheme<Theme>;
  readonly style?: UIStyleForTheme<Theme>;
};

/** Replace the common style surface of a catalogue props shape with a theme vocabulary. */
export type UIPropsForTheme<Props extends UICommonProps, Theme extends StyleTheme> = Omit<
  Props,
  keyof UICommonProps
> &
  UICommonPropsForTheme<Theme>;

/** Optional narrow and wide labels/text values selected by the active viewport. */
export interface UIResponsiveProps {
  readonly responsive?: Readonly<{
    readonly narrowLabel?: string;
    readonly wideLabel?: string;
    readonly narrowText?: string;
    readonly wideText?: string;
    readonly narrowValue?: string;
    readonly wideValue?: string;
  }>;
}

export interface ViewProps extends UICommonProps, UIResponsiveProps {
  readonly children?: UIChild;
  readonly label?: string;
}

export interface TextProps extends UICommonProps, UIResponsiveProps {
  readonly children?: UIChild;
  readonly text?: string;
  readonly selectable?: boolean;
  /** Name of a theme glyph when the text is semantic UI decoration. */
  readonly glyph?: UIThemeGlyphName;
}

export interface InputProps extends UICommonProps, UIResponsiveProps {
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
  /** Explicit visual anchor admitted only for nested popover surfaces. */
  readonly anchorId?: UIKey;
}

export interface CustomSurfaceProps extends UICommonProps {
  readonly children?: UIChild;
  readonly protocol?: string;
  readonly alt?: string;
}

/**
 * Add an exactness check to a component's inferred props.
 *
 * TypeScript's excess-property checking only applies to object literals. A
 * typo on a caller-owned variable can otherwise slip through a component
 * whose props are all optional. The generic input retains inference for
 * valid extensions while assigning every unknown key to `never`; components
 * backed by an open record (the low-level normalizer) remain open.
 */
export type UIComponentProps<Shape extends object, Input extends Shape = Shape> = Input &
  ([keyof Shape] extends [never]
    ? Readonly<Record<string, unknown>>
    : [string] extends [keyof Input]
      ? Readonly<Record<string, unknown>>
      : { readonly [Key in Exclude<keyof Input, keyof Shape>]: never });

/** A typed, exact component authoring function. Define a props object first. */
export type UIComponent<Props extends object = Readonly<Record<string, unknown>>> = <
  Input extends Props,
>(
  props: UIComponentProps<Props, Input>,
) => UIElement;
/** Recover a component's declared shape for JSX factory calls. */
export type UIComponentShape<Component extends (...args: never[]) => UIElement> =
  Component extends (props: infer Props) => UIElement
    ? Props extends object
      ? Props
      : never
    : never;

/**
 * Explicitly bind a catalogue component to a literal theme's style contract.
 * The runtime component is unchanged; this type only supplies the authoring
 * vocabulary for custom tokens and utility aliases.
 */
export type UIComponentForTheme<
  Component extends (...args: never[]) => UIElement,
  Theme extends StyleTheme,
> = UIComponent<UIPropsForTheme<UIComponentShape<Component>, Theme>>;
export type UIElementType = UIElementKind | UIComponent<never>;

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

const STYLE_KEYS = [
  "conditions",
  "glyphProfile",
  "interaction",
  "layout",
  "paint",
  "recipe",
  "utilities",
  "variant",
] as const;
const STYLE_PATCH_KEYS = ["glyphProfile", "interaction", "layout", "paint"] as const;
const LAYOUT_KEYS = [
  "direction",
  "gap",
  "height",
  "minHeight",
  "minWidth",
  "overflow",
  "padding",
  "width",
] as const;
const PAINT_KEYS = ["background", "border", "emphasis", "foreground", "truncate"] as const;
const INTERACTION_KEYS = ["disabled", "focusable", "pointerEvents"] as const;

/** Lower a closed JSX style object through the core compiler. */
export function compileUIStyle(
  value: UIPropValue | undefined,
  compiler: StyleCompiler,
  environment?: StyleEnvironment,
  state?: StyleState,
  classNameValue?: UIPropValue,
): DeclaredStyle | undefined {
  const source = optionalRecord(value, "style");
  const className = optionalString(classNameValue, "className");
  if (source === undefined && className === undefined) return undefined;
  if (source !== undefined) assertKeys(source, STYLE_KEYS, "style");
  const recipe = source === undefined ? undefined : optionalString(source.recipe, "style recipe");
  const variant =
    source === undefined ? undefined : optionalRecord(source.variant, "style variant");
  const styleUtilities = source === undefined ? undefined : utilityInput(source.utilities);
  const utilities = mergeUtilityInputs(className, styleUtilities);
  const utilityPath =
    className !== undefined && styleUtilities === undefined ? "className" : "style.utilities";
  const conditions =
    source === undefined ? undefined : stringArray(source.conditions, "style conditions");
  const input: StyleCompileInput = {
    ...(recipe === undefined ? {} : { recipe }),
    ...(variant === undefined
      ? {}
      : { componentVariant: authorStylePatch(variant, "style variant") }),
    ...(utilities === undefined ? {} : { utilities }),
    ...(conditions === undefined ? {} : { conditions }),
    ...(source === undefined ? {} : { style: authorStylePatch(source, "style", true) }),
    ...(state === undefined ? {} : { state }),
    ...(environment === undefined ? {} : { environment }),
  };
  const compiled = compiler.compile(input);
  if (!compiled.ok) {
    const { error } = compiled;
    const code =
      error.expected.length === 1 && error.expected[0] === "a recognized SyTUI utility"
        ? "style-unknown-utility"
        : "style-compilation-failed";
    throw new UIStyleInputError({
      code,
      path: utilityPath,
      expected: error.expected.join(" or "),
      received: error.received.join(", "),
      remedy:
        code === "style-unknown-utility"
          ? "choose a built-in utility or declare a matching theme utility alias and retry"
          : error.remedy,
      coreCode: error.code,
    });
  }
  return compiled.value.style;
}

function authorStylePatch(
  source: Readonly<Record<string, UIPropValue>>,
  label: string,
  allowStyleMetadata = false,
): AuthorStyle {
  assertKeys(source, allowStyleMetadata ? STYLE_KEYS : STYLE_PATCH_KEYS, label);
  const layout = optionalRecord(source.layout, `${label} layout`);
  const paint = optionalRecord(source.paint, `${label} paint`);
  const interaction = optionalRecord(source.interaction, `${label} interaction`);
  const glyphProfile = optionalString(source.glyphProfile, `${label} glyph profile`);
  if (glyphProfile !== undefined && glyphProfile !== "unicode" && glyphProfile !== "ascii") {
    throw styleValueError(`${label}.glyphProfile`, glyphProfile, "unicode or ascii");
  }
  return {
    ...(layout === undefined ? {} : { layout: authorLayout(layout, label) }),
    ...(paint === undefined ? {} : { paint: authorPaint(paint, label) }),
    ...(interaction === undefined ? {} : { interaction: authorInteraction(interaction, label) }),
    ...(glyphProfile === undefined ? {} : { glyphProfile }),
  };
}

function authorLayout(
  source: Readonly<Record<string, UIPropValue>>,
  label: string,
): NonNullable<AuthorStyle["layout"]> {
  assertKeys(source, LAYOUT_KEYS, `${label} layout`);
  const direction = optionalString(source.direction, `${label} direction`);
  if (direction !== undefined && direction !== "column" && direction !== "row") {
    throw styleValueError(`${label}.direction`, direction, "column or row");
  }
  const overflow = optionalString(source.overflow, `${label} overflow`);
  if (
    overflow !== undefined &&
    overflow !== "clip" &&
    overflow !== "scroll" &&
    overflow !== "visible"
  ) {
    throw styleValueError(`${label}.overflow`, overflow, "clip, scroll, or visible");
  }
  return {
    ...(direction === undefined ? {} : { direction }),
    ...(source.width === undefined ? {} : { width: authorLength(source.width, `${label} width`) }),
    ...(source.height === undefined
      ? {}
      : { height: authorLength(source.height, `${label} height`) }),
    ...(source.gap === undefined ? {} : { gap: requiredNumber(source.gap, `${label} gap`) }),
    ...(source.padding === undefined
      ? {}
      : { padding: requiredNumber(source.padding, `${label} padding`) }),
    ...(overflow === undefined ? {} : { overflow }),
    ...(source.minWidth === undefined
      ? {}
      : { minWidth: requiredNumber(source.minWidth, `${label} minWidth`) }),
    ...(source.minHeight === undefined
      ? {}
      : { minHeight: requiredNumber(source.minHeight, `${label} minHeight`) }),
  };
}

function authorPaint(
  source: Readonly<Record<string, UIPropValue>>,
  label: string,
): NonNullable<AuthorStyle["paint"]> {
  assertKeys(source, PAINT_KEYS, `${label} paint`);
  return {
    ...(source.foreground === undefined
      ? {}
      : { foreground: requiredString(source.foreground, `${label} foreground`) }),
    ...(source.background === undefined
      ? {}
      : { background: requiredString(source.background, `${label} background`) }),
    ...(source.emphasis === undefined
      ? {}
      : { emphasis: styleAttributes(source.emphasis, `${label} emphasis`) }),
    ...(source.border === undefined
      ? {}
      : { border: requiredString(source.border, `${label} border`) }),
    ...(source.truncate === undefined
      ? {}
      : { truncate: requiredBoolean(source.truncate, `${label} truncate`) }),
  };
}

function authorInteraction(
  source: Readonly<Record<string, UIPropValue>>,
  label: string,
): NonNullable<AuthorStyle["interaction"]> {
  assertKeys(source, INTERACTION_KEYS, `${label} interaction`);
  const pointerEvents = optionalString(source.pointerEvents, `${label} pointer events`);
  if (pointerEvents !== undefined && pointerEvents !== "auto" && pointerEvents !== "none") {
    throw styleValueError(`${label}.pointerEvents`, pointerEvents, "auto or none");
  }
  return {
    ...(source.disabled === undefined
      ? {}
      : { disabled: requiredBoolean(source.disabled, `${label} disabled`) }),
    ...(source.focusable === undefined
      ? {}
      : { focusable: requiredBoolean(source.focusable, `${label} focusable`) }),
    ...(pointerEvents === undefined ? {} : { pointerEvents }),
  };
}

function authorLength(value: UIPropValue, label: string): LengthValue {
  const source = recordValue(value);
  if (source === null) {
    throw styleValueError(label, value, "a bounded length object");
  }
  const kind = requiredString(source.kind, `${label} kind`);
  switch (kind) {
    case "auto":
      assertKeys(source, ["kind"], label);
      return { kind };
    case "cells":
      assertKeys(source, ["kind", "value"], label);
      return { kind, value: requiredNumber(source.value, `${label} cells`) };
    case "percent":
      assertKeys(source, ["kind", "basisPoints"], label);
      return { kind, basisPoints: requiredNumber(source.basisPoints, `${label} basis points`) };
    case "fraction":
      assertKeys(source, ["kind", "weight"], label);
      return { kind, weight: requiredNumber(source.weight, `${label} weight`) };
    default:
      throw styleValueError(`${label}.kind`, kind, "auto, cells, percent, or fraction");
  }
}

function utilityInput(value: UIPropValue | undefined): string | readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  const values = arrayValue(value);
  if (values === null) {
    throw styleValueError("style.utilities", value, "text or a text array");
  }
  return Object.freeze(values.map((item, index) => requiredString(item, `style utility ${index}`)));
}

function mergeUtilityInputs(
  className: string | undefined,
  utilities: string | readonly string[] | undefined,
): string | readonly string[] | undefined {
  if (className === undefined) return utilities;
  if (utilities === undefined) return className;
  return Object.freeze([...utilityTokens(className), ...utilityTokens(utilities)]);
}

function utilityTokens(value: string | readonly string[]): readonly string[] {
  return typeof value === "string"
    ? value.split(/\s+/u).filter((token) => token.length > 0)
    : value;
}

function stringArray(value: UIPropValue | undefined, label: string): readonly string[] | undefined {
  if (value === undefined) return undefined;
  const values = arrayValue(value);
  if (values === null) throw styleValueError(label, value, "a text array");
  return Object.freeze(values.map((item, index) => requiredString(item, `${label} ${index}`)));
}

function styleAttributes(
  value: UIPropValue | undefined,
  label: string,
): readonly StyleAttribute[] | undefined {
  const values = stringArray(value, label);
  if (values === undefined) return undefined;
  const attributes: StyleAttribute[] = [];
  for (const attribute of values) {
    if (
      attribute !== "bold" &&
      attribute !== "dim" &&
      attribute !== "inverse" &&
      attribute !== "italic" &&
      attribute !== "underline"
    ) {
      throw styleValueError(label, attribute, "bold, dim, inverse, italic, or underline");
    }
    attributes.push(attribute);
  }
  return Object.freeze(attributes);
}

function optionalRecord(
  value: UIPropValue | undefined,
  label: string,
): Readonly<Record<string, UIPropValue>> | undefined {
  if (value === undefined) return undefined;
  const source = recordValue(value);
  if (source === null) throw styleValueError(label, value, "a bounded object");
  return source;
}

function assertKeys(
  source: Readonly<Record<string, UIPropValue>>,
  allowed: readonly string[],
  label: string,
): void {
  for (const key of Object.keys(source)) {
    if (!allowed.includes(key)) {
      throw new UIStyleInputError({
        code: "style-unknown-key",
        path: `${label}.${key}`,
        expected: `one of ${allowed.join(", ")}`,
        received: key,
        remedy: `remove the unknown ${label} property or use a supported style key`,
      });
    }
  }
}

function optionalString(value: UIPropValue | undefined, label: string): string | undefined {
  if (value === undefined) return undefined;
  return requiredString(value, label);
}

function requiredString(value: UIPropValue | undefined, label: string): string {
  if (typeof value !== "string") throw styleValueError(label, value, "text");
  return value;
}

function requiredBoolean(value: UIPropValue | undefined, label: string): boolean {
  if (typeof value !== "boolean") throw styleValueError(label, value, "boolean");
  return value;
}

function requiredNumber(value: UIPropValue | undefined, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw styleValueError(label, value, "a safe integer");
  }
  return value;
}

function styleValueError(
  path: string,
  value: UIPropValue | undefined,
  expected: string,
): UIStyleInputError {
  return new UIStyleInputError({
    code: "style-invalid-value",
    path,
    expected,
    received: diagnosticValue(value),
    remedy: `replace ${path} with ${expected}`,
  });
}

function diagnosticValue(value: UIPropValue | undefined): string {
  if (value === undefined) return "missing";
  if (typeof value === "string") {
    const normalized = replaceTerminalControls(value);
    return /^[A-Za-z0-9@._:+/-]{1,128}$/u.test(normalized)
      ? normalized
      : `<string:${normalized.length}>`;
  }
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") {
    return String(value);
  }
  return Array.isArray(value) ? `<array:${value.length}>` : "<object>";
}

function replaceTerminalControls(value: string): string {
  let output = "";
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    output +=
      codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f) ? "�" : value.charAt(index);
  }
  return output;
}

function recordValue(value: UIPropValue | undefined): Readonly<Record<string, UIPropValue>> | null {
  return value !== undefined && isRecord(value) ? value : null;
}

function arrayValue(value: UIPropValue | undefined): readonly UIPropValue[] | null {
  return Array.isArray(value) ? value : null;
}

function isRecord(value: UIPropValue): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

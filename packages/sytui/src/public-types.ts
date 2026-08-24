/* Public facade contracts intentionally contain no package-internal imports. */
/** A bounded pair of Unicode and ASCII terminal representations for one glyph. */
export interface SytuiThemeGlyph {
  readonly unicode: string;
  readonly ascii: string;
}

export type SytuiStyleAttribute = "bold" | "dim" | "inverse" | "italic" | "underline";
export type SytuiColorDepth = "monochrome" | "ansi16" | "ansi256" | "truecolor";
export type SytuiThemeMode = "adaptive" | "dark" | "light";
export type SytuiStyleLength =
  | Readonly<{ readonly kind: "auto" }>
  | Readonly<{ readonly kind: "cells"; readonly value: number }>
  | Readonly<{ readonly kind: "percent"; readonly basisPoints: number }>
  | Readonly<{ readonly kind: "fraction"; readonly weight: number }>;

export interface SytuiAuthorStyle {
  readonly layout?: Readonly<{
    readonly direction?: "column" | "row";
    readonly width?: SytuiStyleLength;
    readonly height?: SytuiStyleLength;
    readonly gap?: number;
    readonly padding?: number;
    readonly overflow?: "clip" | "scroll" | "visible";
    readonly minWidth?: number;
    readonly minHeight?: number;
  }>;
  readonly paint?: Readonly<{
    readonly foreground?: string;
    readonly background?: string;
    readonly emphasis?: readonly SytuiStyleAttribute[];
    readonly border?: string;
    readonly truncate?: boolean;
  }>;
  readonly interaction?: Readonly<{
    readonly disabled?: boolean;
    readonly focusable?: boolean;
    readonly pointerEvents?: "auto" | "none";
  }>;
  readonly glyphProfile?: "unicode" | "ascii";
}

export interface SytuiStylePredicate {
  readonly state?: Readonly<{
    readonly focus?: boolean;
    readonly focusWithin?: boolean;
    readonly hover?: boolean;
    readonly selected?: boolean;
    readonly active?: boolean;
    readonly disabled?: boolean;
  }>;
  readonly capabilities?: Readonly<{
    readonly colorDepth?: SytuiColorDepth;
    readonly mouse?: boolean;
    readonly reducedMotion?: boolean;
  }>;
  readonly conditions?: readonly string[];
}

export interface SytuiStyleVariant {
  readonly name?: string;
  readonly when: SytuiStylePredicate;
  readonly style: SytuiAuthorStyle;
}

export interface SytuiStyleRecipe {
  readonly base?: SytuiAuthorStyle;
  readonly variants?: readonly SytuiStyleVariant[];
  readonly compoundVariants?: readonly SytuiStyleVariant[];
}

export interface SytuiThemeBranch {
  readonly tokens?: Readonly<Record<string, string>>;
  readonly glyphs?: Readonly<Record<string, SytuiThemeGlyph>>;
}

/** Declarative theme data accepted by the public facade. */
export interface SytuiTheme {
  readonly id: string;
  readonly mode: SytuiThemeMode;
  readonly colorDepth: SytuiColorDepth;
  readonly tokens: Readonly<Record<string, string>>;
  readonly tokenAliases?: Readonly<Record<string, string>>;
  readonly utilityAliases?: Readonly<Record<string, string>>;
  readonly glyphs: Readonly<Record<string, SytuiThemeGlyph>>;
  readonly branches?: Readonly<{
    readonly dark?: SytuiThemeBranch;
    readonly light?: SytuiThemeBranch;
  }>;
  readonly recipes?: Readonly<Record<string, SytuiStyleRecipe>>;
}

/** Built-in semantic token names used by the Tailwind-like utility vocabulary. */
export type SytuiStyleTokenName =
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

type SytuiStyleVariantPrefix =
  | "focus"
  | "focus-within"
  | "hover"
  | "selected"
  | "active"
  | "disabled"
  | "mono"
  | "ansi16"
  | "ansi256"
  | "truecolor"
  | "mouse"
  | "reduced-motion"
  | `@${string}`;

/** One statically discoverable utility accepted by facade-owned components. */
export type SytuiStyleUtilityToken<TokenName extends string = SytuiStyleTokenName> =
  | "row"
  | "col"
  | "grow"
  | `gap-${number}`
  | `p-${number}`
  | `w-${number}`
  | `h-${number}`
  | `min-w-${number}`
  | `min-h-${number}`
  | "overflow-clip"
  | "overflow-scroll"
  | "overflow-visible"
  | SytuiStyleAttribute
  | "truncate"
  | "disabled"
  | `fg-${TokenName}`
  | `text-${TokenName}`
  | `bg-${TokenName}`
  | `border-${TokenName}`;

type SytuiStyleUtilityAlias<AliasName extends string> =
  | AliasName
  | `${SytuiStyleVariantPrefix}:${AliasName}`
  | `${SytuiStyleVariantPrefix}:${SytuiStyleVariantPrefix}:${AliasName}`;

/**
 * Bounded Tailwind-like class text for facade-owned component contracts.
 * Runtime-defined theme aliases remain available through {@link cx}.
 */
export type SytuiStyleClassName<
  TokenName extends string = SytuiStyleTokenName,
  AliasName extends string = never,
> =
  | SytuiStyleUtilityToken<TokenName>
  | SytuiStyleUtilityAlias<AliasName>
  | `${SytuiStyleVariantPrefix}:${SytuiStyleUtilityToken<TokenName>}`
  | `${SytuiStyleVariantPrefix}:${SytuiStyleVariantPrefix}:${SytuiStyleUtilityToken<TokenName>}`
  | `${SytuiStyleUtilityToken<TokenName>} ${string}`
  | `${SytuiStyleUtilityAlias<AliasName>} ${string}`
  | `${SytuiStyleVariantPrefix}:${SytuiStyleUtilityToken<TokenName>} ${string}`
  | `${SytuiStyleVariantPrefix}:${SytuiStyleVariantPrefix}:${SytuiStyleUtilityToken<TokenName>} ${string}`
  | SytuiComposedClassName;

/** Structural brand shared by source and packed declaration graphs. */
export type SytuiComposedClassName = string & {
  readonly __sytuiComposedClassName: true;
};

/** Conditional class values accepted by the facade's {@link cx} helper. */
export type SytuiClassNameValue =
  | string
  | false
  | null
  | undefined
  | readonly SytuiClassNameValue[];

/** Host-neutral terminal viewport supplied to source renders. */
export interface UIViewport {
  readonly columns: number;
  readonly rows: number;
}

/** Host-neutral context supplied to source renders. */
export interface RenderContext {
  readonly viewport: UIViewport;
}

/** Familiar alias for callers that prefer an app-specific context name. */
export type AppRenderContext = RenderContext;

export type SytuiUIElementKind =
  | "custom-surface"
  | "fragment"
  | "input"
  | "overlay"
  | "portal"
  | "scroll-area"
  | "text"
  | "view";
export type SytuiUIPropValue =
  | boolean
  | bigint
  | null
  | number
  | string
  | readonly SytuiUIPropValue[]
  | Readonly<{ readonly [key: string]: SytuiUIPropValue }>;

/** Child values accepted by facade-owned components before JSX normalization. */
export type UIChild = UIElement | boolean | null | number | string | bigint | readonly UIChild[];

/** Immutable element shape accepted by the facade's TSX and source APIs. */
export interface UIElement {
  readonly kind: SytuiUIElementKind;
  readonly key: string | null;
  readonly props: Readonly<{ readonly [key: string]: SytuiUIPropValue }>;
  readonly children: readonly UIElement[];
}

/** Typed component authoring function for custom facade-owned components. */
export type UIComponent<Props extends object = object> = (props: Props) => UIElement;

/** State source contract used by the high-level facade. */
export interface AppSource<State> {
  getSnapshot(): State;
  subscribe(listener: () => void): () => void;
  render(state: State, context?: RenderContext): UIElement;
  dispose(): void;
}

export interface SytuiKeyStroke {
  readonly key: string;
  readonly modifiers?: readonly ("alt" | "control" | "meta" | "shift")[];
}

/** A bounded phase carried by a semantic pointer command. */
export type SytuiPointerPhase = "cancel" | "move" | "press" | "release" | "wheel";

/** Physical source for a normalized pointer sample. */
export type SytuiPointerDevice = "mouse" | "pen" | "touch" | "trackpad" | "unknown";

/** Contact admission policy carried by a pointer sample. */
export type SytuiPointerContactPolicy = "multi-contact" | "single-primary";

/** Direction of a terminal wheel sample after host normalization. */
export type SytuiPointerWheelDirection = "down" | "left" | "right" | "up";

/** Axis or axes represented by a wheel sample. */
export type SytuiPointerAxis = "both" | "horizontal" | "none" | "vertical";

/** Terminal-native pointer metadata preserved on command invocations. */
export interface SytuiPointerMetadata {
  readonly phase: SytuiPointerPhase;
  readonly column: number;
  readonly row: number;
  readonly deltaColumn: number;
  readonly deltaRow: number;
  readonly modifiers: readonly ("alt" | "control" | "meta" | "shift")[];
  /** Stable host-assigned identity; legacy callers default to zero. */
  readonly pointerId?: number;
  /** Physical source; legacy callers default to `mouse`. */
  readonly device?: SytuiPointerDevice;
  /** Whether this is the primary contact in the source stream. */
  readonly isPrimary?: boolean;
  /** Number of simultaneously observed contacts, when known. */
  readonly contactCount?: number;
  /** Explicit policy for simultaneous contacts. */
  readonly contactPolicy?: SytuiPointerContactPolicy;
  /** Present for wheel commands after facade normalization. */
  readonly axis?: SytuiPointerAxis;
}

/** Pointer metadata exposed to application action handlers. */
export interface SytuiActionPointerMetadata {
  readonly phase: SytuiPointerPhase;
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  readonly deltaColumn?: number;
  readonly deltaRow?: number;
  readonly axis?: SytuiPointerAxis;
  readonly modifiers: readonly ("alt" | "control" | "meta" | "shift")[];
  readonly pointerId?: number;
  readonly device?: SytuiPointerDevice;
  readonly isPrimary?: boolean;
  readonly contactCount?: number;
  readonly contactPolicy?: SytuiPointerContactPolicy;
  readonly wheel?: Readonly<{
    readonly axis: SytuiPointerAxis;
    readonly direction: SytuiPointerWheelDirection;
    readonly delta: number;
    readonly deltaColumn: number;
    readonly deltaRow: number;
  }>;
}

/** Immutable, terminal-safe link facts delivered to an app-owned opener. */
export interface SytuiActionLinkMetadata {
  readonly uri: string;
  readonly display: string;
}

/** Action context delivered by facade-managed semantic action handlers. */
export interface UIActionContext {
  readonly nodeId: string;
  readonly actionId: string;
  readonly commandId: string;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  /** Aborted when the owning application begins teardown. */
  readonly signal?: AbortSignal;
  readonly key?: string;
  readonly modifiers?: readonly ("alt" | "control" | "meta" | "shift")[];
  readonly sequence?: readonly SytuiKeyStroke[];
  readonly gesture?: "activate" | "context" | "drag" | "scroll";
  readonly button?: "auxiliary" | "primary" | "secondary" | null;
  /** Present only for a current semantic link with a validated URI and label. */
  readonly link?: SytuiActionLinkMetadata;
  /** Coordinates and motion captured with the command-producing pointer receipt. */
  readonly pointer?: SytuiActionPointerMetadata;
}

/** Lifecycle context supplied to asynchronous interaction and action callbacks. */
export interface SytuiInteractionContext {
  readonly signal: AbortSignal;
}

export type UIActionHandler = (
  context: UIActionContext,
  interaction?: SytuiInteractionContext,
) => void | Promise<void>;

/** Style capabilities and terminal preferences applied to rendered frames. */
export interface StyleEnvironment {
  readonly colorScheme?: "dark" | "light";
  readonly colorDepth?: SytuiColorDepth;
  readonly mouse?: boolean;
  readonly reducedMotion?: boolean;
  readonly noColor?: boolean;
  readonly ascii?: boolean;
}

export type SytuiInputModifier = "shift" | "alt" | "ctrl" | "meta";
export type SytuiInputKeyEventType = "press" | "repeat" | "release";
export type SytuiInputStringKind = "osc" | "dcs" | "apc";
/** Native IME phases carried without guessing terminal key sequences. */
export type SytuiInputCompositionPhase = "start" | "update" | "end" | "cancel";
export type SytuiInputSignal =
  | "interrupt"
  | "terminate"
  | "quit"
  | "hangup"
  | "suspend"
  | "window-change";
export type SytuiInputErrorCode =
  | "SYTUI_INPUT_INVALID_TIMESTAMP"
  | "SYTUI_INPUT_MALFORMED_UTF8"
  | "SYTUI_INPUT_MALFORMED_CONTROL"
  | "SYTUI_INPUT_SEQUENCE_TIMEOUT"
  | "SYTUI_INPUT_LIMIT_EXCEEDED"
  | "SYTUI_INPUT_ROUTE_TAIL_QUARANTINED"
  | "SYTUI_INPUT_TRUNCATED";
export interface SytuiInputEventBase {
  readonly routeGeneration: string;
}
export interface SytuiInputKeyEvent extends SytuiInputEventBase {
  readonly type: "key";
  readonly key: string;
  readonly modifiers: readonly SytuiInputModifier[];
  readonly eventType?: SytuiInputKeyEventType;
  readonly shiftedKey?: string;
  readonly baseLayoutKey?: string;
  readonly text?: string;
}
export interface SytuiInputTextEvent extends SytuiInputEventBase {
  readonly type: "text";
  readonly text: string;
  /** Marks native IME text rather than ordinary associated text. */
  readonly composition?: SytuiInputCompositionPhase;
  /** Preedit text, when the host supplies explicit composition metadata. */
  readonly preedit?: string;
  /** UTF-16 caret offset within the preedit, when supplied. */
  readonly compositionCursor?: number;
  /** UTF-16 selected-range start within the preedit, when supplied. */
  readonly selectionStart?: number;
  /** UTF-16 selected-range end within the preedit, when supplied. */
  readonly selectionEnd?: number;
  readonly sourceKeyEvent?: SytuiInputKeyEvent;
}
export interface SytuiInputPasteEvent extends SytuiInputEventBase {
  readonly type: "paste";
  readonly text: string;
}
export interface SytuiInputMouseEvent extends SytuiInputEventBase {
  readonly type: "mouse";
  readonly action: "cancel" | "press" | "release" | "move" | "wheel";
  readonly button: "none" | "primary" | "middle" | "secondary";
  readonly column: number;
  readonly row: number;
  /** Horizontal wheel delta; zero is supplied by the facade for vertical-only wheels. */
  readonly deltaColumn?: -1 | 0 | 1;
  /** Vertical wheel delta; defaults to `delta` for legacy host events. */
  readonly deltaRow?: -1 | 0 | 1;
  /** Derived wheel axis, supplied by the facade callback and receipt boundary. */
  readonly axis?: SytuiPointerAxis;
  readonly delta: -1 | 0 | 1;
  readonly modifiers: readonly SytuiInputModifier[];
  /** Physical source; omitted only on legacy hand-authored events. */
  readonly device?: SytuiPointerDevice;
  /** Stable host-assigned identity; legacy events default to zero. */
  readonly pointerId?: number;
  /** Whether this is the primary contact in the source stream. */
  readonly isPrimary?: boolean;
  /** Number of simultaneous contacts observed by the host. */
  readonly contactCount?: number;
  /** Explicit admission policy for simultaneous contacts. */
  readonly contactPolicy?: SytuiPointerContactPolicy;
}

/** Fully normalized pointer event delivered by a host bridge. */
export type SytuiInputPointerEvent = SytuiInputMouseEvent &
  Readonly<{
    readonly device: SytuiPointerDevice;
    readonly pointerId: number;
    readonly isPrimary: boolean;
    readonly contactCount: number;
    readonly contactPolicy: SytuiPointerContactPolicy;
  }>;
export interface SytuiInputFocusEvent extends SytuiInputEventBase {
  readonly type: "focus";
  readonly focused: boolean;
}
export interface SytuiInputReplyEvent extends SytuiInputEventBase {
  readonly type: "reply";
  readonly kind: SytuiInputStringKind | "csi" | "ss3";
  readonly command: string;
  readonly payload: string;
}
export interface SytuiInputControlEvent extends SytuiInputEventBase {
  readonly type: "control";
  readonly kind: "csi" | "ss3" | SytuiInputStringKind | "c0";
  readonly command: string;
  readonly recognized: boolean;
}
export interface SytuiInputResizeEvent extends SytuiInputEventBase {
  readonly type: "resize";
  readonly columns: number;
  readonly rows: number;
}
export interface SytuiInputSignalEvent extends SytuiInputEventBase {
  readonly type: "signal";
  readonly signal: SytuiInputSignal;
}
export interface SytuiInputEofEvent extends SytuiInputEventBase {
  readonly type: "eof";
}
export interface SytuiInputErrorEvent extends SytuiInputEventBase {
  readonly type: "error";
  readonly code: SytuiInputErrorCode;
  readonly class: "invalid-input" | "resource-limit" | "stale-generation";
  readonly terminalOutcome: "rejected" | "unavailable";
  readonly retryability: "after-correction" | "never";
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
}

/** Lossless, discriminated input events accepted by the facade. */
export type SytuiInputEvent =
  | SytuiInputKeyEvent
  | SytuiInputTextEvent
  | SytuiInputPasteEvent
  | SytuiInputMouseEvent
  | SytuiInputFocusEvent
  | SytuiInputReplyEvent
  | SytuiInputControlEvent
  | SytuiInputResizeEvent
  | SytuiInputSignalEvent
  | SytuiInputEofEvent
  | SytuiInputErrorEvent;

export type SytuiNodeId = bigint;
export type SytuiVisualLayer = "chrome" | "content" | "modal" | "popover" | "system";
export interface SytuiInteractionError {
  readonly code: string;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly severity: "error";
  readonly redacted: true;
}
export type SytuiInteractionResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: SytuiInteractionError }>;
export type SytuiCommandSource =
  | "host-safety"
  | "modal-scope"
  | "explicit-user"
  | "focused-component"
  | "ancestor"
  | "application"
  | "library";
export interface SytuiCommandContext {
  readonly focusedNodeId: SytuiNodeId | null;
  readonly modalScopeId: string | null;
  readonly focusScopeId?: string | null;
  readonly selectedNodeIds: readonly SytuiNodeId[];
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  readonly values?: Readonly<Record<string, boolean | number | string>>;
}
export interface SytuiCommandDefinition {
  readonly id: string;
  readonly actionId?: bigint;
  readonly title: string;
  readonly source: SytuiCommandSource;
  /** Stable inspection layer; defaults to the command source. */
  readonly layer?: string;
  /** Restrict dispatch and inspection to a semantic focus scope. */
  readonly focusScopeId?: string | null;
  readonly targetId?: SytuiNodeId | null;
  readonly contextDomain?: string;
  readonly contextPredicate?: (context: SytuiCommandContext) => boolean;
  readonly argumentSchema?: Readonly<{
    readonly fields: readonly Readonly<{
      readonly name: string;
      readonly kind: "boolean" | "number" | "string";
      readonly required: boolean;
      readonly enumValues?: readonly string[];
    }>[];
  }>;
  readonly keyboardRoutes?: readonly Readonly<{
    readonly keys?: readonly SytuiKeyStroke[];
    readonly sequence?: readonly SytuiKeyStroke[];
  }>[];
  readonly pointerRoutes?: readonly Readonly<{
    readonly gesture: "activate" | "context" | "drag" | "scroll";
    readonly button?: "auxiliary" | "primary" | "secondary" | null;
  }>[];
  readonly disabled?: boolean;
}

/** A human-readable application keymap command definition. */
export type SytuiKeymapCommandSpec = Omit<SytuiCommandDefinition, "keyboardRoutes"> & {
  readonly keys: string | readonly string[];
};

/** A named keymap layer with explicit ownership. */
export interface SytuiKeymapLayerSpec {
  readonly id: string;
  readonly commands: readonly SytuiKeymapCommandSpec[];
}

export interface SytuiKeymapDocument {
  readonly layers: readonly SytuiKeymapLayerSpec[];
}

export type SytuiKeymapInput = readonly SytuiKeymapCommandSpec[] | SytuiKeymapDocument;

export interface SytuiKeymapCompileOptions {
  readonly maxCommands?: number;
  readonly maxBindings?: number;
  readonly maxLayers?: number;
  /** Prefix overlaps can be retained as diagnostics or rejected at admission. */
  readonly prefixConflicts?: "allow" | "diagnose" | "reject";
  /** Maximum wait for an incomplete multi-stroke route, in milliseconds. */
  readonly timeoutMs?: number;
}

export interface SytuiKeymapLegendRoute {
  readonly signature: string;
  readonly display: string;
  readonly sequence: readonly SytuiKeyStroke[];
  readonly multiStroke: boolean;
}

export interface SytuiKeymapLegendEntry {
  readonly commandId: string;
  readonly label: string;
  readonly source: SytuiCommandSource;
  readonly layer: string;
  readonly targetId: SytuiNodeId | null | undefined;
  readonly disabled: boolean;
  readonly routes: readonly SytuiKeymapLegendRoute[];
  readonly active?: boolean;
}

export interface SytuiKeymapBinding {
  readonly commandId: string;
  readonly source: SytuiCommandSource;
  readonly layer: string;
  readonly signature: string;
  readonly sequence: readonly SytuiKeyStroke[];
  readonly disabled: boolean;
}

export interface SytuiKeymapLayer {
  readonly id: string;
  readonly source: SytuiCommandSource;
  readonly precedence: number;
  readonly active: boolean;
  readonly commandIds: readonly string[];
  readonly commands: readonly SytuiCommandDefinition[];
  readonly bindings: readonly SytuiKeymapBinding[];
}

export interface SytuiKeymapConflictDiagnostic {
  readonly input: "keyboard" | "pointer";
  readonly signature: string;
  readonly winner: string;
  readonly loser: string;
  readonly winnerSource: SytuiCommandSource;
  readonly loserSource: SytuiCommandSource;
  readonly kind?: "exact" | "prefix";
  readonly conflictingSignature?: string;
}

/** Shared inspection projection for keyboard legends and command palettes. */
export interface SytuiKeymapInspection {
  readonly revision: number;
  readonly layers: readonly SytuiKeymapLayer[];
  readonly legend: readonly SytuiKeymapLegendEntry[];
  readonly palette: readonly SytuiKeymapLegendEntry[];
  readonly diagnostics: readonly SytuiKeymapConflictDiagnostic[];
  readonly timeoutMs: number;
  readonly truncated: boolean;
}

export interface SytuiCompiledKeymap {
  readonly commands: readonly SytuiCommandDefinition[];
  readonly inspection: SytuiKeymapInspection;
  readonly timeoutMs: number;
  inspect(context?: SytuiCommandContext): SytuiKeymapInspection;
}

export type SytuiKeySequenceInput = string | readonly SytuiKeyStroke[];

export interface SytuiCanonicalKeySequence {
  readonly input: string;
  readonly signature: string;
  readonly display: string;
  readonly sequence: readonly SytuiKeyStroke[];
}
export interface SytuiCommandInvocation {
  readonly commandId: string;
  readonly actionId: string | null;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  readonly targetId: SytuiNodeId | null;
  readonly arguments: Readonly<Record<string, boolean | number | string | null>>;
  readonly key?: string;
  readonly modifiers?: readonly ("alt" | "control" | "meta" | "shift")[];
  readonly sequence?: readonly SytuiKeyStroke[];
  readonly gesture?: "activate" | "context" | "drag" | "scroll";
  readonly button?: "auxiliary" | "primary" | "secondary" | null;
  /** Terminal pointer metadata captured when this command was matched. */
  readonly pointer?: SytuiPointerMetadata;
}
export interface SytuiFocusScopeDefinition {
  readonly id: string;
  readonly nodeIds: readonly SytuiNodeId[];
  readonly modal?: boolean;
  readonly inert?: boolean;
  readonly parentId?: string | null;
  readonly invokerId?: SytuiNodeId | null;
  readonly directional?: Readonly<Record<string, SytuiNodeId>>;
}
export interface SytuiInteractionRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}
export interface SytuiHitRegion {
  readonly targetId: SytuiNodeId;
  readonly ownerId: SytuiNodeId;
  readonly rect: SytuiInteractionRect;
  readonly clipRect?: SytuiInteractionRect | null;
  readonly ownerSpan?: SytuiInteractionRect | null;
  readonly scrollOffset?: Readonly<{ readonly column: number; readonly row: number }>;
  readonly layer: SytuiVisualLayer;
  readonly paintOrder: number;
  readonly visible: boolean;
  readonly pointerEvents: "auto" | "none";
  readonly disabled?: boolean;
}
export interface SytuiInteractionTarget {
  readonly nodeId: SytuiNodeId;
  readonly parentId: SytuiNodeId | null;
  readonly layer: SytuiVisualLayer;
  readonly visible: boolean;
  readonly pointerEvents: "auto" | "none";
  readonly focusable: boolean;
  readonly disabled: boolean;
}
export interface SytuiSceneRenderCommandTarget {
  readonly commandId: string;
  readonly semanticCommandId: string;
  readonly actionId: bigint;
  readonly nodeId: SytuiNodeId;
}
export interface SytuiEventDispatchResult {
  readonly event: Readonly<{
    readonly kind: "keyboard" | "pointer" | "programmatic" | "wheel";
    readonly targetId: SytuiNodeId;
    readonly currentTargetId: SytuiNodeId;
    readonly phase: "capture" | "target" | "bubble";
    readonly defaultPrevented: boolean;
    readonly propagationStopped: boolean;
    readonly immediatePropagationStopped: boolean;
  }>;
  readonly path: readonly SytuiNodeId[];
}
export interface SytuiKeyboardOutcome {
  readonly targetId: SytuiNodeId | null;
  readonly command: SytuiCommandInvocation | null;
  readonly event: SytuiEventDispatchResult | null;
  readonly handled: boolean;
}
export interface SytuiPointerOutcome {
  readonly targetId: SytuiNodeId | null;
  readonly ownerId: SytuiNodeId | null;
  readonly activated: boolean;
  readonly cancelled: boolean;
  readonly captured: boolean;
  readonly event: SytuiEventDispatchResult | null;
}

export interface SytuiSceneRenderParent {
  readonly childId: SytuiNodeId;
  readonly parentId: SytuiNodeId | null;
}

export type SytuiUint64String = string;
export interface SytuiAccessibilityNode {
  readonly id: SytuiUint64String;
  readonly parentId: SytuiUint64String | null;
  readonly role:
    | "application"
    | "alert"
    | "button"
    | "checkbox"
    | "chart"
    | "cell"
    | "columnheader"
    | "combobox"
    | "dialog"
    | "document"
    | "form"
    | "grid"
    | "heading"
    | "link"
    | "listbox"
    | "list"
    | "listitem"
    | "log"
    | "menu"
    | "menuitem"
    | "option"
    | "progressbar"
    | "radio"
    | "region"
    | "row"
    | "separator"
    | "status"
    | "switch"
    | "tab"
    | "tablist"
    | "tabpanel"
    | "textbox"
    | "toolbar"
    | "tree"
    | "treeitem";
  readonly name: string;
  readonly description: string | null;
  readonly value: string | null;
  readonly state: Readonly<{
    readonly checked: boolean | null;
    readonly disabled: boolean;
    readonly expanded: boolean | null;
    readonly selected: boolean;
  }>;
  readonly relationships: readonly SytuiUint64String[];
  readonly actions: readonly ("activate" | "decrement" | "focus" | "increment" | "set-value")[];
  readonly textRange: Readonly<{ readonly start: number; readonly end: number }> | null;
  readonly bounds: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
    readonly coordinateSpace: "surface-cells";
  }> | null;
  readonly redacted: boolean;
}
export interface SytuiAccessibilitySnapshot {
  readonly spec: Readonly<{ readonly contractId: "accessibility"; readonly revision: "0.4" }>;
  readonly sessionGeneration: SytuiUint64String;
  readonly revision: SytuiUint64String;
  readonly focusedNodeId: SytuiUint64String | null;
  readonly nodes: readonly SytuiAccessibilityNode[];
  readonly textualProjection: readonly Readonly<{
    readonly nodeId: SytuiUint64String;
    readonly order: number;
    readonly text: string;
  }>[];
  readonly liveUpdates: readonly Readonly<{
    readonly nodeId: SytuiUint64String;
    readonly politeness: "assertive" | "polite";
    readonly text: string;
  }>[];
  readonly fullResync: boolean;
}
export interface SytuiCellStyleRecord {
  readonly id: SytuiUint64String;
  readonly foreground: string;
  readonly background: string;
  readonly attributes: readonly SytuiStyleAttribute[];
}
export interface SytuiCellLinkRecord {
  readonly id: SytuiUint64String;
  readonly uri: string;
}
export interface SytuiOwnerSpan {
  readonly id: SytuiUint64String;
  readonly row: number;
  readonly startColumn: number;
  readonly width: number;
  readonly text: string;
  readonly styleId: SytuiUint64String;
  readonly linkId: SytuiUint64String | null;
  readonly semanticOwner: SytuiUint64String;
  readonly hitOwner: SytuiUint64String | null;
  readonly sourceStart: number | null;
  readonly sourceEnd: number | null;
}
export type SytuiFrameCell =
  | Readonly<{
      readonly kind: "empty";
      readonly styleId: SytuiUint64String;
      readonly linkId: SytuiUint64String | null;
    }>
  | Readonly<{ readonly kind: "head"; readonly spanId: SytuiUint64String }>
  | Readonly<{
      readonly kind: "continuation";
      readonly spanId: SytuiUint64String;
      readonly headOffset: number;
    }>;
export interface SytuiCellFrame {
  readonly spec: Readonly<{ readonly contractId: "CellFrame"; readonly revision: "0.2" }>;
  readonly frameId: SytuiUint64String;
  readonly sceneRevision: SytuiUint64String;
  readonly columns: number;
  readonly rows: number;
  readonly unicodeProfileHash: SytuiUint64String;
  readonly themeProfileHash: SytuiUint64String;
  readonly cursor: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly visible: boolean;
    readonly shape: "bar" | "block" | "underline";
  }> | null;
  readonly styles: readonly SytuiCellStyleRecord[];
  readonly links: readonly SytuiCellLinkRecord[];
  readonly spans: readonly SytuiOwnerSpan[];
  readonly cells: readonly SytuiFrameCell[];
  readonly frameHash: SytuiUint64String;
}

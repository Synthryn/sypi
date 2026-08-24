import type {
  InputInteractionHandlerResult,
  InputInteractionReceipt,
  InputKeyEvent,
  InputMouseAction,
  InputMouseButton,
  InputModifier,
  InputPasteEvent,
  InputResizeEvent,
  InputTextEvent,
} from "@sytui/host-node";
import type {
  CommandInvocation,
  InputCursorSelection,
  SceneRenderInteraction,
  SceneRenderResult,
  StyleEnvironment,
  StyleTheme,
  UnicodeProfileId,
} from "@sytui/core";
import type {
  AccessibilitySnapshot,
  AccessibilityNode,
  CellFrame,
  SemanticSnapshot,
  SceneSnapshot,
} from "@sytui/spec";
import type {
  AppSource,
  UIActionHandler,
  UIActionRegistry,
  UIComponent,
  UIElement,
} from "@sytui/jsx";
import type { TextInputController } from "@sytui/controllers";

export interface ComponentTestViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface ComponentTestInputBinding {
  readonly nodeId: bigint;
  readonly controller: TextInputController;
  readonly multiline?: boolean;
}

export type ComponentTestInputHandler<Event> = (
  event: Event,
) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>;

/** Controls whether semantic commands must have an executable test handler. */
export type ComponentTestActionPolicy = "strict" | "allow-unmanaged";

export interface ComponentTestRendererOptions {
  readonly viewport?: ComponentTestViewport;
  readonly sessionGeneration?: bigint;
  readonly routeGeneration?: string;
  readonly unicodeProfile?: UnicodeProfileId;
  readonly themeProfileHash?: string;
  readonly theme?: StyleTheme;
  readonly styleEnvironment?: StyleEnvironment;
  readonly inputSelection?: InputCursorSelection | null;
  readonly focusedNodeId?: bigint | null;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly actions?: Readonly<Record<string, UIActionHandler>>;
  readonly actionRegistry?: UIActionRegistry;
  /** Strict by default; allow-unmanaged is intended for render-only tests. */
  readonly actionPolicy?: ComponentTestActionPolicy;
  readonly inputBindings?: readonly ComponentTestInputBinding[];
  readonly onCommand?: (command: CommandInvocation) => void | Promise<void>;
  readonly onKey?: ComponentTestInputHandler<InputKeyEvent>;
  readonly onText?: ComponentTestInputHandler<InputTextEvent>;
  readonly onPaste?: ComponentTestInputHandler<InputPasteEvent>;
  readonly onResize?: (event: InputResizeEvent) => void | Promise<void>;
}

export interface ComponentTestOutput {
  readonly scene: SceneSnapshot;
  /** The closed events contract projection for semantic assertions. */
  readonly semantic: SemanticSnapshot;
  readonly semanticSnapshot: SemanticSnapshot;
  readonly accessibility: AccessibilitySnapshot;
  readonly frame: CellFrame;
  readonly cellFrame: CellFrame;
  readonly interaction: SceneRenderInteraction;
  readonly rendered: SceneRenderResult;
}

export interface ComponentTestSnapshot {
  readonly status: "active" | "disposed" | "failed";
  readonly revision: bigint;
  readonly output: ComponentTestOutput | null;
  readonly error: ComponentTestError | null;
}

export type ComponentTestErrorCode =
  | "component-test-disposed"
  | "component-test-invalid-input"
  | "component-test-render-failed"
  | "component-test-interaction-failed";

export interface ComponentTestError {
  readonly code: ComponentTestErrorCode;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly cause: Readonly<{
    readonly kind: "error" | "unknown";
    readonly name: string;
    readonly message: string | null;
    readonly redacted: true;
  }> | null;
  readonly redacted: true;
}

export type ComponentTestResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: ComponentTestError }>;

export type ComponentTestInput<State = unknown> = UIElement | UIComponent | AppSource<State>;

export interface ComponentTestUserEvent {
  keyboard(
    input:
      | string
      | Readonly<{ readonly key: string; readonly modifiers?: readonly InputModifier[] }>,
  ): Promise<ComponentTestResult<InputInteractionReceipt>>;
  /** Send a bounded text input event through the focused application route. */
  type(text: string): Promise<ComponentTestResult<InputInteractionReceipt>>;
  /** Replace the focused bound text input value through its user-edit route. */
  fill(text: string): Promise<ComponentTestResult<InputInteractionReceipt>>;
  paste(text: string): Promise<ComponentTestResult<InputInteractionReceipt>>;
  text(text: string): Promise<ComponentTestResult<InputInteractionReceipt>>;
  pointer(input: ComponentTestPointerInput): Promise<ComponentTestResult<InputInteractionReceipt>>;
  click(
    column: number,
    row: number,
    options?: Readonly<{
      readonly button?: Exclude<InputMouseButton, "none">;
      readonly modifiers?: readonly InputModifier[];
    }>,
  ): Promise<ComponentTestResult<InputInteractionReceipt>>;
  /** Click the center of an accessibility-backed match with visible bounds. */
  clickTarget(
    target: ComponentTestScreenMatch,
    options?: Readonly<{
      readonly button?: Exclude<InputMouseButton, "none">;
      readonly modifiers?: readonly InputModifier[];
    }>,
  ): Promise<ComponentTestResult<InputInteractionReceipt>>;
  resize(
    input: ComponentTestViewport | number,
    rows?: number,
  ): Promise<ComponentTestResult<InputInteractionReceipt>>;
  flush(): Promise<ComponentTestResult<ComponentTestOutput>>;
  idle(): Promise<ComponentTestResult<null>>;
}

export type ComponentTestTextMatcher = string | RegExp;

export interface ComponentTestTextQueryOptions {
  /** String matchers are exact by default; set false for a substring match. */
  readonly exact?: boolean;
}

export interface ComponentTestRoleQueryOptions {
  readonly name?: ComponentTestTextMatcher;
}

/** A node admitted by the accessibility projection, or a visible text fallback. */
export interface ComponentTestScreenMatch {
  readonly nodeId: string | null;
  readonly role: AccessibilityNode["role"] | null;
  readonly name: string | null;
  readonly text: string;
  readonly node: AccessibilityNode | null;
}

export interface ComponentTestWaitOptions {
  /** Maximum number of microtask-bounded attempts. */
  readonly attempts?: number;
}

export interface ComponentTestWaitForTextOptions
  extends ComponentTestTextQueryOptions, ComponentTestWaitOptions {}

export interface ComponentTestScreen {
  /** Current visible text projection, without trailing blank rows or columns. */
  readonly text: string;
  captureText(): string;
  getByText(
    text: ComponentTestTextMatcher,
    options?: ComponentTestTextQueryOptions,
  ): ComponentTestScreenMatch;
  queryByText(
    text: ComponentTestTextMatcher,
    options?: ComponentTestTextQueryOptions,
  ): ComponentTestScreenMatch | null;
  queryByRole(
    role: AccessibilityNode["role"],
    options?: ComponentTestRoleQueryOptions,
  ): ComponentTestScreenMatch | null;
  getByRole(
    role: AccessibilityNode["role"],
    options?: ComponentTestRoleQueryOptions,
  ): ComponentTestScreenMatch;
  waitFor<Value>(
    assertion: () => Value | Promise<Value>,
    options?: ComponentTestWaitOptions,
  ): Promise<Value>;
  waitForText(
    text: ComponentTestTextMatcher,
    options?: ComponentTestWaitForTextOptions,
  ): Promise<ComponentTestScreenMatch>;
}

export interface ComponentTestPointerInput {
  readonly column: number;
  readonly row: number;
  readonly action?: InputMouseAction;
  readonly button?: InputMouseButton;
  readonly delta?: -1 | 0 | 1;
  readonly modifiers?: readonly InputModifier[];
}

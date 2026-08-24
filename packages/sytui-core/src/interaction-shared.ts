export type ActionId = bigint;
export type NodeId = bigint;

export const MAX_INTERACTION_COMMANDS = 4_096;
export const MAX_INTERACTION_BINDINGS = 8_192;
export const MAX_INTERACTION_TARGETS = 65_536;
export const MAX_INTERACTION_DEPTH = 256;
export const MAX_FOCUS_SCOPES = 256;
export const MAX_ESCAPE_ENTRIES = 256;
export const MAX_COMPOSITE_KEYS = 512;
export const MAX_COMPOSITE_KEY_LENGTH = 8;
/** Upper bound for a pending multi-key sequence timeout in milliseconds. */
export const MAX_COMPOSITE_TIMEOUT_MS = 60_000;
/** Default time before an incomplete multi-key sequence is discarded. */
export const DEFAULT_COMPOSITE_TIMEOUT_MS = 1_000;

export type InteractionErrorCode =
  | "interaction-command-conflict"
  | "interaction-command-invalid"
  | "interaction-command-missing"
  | "interaction-event-failed"
  | "interaction-focus-invalid"
  | "interaction-hit-test-invalid"
  | "interaction-limit-exceeded"
  | "interaction-modal-invalid"
  | "interaction-pointer-invalid"
  | "interaction-target-invalid";

export interface InteractionError {
  readonly code: InteractionErrorCode;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly severity: "error";
  readonly redacted: true;
}

export type InteractionResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: InteractionError }>;

export type KeyModifier = "alt" | "control" | "meta" | "shift";

export interface KeyStroke {
  readonly key: string;
  readonly modifiers?: readonly KeyModifier[];
}

export interface KeyBinding {
  readonly keys?: readonly KeyStroke[];
  readonly sequence?: readonly KeyStroke[];
}

export type PointerGesture = "activate" | "context" | "drag" | "scroll";
export type PointerButton = "auxiliary" | "primary" | "secondary" | null;

/** Physical source for a normalized pointer sample. */
export type PointerDevice = "mouse" | "pen" | "touch" | "trackpad" | "unknown";

/**
 * Contact admission policy carried by a pointer sample.
 *
 * SyTUI currently dispatches one primary contact at a time. Hosts that can
 * observe more contacts must label them `multi-contact` instead of silently
 * collapsing them into the primary stream.
 */
export type PointerContactPolicy = "multi-contact" | "single-primary";

export interface PointerBinding {
  readonly gesture: PointerGesture;
  readonly button?: PointerButton;
}

/** Bounded terminal pointer phases carried with a semantic command invocation. */
export type PointerPhase = "cancel" | "move" | "press" | "release" | "wheel";

/** Coordinates, motion, and modifier state for one pointer command dispatch. */
export interface PointerEventMetadata {
  readonly phase: PointerPhase;
  readonly column: number;
  readonly row: number;
  readonly deltaColumn: number;
  readonly deltaRow: number;
  readonly modifiers: readonly KeyModifier[];
  /** Stable host-assigned identity for the active contact. */
  readonly pointerId?: number;
  /** Physical source of the sample; legacy callers default to `mouse`. */
  readonly device?: PointerDevice;
  /** Whether this contact is the primary contact in its source stream. */
  readonly isPrimary?: boolean;
  /** Number of simultaneously observed contacts, when the host knows it. */
  readonly contactCount?: number;
  /** Explicit policy used when more than one contact is observed. */
  readonly contactPolicy?: PointerContactPolicy;
}

export type CommandSource =
  | "host-safety"
  | "modal-scope"
  | "explicit-user"
  | "focused-component"
  | "ancestor"
  | "application"
  | "library";

export interface CommandContext {
  readonly focusedNodeId: NodeId | null;
  readonly modalScopeId: string | null;
  /** Optional semantic scope owning the current focused interaction layer. */
  readonly focusScopeId?: string | null;
  readonly selectedNodeIds: readonly NodeId[];
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  readonly values?: Readonly<Record<string, boolean | number | string>>;
}

export type CommandArgumentValue = boolean | number | string | null;

export interface CommandArgumentField {
  readonly name: string;
  readonly kind: "boolean" | "number" | "string";
  readonly required: boolean;
  readonly enumValues?: readonly string[];
}

export interface CommandArgumentSchema {
  readonly fields: readonly CommandArgumentField[];
}

export interface CommandDefinition {
  readonly id: string;
  readonly actionId?: ActionId;
  readonly title: string;
  readonly source: CommandSource;
  /** Optional inspectable layer name; defaults to the command source. */
  readonly layer?: string;
  /** Restrict the command to a semantic focus scope when one is supplied. */
  readonly focusScopeId?: string | null;
  readonly targetId?: NodeId | null;
  readonly contextDomain?: string;
  readonly contextPredicate?: (context: CommandContext) => boolean;
  readonly argumentSchema?: CommandArgumentSchema;
  readonly keyboardRoutes?: readonly KeyBinding[];
  readonly pointerRoutes?: readonly PointerBinding[];
  readonly disabled?: boolean;
}

export interface CommandRegistration {
  readonly commandId: string;
  readonly bindingCount: number;
}

export interface CommandConflictDiagnostic {
  readonly input: "keyboard" | "pointer";
  readonly signature: string;
  readonly winner: string;
  readonly loser: string;
  readonly winnerSource: CommandSource;
  readonly loserSource: CommandSource;
  /** Present for keyboard routes whose signatures differ only by a prefix. */
  readonly kind?: "exact" | "prefix";
  readonly conflictingSignature?: string;
}

export interface CommandInvocation {
  readonly commandId: string;
  readonly actionId: string | null;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  readonly targetId: NodeId | null;
  readonly arguments: Readonly<Record<string, CommandArgumentValue>>;
  /** The normalized key for a single/composite keyboard route's final stroke. */
  readonly key?: string;
  /** Modifiers carried by the matched keyboard route's final stroke. */
  readonly modifiers?: readonly KeyModifier[];
  /** The complete normalized keyboard sequence that matched the command. */
  readonly sequence?: readonly KeyStroke[];
  /** The pointer gesture that matched the command. */
  readonly gesture?: PointerGesture;
  /** The pointer button that matched the command, or null for any button. */
  readonly button?: PointerButton;
  /** The terminal pointer sample that produced this command, when applicable. */
  readonly pointer?: PointerEventMetadata;
}

export type CommandInput =
  | Readonly<{
      readonly kind: "keyboard";
      readonly sequence: readonly KeyStroke[];
      readonly targetId?: NodeId | null;
    }>
  | Readonly<{
      readonly kind: "pointer";
      readonly gesture: PointerGesture;
      readonly button?: PointerButton;
      readonly targetId?: NodeId | null;
      readonly pointer?: PointerEventMetadata;
    }>
  | Readonly<{
      readonly kind: "programmatic";
      readonly commandId: string;
      readonly targetId?: NodeId | null;
      readonly arguments?: Readonly<Record<string, CommandArgumentValue>>;
    }>;

export interface StoredCommand {
  readonly definition: CommandDefinition;
  readonly keyboard: readonly string[];
  readonly keyboardSequences?: readonly (readonly KeyStroke[])[];
  readonly pointer: readonly string[];
}

const SOURCE_RANK: Readonly<Record<CommandSource, number>> = Object.freeze({
  "host-safety": 700,
  "modal-scope": 600,
  "explicit-user": 500,
  "focused-component": 400,
  ancestor: 300,
  application: 200,
  library: 100,
});

const MODIFIER_ORDER: readonly KeyModifier[] = ["control", "alt", "shift", "meta"];
export const KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  arrowup: "up",
  backspace: "backspace",
  cr: "enter",
  del: "delete",
  esc: "escape",
  escape: "escape",
  linefeed: "enter",
  pagedn: "pagedown",
  pageup: "pageup",
  return: "enter",
  space: "space",
  tab: "tab",
});

export function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

export function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

export function errorRecord(
  code: InteractionErrorCode,
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): InteractionError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    severity: "error" as const,
    redacted: true as const,
  });
}

export function describeUnknown(value: unknown): string {
  if (value instanceof Error) return "handler threw an Error";
  if (typeof value === "string") return "handler threw a string";
  return "handler threw an unknown value";
}

export function validIdentifier(value: string): boolean {
  return /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(value);
}

export function commandsOverlap(left: CommandDefinition, right: CommandDefinition): boolean {
  const leftTarget = left.targetId;
  const rightTarget = right.targetId;
  const targetOverlap =
    leftTarget === undefined || rightTarget === undefined || leftTarget === rightTarget;
  if (!targetOverlap) return false;
  return (
    left.contextDomain === undefined ||
    right.contextDomain === undefined ||
    left.contextDomain === right.contextDomain
  );
}

export function decimalId(value: bigint): string {
  return value.toString(10);
}

export function normalizeModifiers(
  modifiers: readonly KeyModifier[] | undefined,
): readonly KeyModifier[] {
  const source = new Set<KeyModifier>(modifiers ?? []);
  return Object.freeze(MODIFIER_ORDER.filter((modifier) => source.has(modifier)));
}

export function bindingKeys(binding: KeyBinding): readonly KeyStroke[] {
  return binding.sequence ?? binding.keys ?? [];
}

export function pointerSignature(binding: PointerBinding): string {
  return `${binding.gesture}:${binding.button ?? "all"}`;
}

export function sourceRank(source: CommandSource): number {
  return SOURCE_RANK[source];
}

export function actionIdValue(actionId: ActionId | undefined): string | null {
  return actionId === undefined ? null : decimalId(actionId);
}

export function validateArguments(
  schema: CommandArgumentSchema | undefined,
  values: Readonly<Record<string, CommandArgumentValue>> | undefined,
): InteractionResult<Readonly<Record<string, CommandArgumentValue>>> {
  const input = values ?? {};
  if (schema === undefined) return success(Object.freeze({ ...input }));
  const fields = new Map<string, CommandArgumentField>(
    schema.fields.map((field) => [field.name, field]),
  );
  if (fields.size !== schema.fields.length || schema.fields.length > 128) {
    return failure(
      errorRecord(
        "interaction-command-invalid",
        "interaction.command.arguments",
        ["unique argument fields within the 128-field limit"],
        [String(schema.fields.length)],
        "define each command argument once",
      ),
    );
  }
  for (const [name, value] of Object.entries(input)) {
    const field = fields.get(name);
    if (field === undefined) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.command.arguments",
          ["only declared argument names"],
          [name],
          "remove the undeclared argument",
        ),
      );
    }
    const valid =
      (field.kind === "string" && typeof value === "string") ||
      (field.kind === "number" && typeof value === "number" && Number.isFinite(value)) ||
      (field.kind === "boolean" && typeof value === "boolean");
    if (!valid || (field.enumValues !== undefined && !field.enumValues.includes(String(value)))) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.command.arguments",
          [`${field.name} must be a ${field.kind} accepted by its schema`],
          [String(value)],
          "send arguments matching the registered command schema",
        ),
      );
    }
  }
  for (const field of schema.fields) {
    if (field.required && !(field.name in input)) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.command.arguments",
          [`required argument ${field.name}`],
          ["missing"],
          "provide every required command argument",
        ),
      );
    }
  }
  return success(Object.freeze({ ...input }));
}

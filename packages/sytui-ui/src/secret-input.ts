import type { TextInputController } from "@sytui/controllers";
import { truncateGraphemes, truncateToCells, type UnicodeProfileId } from "@sytui/core";
import {
  Input as NativeInput,
  View as NativeView,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { fraction, mergeInteraction, mergeLayout } from "./component-helpers.ts";
import { actionBindings, appendPointerRoutes, cleanProps } from "./component-utils.ts";
import { Button, Text } from "./controls.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";

const DEFAULT_LABEL = "secret input";
const DEFAULT_PLACEHOLDER = "enter secret";
const DEFAULT_MASK = "*";
const DEFAULT_REVEAL_COMMAND_ID = "secret-input.reveal";
const DEFAULT_COPY_COMMAND_ID = "secret-input.copy";
const DEFAULT_CUT_COMMAND_ID = "secret-input.cut";
const MAX_SECRET_LENGTH = 65_536;
const MAX_LABEL_LENGTH = 4_096;
const MAX_PLACEHOLDER_LENGTH = 4_096;
const MAX_ERROR_LENGTH = 4_096;
const MAX_MASK_LENGTH = 1;

export const MAX_SECRET_INPUT_LENGTH = MAX_SECRET_LENGTH;
export const MAX_SECRET_INPUT_LABEL_LENGTH = MAX_LABEL_LENGTH;
export const MAX_SECRET_INPUT_ERROR_LENGTH = MAX_ERROR_LENGTH;

export type SecretInputRevealMode = "hold" | "toggle";

export interface SecretInputProps extends UICommonProps {
  readonly label?: string;
  readonly value?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly error?: string;
  /** Optional headless text state; the controller never enters scene props. */
  readonly controller?: TextInputController;
  /** Controlled visibility state. The default keeps the value masked. */
  readonly revealed?: boolean;
  /** Hold uses a press/drag affordance; toggle uses an ordinary activation label. */
  readonly revealMode?: SecretInputRevealMode;
  readonly revealCommandId?: string;
  /** Clipboard routes stay absent unless the caller opts in explicitly. */
  readonly allowCopy?: boolean;
  readonly allowCut?: boolean;
  readonly copyCommandId?: string;
  readonly cutCommandId?: string;
  /** Maximum source units projected into the visual input. */
  readonly maxLength?: number;
  /** One printable ASCII character used for the masked projection. */
  readonly mask?: string;
  /** Terminal columns used to bound labels and validation text. */
  readonly columns?: number;
  readonly unicodeProfile?: UnicodeProfileId;
  readonly cursor?: number;
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
  readonly selection?: Readonly<{ readonly start?: number; readonly end?: number }>;
}

/**
 * A single-line text input whose scene projection never carries its plaintext
 * value in semantics. Reveal state remains controlled by the application so a
 * host can provide a bounded hold-to-reveal or toggle action without storing a
 * second copy of the secret in the component.
 */
export const SecretInput: CatalogueComponent<SecretInputProps> = (
  props: SecretInputProps,
): UIElement => renderSecretInput(normalizeSecretInputProps(props));

interface SecretInputModel {
  readonly children: UICommonProps["children"];
  readonly sourceClassName: UICommonProps["className"];
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly placeholder: string;
  readonly error: string | undefined;
  readonly columns: number;
  readonly unicodeProfile: UnicodeProfileId | undefined;
  readonly revealed: boolean;
  readonly revealMode: SecretInputRevealMode;
  readonly revealCommandId: string;
  readonly disabled: boolean;
  readonly inputBindings: readonly UIActionBinding[];
  readonly viewport: TextInputController["snapshot"]["viewport"] | undefined;
  readonly visualValue: string;
  readonly visualCursor: number | undefined;
  readonly visualSelectionStart: number | undefined;
  readonly visualSelectionEnd: number | undefined;
  readonly visualSelection:
    | Readonly<{ readonly start?: number; readonly end?: number }>
    | undefined;
  readonly style: UICommonProps["style"];
  readonly semantics: UISemantics | undefined;
  readonly rest: Readonly<Record<string, unknown>>;
}

function normalizeSecretInputProps(props: SecretInputProps): SecretInputModel {
  const {
    children,
    className: sourceClassName,
    id,
    label: sourceLabel = DEFAULT_LABEL,
    value,
    placeholder: sourcePlaceholder = DEFAULT_PLACEHOLDER,
    disabled = false,
    error: sourceError,
    controller,
    revealed = false,
    revealMode = "hold",
    revealCommandId = DEFAULT_REVEAL_COMMAND_ID,
    allowCopy = false,
    allowCut = false,
    copyCommandId = DEFAULT_COPY_COMMAND_ID,
    cutCommandId = DEFAULT_CUT_COMMAND_ID,
    maxLength,
    mask: sourceMask = DEFAULT_MASK,
    columns: sourceColumns,
    unicodeProfile,
    cursor,
    selectionStart,
    selectionEnd,
    selection,
    bindings,
    style,
    semantics: sourceSemantics,
    ...rest
  } = props;

  const label = boundedText(sourceLabel, MAX_LABEL_LENGTH, DEFAULT_LABEL);
  const placeholder = boundedText(sourcePlaceholder, MAX_PLACEHOLDER_LENGTH, DEFAULT_PLACEHOLDER);
  const error = normalizeMessage(sourceError, MAX_ERROR_LENGTH);
  const columns = boundedColumns(sourceColumns);
  const safeMask = maskCharacter(sourceMask);
  const limit = boundedLength(maxLength);
  const sourceValue = boundedSecretValue(controller?.snapshot.value ?? value ?? "", limit);
  const visualValue = revealed ? sourceValue : safeMask.repeat(sourceValue.length);
  const visualCursor = boundedOffset(controller?.snapshot.cursor ?? cursor, sourceValue.length);
  const visualSelectionStart = boundedOffset(
    controller?.snapshot.selectionStart ?? selectionStart,
    sourceValue.length,
  );
  const visualSelectionEnd = boundedOffset(
    controller?.snapshot.selectionEnd ?? selectionEnd,
    sourceValue.length,
  );
  const visualSelection =
    selection === undefined ? undefined : projectSelection(selection, sourceValue.length);
  const unavailable = disabled || style?.interaction?.disabled === true;
  const inputBindings = buildInputBindings({
    bindings,
    disabled: unavailable,
    label,
    allowCopy,
    allowCut,
    copyCommandId,
    cutCommandId,
  });
  return {
    children,
    sourceClassName,
    id,
    label,
    placeholder,
    error,
    columns,
    unicodeProfile,
    revealed,
    revealMode,
    revealCommandId,
    disabled: unavailable,
    inputBindings,
    viewport: controller?.snapshot.viewport,
    visualValue,
    visualCursor,
    visualSelectionStart,
    visualSelectionEnd,
    visualSelection,
    style,
    semantics: sourceSemantics,
    rest,
  };
}

function renderSecretInput(model: SecretInputModel): UIElement {
  const input = renderInput(model);
  const reveal = renderRevealButton({
    id: model.id,
    label: model.label,
    columns: model.columns,
    unicodeProfile: model.unicodeProfile,
    disabled: model.disabled,
    revealed: model.revealed,
    revealMode: model.revealMode,
    revealCommandId: model.revealCommandId,
  });
  const rootChildren = [input, reveal];
  if (model.error !== undefined) {
    rootChildren.push(
      Text({
        text: fitColumns(`error: ${model.error}`, model.columns, model.unicodeProfile),
        tone: "danger",
      }),
    );
  }
  if (model.children !== undefined) rootChildren.push(childrenToElement(model.children));
  return NativeView(
    cleanProps({
      ...model.rest,
      className: model.sourceClassName,
      children: rootChildren,
      style: mergeInteraction(
        mergeLayout(model.style, {
          direction: "column",
          width: model.style?.layout?.width ?? fraction(1),
          overflow: model.style?.layout?.overflow ?? "clip",
        }),
        { disabled: model.disabled, focusable: false },
      ),
      semantics: rootSemantics(
        model.semantics,
        model.label,
        model.disabled,
        descriptionFor(model.semantics?.description, model.error, model.revealMode),
      ),
    }),
  );
}

function renderInput(model: SecretInputModel): UIElement {
  const visualClassName = mergeUIClassName(
    model.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-input"] : undefined,
    model.disabled ? "dim fg-muted" : undefined,
  );
  return NativeInput(
    cleanProps({
      ...model.rest,
      id: model.id,
      className: visualClassName,
      cursor: model.visualCursor,
      selectionStart: model.visualSelectionStart,
      selectionEnd: model.visualSelectionEnd,
      selection: model.visualSelection,
      viewport: model.viewport,
      value: model.visualValue,
      placeholder: model.placeholder,
      multiline: false,
      style: mergeInteraction(
        mergeLayout(model.style, {
          width: model.style?.layout?.width ?? fraction(1),
          overflow: model.style?.layout?.overflow ?? "clip",
        }),
        { disabled: model.disabled, focusable: true },
      ),
      semantics: inputSemantics(
        model.semantics,
        model.label,
        model.disabled,
        descriptionFor(model.semantics?.description, model.error, model.revealMode),
      ),
      bindings: model.inputBindings,
    }),
  );
}

interface InputBindingOptions {
  readonly bindings: readonly UIActionBinding[] | undefined;
  readonly disabled: boolean;
  readonly label: string;
  readonly allowCopy: boolean;
  readonly allowCut: boolean;
  readonly copyCommandId: string;
  readonly cutCommandId: string;
}

interface RevealButtonOptions {
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly columns: number;
  readonly unicodeProfile: UnicodeProfileId | undefined;
  readonly disabled: boolean;
  readonly revealed: boolean;
  readonly revealMode: SecretInputRevealMode;
  readonly revealCommandId: string;
}

function buildInputBindings(options: InputBindingOptions): readonly UIActionBinding[] {
  const focus = appendPointerRoutes(
    actionBindings("secret-input.focus", `focus ${options.label}`, options.disabled, ["Enter"]),
    [{ gesture: "drag", button: "primary" }],
  );
  const source = options.bindings === undefined ? (focus ?? []) : options.bindings;
  const protectedBindings = protectClipboardBindings(source, options);
  const capabilityBindings: UIActionBinding[] = [];
  if (options.allowCopy) {
    capabilityBindings.push(
      clipboardBinding(options.copyCommandId, "copy secret", "Control+C", options.disabled),
    );
  }
  if (options.allowCut) {
    capabilityBindings.push(
      clipboardBinding(options.cutCommandId, "cut secret", "Control+X", options.disabled),
    );
  }
  const existingCommands = new Set(protectedBindings.map((binding) => binding.commandId));
  for (const binding of capabilityBindings) {
    if (!existingCommands.has(binding.commandId)) protectedBindings.push(binding);
  }
  return Object.freeze(protectedBindings);
}

function protectClipboardBindings(
  bindings: readonly UIActionBinding[],
  options: InputBindingOptions,
): UIActionBinding[] {
  return bindings.map((binding) => {
    const isCopy =
      binding.commandId === options.copyCommandId || binding.commandId === "input.copy";
    const isCut = binding.commandId === options.cutCommandId || binding.commandId === "input.cut";
    if ((isCopy && !options.allowCopy) || (isCut && !options.allowCut)) {
      return Object.freeze({ ...binding, disabled: true });
    }
    return options.disabled ? Object.freeze({ ...binding, disabled: true }) : binding;
  });
}

function clipboardBinding(
  commandId: string,
  title: string,
  key: string,
  disabled: boolean,
): UIActionBinding {
  return Object.freeze({
    commandId,
    title,
    disabled,
    keyboardRoutes: Object.freeze([{ keys: Object.freeze([key]) }]),
    pointerRoutes: Object.freeze([{ gesture: "context" as const, button: "secondary" as const }]),
  });
}

function renderRevealButton(options: RevealButtonOptions): UIElement {
  const actionLabel = options.revealed
    ? "hide secret"
    : options.revealMode === "hold"
      ? "hold to reveal"
      : "show secret";
  const title = options.revealed
    ? "hide secret"
    : options.revealMode === "hold"
      ? "hold to reveal secret"
      : "show secret";
  const bindings = appendPointerRoutes(
    actionBindings(options.revealCommandId, title, options.disabled, ["Enter", " "]),
    [{ gesture: "drag", button: "primary" }],
  );
  return Button({
    id: options.id === undefined ? undefined : `${String(options.id)}:reveal`,
    label: actionLabel,
    disabled: options.disabled,
    bindings,
    semantics: { role: "button", value: options.revealed ? "shown" : "hidden" },
    children: Text({ text: fitColumns(actionLabel, options.columns, options.unicodeProfile) }),
  });
}

function inputSemantics(
  source: UISemantics | undefined,
  label: string,
  disabled: boolean,
  description: string | undefined,
): UISemantics {
  return {
    role: "textbox",
    name: source?.name ?? label,
    ...(description === undefined ? {} : { description }),
    ...(source?.relationships === undefined ? {} : { relationships: source.relationships }),
    ...(source?.live === undefined ? {} : { live: source.live }),
    sensitive: true,
    state: { ...source?.state, disabled },
  };
}

function rootSemantics(
  source: UISemantics | undefined,
  label: string,
  disabled: boolean,
  description: string | undefined,
): UISemantics {
  return {
    role: "region",
    name: `${source?.name ?? label} control`,
    ...(description === undefined ? {} : { description }),
    ...(source?.relationships === undefined ? {} : { relationships: source.relationships }),
    sensitive: true,
    state: { disabled },
  };
}

function projectSelection(
  selection: Readonly<{ readonly start?: number; readonly end?: number }>,
  length: number,
): Readonly<{ readonly start?: number; readonly end?: number }> {
  return {
    start: boundedOffset(selection.start, length),
    end: boundedOffset(selection.end, length),
  };
}

function descriptionFor(
  source: string | undefined,
  error: string | undefined,
  mode: SecretInputRevealMode,
): string | undefined {
  const parts = [
    source === undefined ? undefined : boundedText(source, MAX_ERROR_LENGTH, ""),
    mode === "hold" ? "hold to reveal" : "toggle visibility",
    error === undefined ? undefined : `error: ${error}`,
  ].filter((part): part is string => part !== undefined && part.length > 0);
  return parts.length === 0 ? undefined : parts.join("; ");
}

function childrenToElement(value: UICommonProps["children"]): UIElement {
  return NativeView(cleanProps({ children: value, style: { layout: { overflow: "clip" } } }));
}

function boundedSecretValue(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return truncateGraphemes(value, limit);
}

function boundedLength(value: number | undefined): number {
  if (value === undefined) return MAX_SECRET_LENGTH;
  if (!Number.isSafeInteger(value)) return MAX_SECRET_LENGTH;
  return Math.min(MAX_SECRET_LENGTH, Math.max(1, value));
}

function boundedOffset(value: number | undefined, length: number): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value)) return 0;
  return Math.min(length, Math.max(0, value));
}

function boundedText(value: string, maximum: number, fallback: string): string {
  const normalized = Array.from(value, (character) =>
    isControlCharacter(character) ? " " : character,
  )
    .join("")
    .trim();
  if (normalized.length === 0) return fallback;
  return normalized.length <= maximum ? normalized : truncateGraphemes(normalized, maximum);
}

function isControlCharacter(value: string): boolean {
  const codePoint = value.codePointAt(0) ?? 0;
  return codePoint <= 0x1f || codePoint === 0x7f;
}

function normalizeMessage(value: string | undefined, maximum: number): string | undefined {
  if (value === undefined) return undefined;
  const normalized = boundedText(value, maximum, "");
  return normalized.length === 0 ? undefined : normalized;
}

function maskCharacter(value: string): string {
  if (value.length !== MAX_MASK_LENGTH) return DEFAULT_MASK;
  const code = value.codePointAt(0) ?? 0;
  return code >= 0x21 && code <= 0x7e ? value : DEFAULT_MASK;
}

function fitColumns(value: string, columns: number, profile: UnicodeProfileId | undefined): string {
  return truncateToCells(value, columns, "...", { profile });
}

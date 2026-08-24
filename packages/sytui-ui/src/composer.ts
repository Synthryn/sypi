import type { CatalogueComponent } from "./component-types.ts";
import {
  createElement,
  View as NativeView,
  type UIActionBinding,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import { truncateGraphemes, truncateToCells, type UnicodeProfileId } from "@sytui/core";
import type { TextInputController } from "@sytui/controllers";
import { createActionBinding } from "./actions.ts";
import {
  cells,
  fraction,
  mergeInteraction,
  mergeLayout,
  withDisabled,
  withRole,
  withValue,
} from "./component-helpers.ts";
import { actionBindings, boundedComponentId, cleanProps } from "./component-utils.ts";
import { Button, Text } from "./controls.ts";
import { Editor } from "./overlays.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { FailureState, LoadingState } from "./states.ts";
import { withResponsiveColumns } from "./responsive.ts";

export const DEFAULT_COMPOSER_COLUMNS = 80;
export const DEFAULT_COMPOSER_HEIGHT = 4;
export const MAX_COMPOSER_LABEL_LENGTH = 4_096;
export const MAX_COMPOSER_MESSAGE_LENGTH = 16_384;
export const MAX_COMPOSER_TOOL_DETAIL_LENGTH = 4_096;
export const MAX_COMPOSER_TOOLS = 256;

export type ComposerStatus = "idle" | "loading" | "error" | "success";

export type ComposerToolStatus = "queued" | "running" | "success" | "error" | "cancelled";

export interface ComposerTool {
  readonly id: UIKey;
  readonly label: string;
  readonly status: ComposerToolStatus;
  readonly detail?: string;
}

export type ComposerToolState = ComposerTool;

export interface ComposerProps extends UICommonProps {
  readonly label?: string;
  readonly value?: string;
  readonly placeholder?: string;
  readonly controller?: TextInputController;
  readonly disabled?: boolean;
  /** Disables submission while keeping the cancel action available. */
  readonly loading?: boolean;
  readonly status?: ComposerStatus;
  readonly statusMessage?: string;
  /** Alias for statusMessage when a caller already has a generic message field. */
  readonly message?: string;
  readonly error?: string;
  readonly columns?: number;
  /** Unicode width profile used for text-first tool rows. */
  readonly unicodeProfile?: UnicodeProfileId;
  readonly height?: number;
  readonly submitLabel?: string;
  readonly cancelLabel?: string;
  readonly submitCommandId?: string;
  readonly cancelCommandId?: string;
  readonly showCancel?: boolean;
  readonly tools?: readonly ComposerTool[];
  /** Alias for tools for callers that model tool rows as state records. */
  readonly toolStates?: readonly ComposerToolState[];
  readonly toolLabel?: string;
}

/**
 * Composes a bounded prompt editor with lifecycle feedback and tool rows.
 * Actions are exposed as portable bindings; applications own submission and
 * cancellation state through their action registry.
 */
export const Composer: CatalogueComponent<ComposerProps> = (props: ComposerProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Composer(resolvedProps));
  }
  const {
    children,
    label: sourceLabel = "composer",
    value,
    placeholder = "write a message",
    controller,
    disabled = false,
    loading = false,
    status = "idle",
    statusMessage: sourceStatusMessage,
    message,
    error: sourceError,
    columns,
    unicodeProfile,
    height = DEFAULT_COMPOSER_HEIGHT,
    submitLabel = "send",
    cancelLabel = "cancel",
    submitCommandId = "composer.submit",
    cancelCommandId = "composer.cancel",
    showCancel = true,
    tools: sourceTools,
    toolStates,
    toolLabel = "tools",
    bindings,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_COMPOSER_LABEL_LENGTH, "composer");
  const safeColumns = boundedColumns(columns ?? DEFAULT_COMPOSER_COLUMNS);
  const safeHeight = boundedHeight(height);
  const safeStatus =
    sourceError === undefined || sourceError.trim().length === 0 ? status : "error";
  const statusMessage = boundedOptional(
    sourceStatusMessage ?? message,
    MAX_COMPOSER_MESSAGE_LENGTH,
  );
  const error = boundedOptional(sourceError, MAX_COMPOSER_MESSAGE_LENGTH);
  const isLoading = loading || safeStatus === "loading";
  const editorDisabled = disabled;
  const composerDisabled = disabled || isLoading;
  const submitDisabled = disabled || isLoading;
  const safeTools = boundedTools(sourceTools ?? toolStates);
  const editor = composerEditor({
    cancelDisabled: disabled,
    cancelCommandId,
    controller,
    disabled: editorDisabled,
    id: suffixedId(props.id, "editor"),
    label: `${label} input`,
    placeholder: boundedText(placeholder, MAX_COMPOSER_MESSAGE_LENGTH, "write a message"),
    restStyle: rest.style,
    semantics: rest.semantics,
    submitCommandId,
    submitDisabled,
    value,
    height: safeHeight,
  });
  const controls = controlsSurface({
    cancelCommandId,
    cancelLabel,
    disabled,
    isLoading,
    label,
    safeColumns,
    showCancel,
    submitCommandId,
    submitLabel,
  });
  const statusSurface = renderStatus(safeStatus, statusMessage, error, label);
  const toolSurface =
    safeTools.length === 0
      ? undefined
      : renderTools(safeTools, toolLabel, safeColumns, unicodeProfile);
  const content: UIChild[] = [editor, controls];
  if (statusSurface !== undefined) content.push(statusSurface);
  if (toolSurface !== undefined) content.push(toolSurface);
  if (children !== undefined) content.push(...flattenChildren(children));

  return NativeView(
    cleanProps({
      ...rest,
      id: props.id,
      children: content,
      label,
      style: composerStyle(rest.style),
      semantics: composerSemantics(
        rest.semantics,
        label,
        composerDisabled,
        isLoading,
        safeStatus,
        safeTools.length,
      ),
      bindings,
    }),
  );
};

interface ComposerEditorOptions {
  readonly cancelDisabled: boolean;
  readonly cancelCommandId: string;
  readonly controller: TextInputController | undefined;
  readonly disabled: boolean;
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly placeholder: string;
  readonly restStyle: UIStyle | undefined;
  readonly semantics: UISemantics | undefined;
  readonly submitCommandId: string;
  readonly submitDisabled: boolean;
  readonly value: string | undefined;
  readonly height: number;
}

function composerEditor(options: ComposerEditorOptions): UIElement {
  const bindings = editorBindings(
    options.submitCommandId,
    options.cancelCommandId,
    options.submitDisabled,
    options.cancelDisabled,
  );
  const editor = Editor({
    id: options.id,
    label: options.label,
    value: options.value,
    placeholder: options.placeholder,
    height: options.height,
    controller: options.controller,
    // Editor disables every supplied binding when disabled. Keep the
    // selective submit/cancel contract in the explicit bindings instead.
    disabled: false,
    bindings,
    style: editorStyle(options.restStyle),
  });
  if (!options.disabled) return editor;

  return createElement(
    "input",
    {
      ...editor.props,
      style: mergeInteraction(
        mergeLayout(options.restStyle, {
          width: fraction(1),
          overflow: "clip",
        }),
        { disabled: true, focusable: true },
      ),
      semantics: withRole(
        withValue(
          withDisabled(options.semantics, true),
          options.controller?.snapshot.value ?? options.value,
        ),
        "textbox",
        options.label,
      ),
      bindings,
    },
    editor.children,
    editor.key,
  );
}

function controlsSurface(options: {
  readonly cancelCommandId: string;
  readonly cancelLabel: string;
  readonly disabled: boolean;
  readonly isLoading: boolean;
  readonly label: string;
  readonly safeColumns: number;
  readonly showCancel: boolean;
  readonly submitCommandId: string;
  readonly submitLabel: string;
}): UIElement {
  const submitLabel = boundedText(options.submitLabel, MAX_COMPOSER_LABEL_LENGTH, "send");
  const cancelLabel = boundedText(options.cancelLabel, MAX_COMPOSER_LABEL_LENGTH, "cancel");
  const submitDisabled = options.disabled || options.isLoading;
  const submit = Button({
    label: submitLabel,
    commandId: options.submitCommandId,
    disabled: submitDisabled,
    bindings: actionBindings(
      options.submitCommandId,
      `${submitLabel} ${options.label}`,
      submitDisabled,
      ["Enter", " "],
    ),
    style: controlStyle(),
    children: Text({ text: submitLabel }),
  });
  const controls: UIElement[] = [submit];
  if (options.showCancel) {
    const cancel = Button({
      label: cancelLabel,
      commandId: options.cancelCommandId,
      disabled: options.disabled,
      bindings: actionBindings(
        options.cancelCommandId,
        `${cancelLabel} ${options.label}`,
        options.disabled,
        ["Escape"],
      ),
      style: controlStyle(),
      children: Text({ text: cancelLabel }),
    });
    controls.push(cancel);
  }
  return NativeView({
    children: controls,
    label: `${options.label} actions`,
    style: {
      layout: {
        direction: responsiveMode(options.safeColumns) === "wide" ? "row" : "column",
        width: fraction(1),
        gap: 1,
        overflow: "clip",
      },
    },
    semantics: {
      role: "region",
      name: `${options.label} actions`,
      value: options.isLoading ? "loading" : "ready",
    },
  });
}

function renderStatus(
  status: ComposerStatus,
  statusMessage: string | undefined,
  error: string | undefined,
  label: string,
): UIElement | undefined {
  if (error !== undefined || status === "error") {
    return FailureState({
      label: `${label} error`,
      message: error ?? statusMessage ?? "unable to submit",
      description: "review the message and try again",
    });
  }
  if (status === "loading") {
    return LoadingState({
      label: `${label} status`,
      message: statusMessage ?? "working...",
    });
  }
  if (statusMessage === undefined) return undefined;
  const tone = status === "success" ? "success" : "muted";
  return NativeView({
    children: Text({ text: statusMessage, tone }),
    label: `${label} status`,
    style: statusStyle(),
    semantics: {
      role: "status",
      name: `${label} status`,
      value: statusMessage,
      live: "polite",
    },
  });
}

function renderTools(
  tools: readonly ComposerTool[],
  label: string,
  columns: number,
  profile: UnicodeProfileId | undefined,
): UIElement {
  const safeLabel = boundedText(label, MAX_COMPOSER_LABEL_LENGTH, "tools");
  return NativeView({
    children: tools.map((tool) => renderTool(tool, columns, profile)),
    label: safeLabel,
    style: {
      layout: {
        direction: "column",
        width: fraction(1),
        overflow: "clip",
      },
    },
    semantics: {
      role: "list",
      name: safeLabel,
      value: `${String(tools.length)} tool${tools.length === 1 ? "" : "s"}`,
    },
  });
}

function renderTool(
  tool: ComposerTool,
  columns: number,
  profile: UnicodeProfileId | undefined,
): UIElement {
  const label = boundedText(tool.label, MAX_COMPOSER_LABEL_LENGTH, "tool");
  const detail = boundedOptional(tool.detail, MAX_COMPOSER_TOOL_DETAIL_LENGTH);
  const state = toolStatusLabel(tool.status);
  const suffix = detail === undefined ? ` ${state}` : ` ${state}: ${detail}`;
  const text = fitColumns(`${toolMarker(tool.status)} ${label}${suffix}`, columns, profile);
  return NativeView({
    id: tool.id,
    children: Text({ text }),
    label,
    style: {
      layout: { direction: "row", width: fraction(1), overflow: "clip" },
    },
    semantics: {
      role: "listitem",
      name: label,
      value: detail === undefined ? state : `${state}: ${detail}`,
    },
  });
}

function editorBindings(
  submitCommandId: string,
  cancelCommandId: string,
  submitDisabled: boolean,
  cancelDisabled: boolean,
): readonly UIActionBinding[] {
  return Object.freeze([
    actionBinding(submitCommandId, "submit composer", submitDisabled, ["Control+Enter"], false),
    actionBinding(cancelCommandId, "cancel composer", cancelDisabled, ["Escape"], false),
  ]);
}

function actionBinding(
  commandId: string,
  title: string,
  disabled: boolean,
  keys: readonly string[],
  pointer: boolean,
): UIActionBinding {
  return createActionBinding({
    commandId,
    title,
    disabled,
    keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze([...keys]) })]),
    pointerRoutes: Object.freeze(pointer ? [{ gesture: "activate", button: "primary" }] : []),
  });
}

function composerStyle(style: UIStyle | undefined): UIStyle {
  return mergeLayout(style, {
    direction: "column",
    width: fraction(1),
    gap: style?.layout?.gap ?? 1,
    overflow: style?.layout?.overflow ?? "clip",
  });
}

function editorStyle(style: UIStyle | undefined): UIStyle {
  return {
    layout: {
      width: fraction(1),
      overflow: "clip",
    },
    ...(style?.paint === undefined ? {} : { paint: style.paint }),
  };
}

function controlStyle(): UIStyle {
  return {
    layout: { width: fraction(1), overflow: "clip" },
  };
}

function statusStyle(): UIStyle {
  return {
    layout: { direction: "row", width: fraction(1), height: cells(1), overflow: "clip" },
  };
}

function composerSemantics(
  source: UISemantics | undefined,
  label: string,
  disabled: boolean,
  loading: boolean,
  status: ComposerStatus,
  toolCount: number,
): UISemantics {
  const description = [
    source?.description,
    loading ? "loading" : undefined,
    toolCount === 0 ? undefined : `${String(toolCount)} tool${toolCount === 1 ? "" : "s"}`,
  ]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join("; ");
  return {
    ...source,
    role: "region",
    name: source?.name ?? label,
    ...(description.length === 0 ? {} : { description }),
    state: { ...source?.state, disabled, expanded: loading },
    value: source?.value ?? status,
  };
}

function boundedTools(tools: readonly ComposerTool[] | undefined): readonly ComposerTool[] {
  if (tools === undefined || tools.length === 0) return [];
  return Object.freeze(
    tools.slice(0, MAX_COMPOSER_TOOLS).map((tool) => Object.freeze({ ...tool })),
  );
}

function boundedHeight(value: number): number {
  if (!Number.isSafeInteger(value)) return DEFAULT_COMPOSER_HEIGHT;
  return Math.max(1, Math.min(128, value));
}

function boundedOptional(value: string | undefined, maximum: number): string | undefined {
  if (value === undefined) return undefined;
  const bounded = boundedText(value, maximum, "");
  return bounded.length === 0 ? undefined : bounded;
}

function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const source = value === undefined ? fallback : value.replace(/[\r\n]+/gu, " ").trim();
  if (source.length === 0) return fallback;
  if (source.length <= maximum) return source;
  return truncateGraphemes(source, maximum);
}

function fitColumns(value: string, columns: number, profile: UnicodeProfileId | undefined): string {
  return truncateToCells(value, columns, "...", { profile });
}

function toolMarker(status: ComposerToolStatus): string {
  switch (status) {
    case "queued":
      return "[ ]";
    case "running":
      return "[~]";
    case "success":
      return "[x]";
    case "error":
      return "[!]";
    case "cancelled":
      return "[-]";
  }
}

function toolStatusLabel(status: ComposerToolStatus): string {
  switch (status) {
    case "queued":
      return "queued";
    case "running":
      return "running";
    case "success":
      return "complete";
    case "error":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
}

function suffixedId(id: UIKey | undefined, suffix: string): UIKey | undefined {
  return id === undefined ? undefined : boundedComponentId(`${String(id)}:${suffix}`);
}

function flattenChildren(children: UIChild): UIChild[] {
  if (isUIChildArray(children)) return children.flatMap((child) => flattenChildren(child));
  if (children === null || typeof children === "boolean") return [];
  return [children];
}

function isUIChildArray(value: UIChild): value is readonly UIChild[] {
  return Array.isArray(value);
}

import type { CatalogueComponent } from "./component-types.ts";
import {
  Overlay as NativeOverlay,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UIStyle,
  type UISemantics,
  type UIChild,
} from "@sytui/jsx";
import type { DialogController } from "@sytui/controllers";
import { Button, Text } from "./controls.ts";
import {
  closedOverlayStyle,
  disableBindings,
  mergeInteraction,
  mergeLayout,
} from "./component-helpers.ts";
import { cleanProps, dismissBindings } from "./component-utils.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { boundedColumns, responsiveMode, suffixedId } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";

/** Semantic tones shared by transient and persistent feedback surfaces. */
export type FeedbackTone = "info" | "success" | "warning" | "danger";

export interface AlertProps extends UICommonProps {
  readonly label?: string;
  readonly title?: string;
  readonly message?: string;
  readonly description?: string;
  readonly tone?: FeedbackTone;
  /** Terminal width used to give compact feedback a full-width action row. */
  readonly columns?: number;
  readonly dismissible?: boolean;
  readonly dismissLabel?: string;
  readonly closeCommandId?: string;
  readonly disabled?: boolean;
  /** Loading feedback remains visible but does not accept dismissal. */
  readonly loading?: boolean;
}

export interface ToastProps extends AlertProps {
  /** Toasts are visible by default; callers can keep them mounted while closed. */
  readonly open?: boolean;
  readonly layer?: "chrome" | "popover" | "modal" | "system";
}

export type ConfirmDialogAction = "confirm" | "cancel";
export type ConfirmDialogSeverity = "reversible" | "destructive" | "permission";

export interface ConfirmDialogProps extends UICommonProps {
  readonly label?: string;
  readonly title?: string;
  readonly message?: string;
  readonly description?: string;
  readonly details?: string | readonly string[];
  readonly tone?: FeedbackTone;
  readonly severity?: ConfirmDialogSeverity;
  readonly open?: boolean;
  /** Terminal width used to stack confirmation actions on compact surfaces. */
  readonly columns?: number;
  readonly controller?: DialogController;
  /** The node that receives focus after this modal closes. */
  readonly invokerId?: UIKey;
  readonly layer?: "chrome" | "popover" | "modal" | "system";
  readonly dismissible?: boolean;
  readonly disabled?: boolean;
  /** A pending confirmation disables both actions and Escape dismissal. */
  readonly loading?: boolean;
  readonly confirmDisabled?: boolean;
  readonly cancelDisabled?: boolean;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly dismissLabel?: string;
  readonly confirmCommandId?: string;
  readonly cancelCommandId?: string;
  readonly closeCommandId?: string;
  readonly confirmId?: UIKey;
  readonly cancelId?: UIKey;
  readonly defaultAction?: ConfirmDialogAction;
}

const MAX_FEEDBACK_TEXT = 65_536;
const MAX_FEEDBACK_LABEL = 4_096;

/** A bounded, live status surface with optional keyboard and pointer dismissal. */
export const Alert: CatalogueComponent<AlertProps> = (props: AlertProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Alert(resolvedProps));
  }
  const {
    children,
    className: sourceClassName,
    label: sourceLabel,
    title,
    message: sourceMessage,
    description,
    tone = "info",
    columns,
    dismissible = false,
    dismissLabel,
    closeCommandId = "alert.dismiss",
    disabled = false,
    loading = false,
    bindings,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_FEEDBACK_LABEL, "alert");
  const message = boundedText(sourceMessage, MAX_FEEDBACK_TEXT, defaultMessage(tone));
  const alertTitle = boundedOptional(title, MAX_FEEDBACK_LABEL);
  const alertDescription = boundedOptional(description, MAX_FEEDBACK_TEXT);
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  const unavailable = disabled || loading || rest.style?.interaction?.disabled === true;
  const actions = feedbackBindings(
    bindings,
    dismissible,
    closeCommandId,
    boundedText(dismissLabel, MAX_FEEDBACK_LABEL, `dismiss ${label}`),
    unavailable,
  );
  return NativeView(
    cleanProps({
      ...rest,
      children: feedbackChildren({
        children,
        ownerId: rest.id,
        narrow,
        title: alertTitle,
        message,
        description: alertDescription,
        tone,
        loading,
        dismissible,
        dismissLabel,
        closeCommandId,
        unavailable,
        label,
      }),
      className: mergeUIClassName(
        rest.style?.recipe === undefined
          ? feedbackClassName(tone, loading, unavailable)
          : undefined,
        sourceClassName,
      ),
      label,
      style: feedbackStyle(rest.style, unavailable, actions !== undefined, narrow),
      semantics: feedbackSemantics(
        rest.semantics,
        label,
        message,
        alertDescription,
        tone,
        unavailable,
        "alert",
      ),
      bindings: actions,
    }),
  );
};

/** A transient status overlay with the same bounded semantics as Alert. */
export const Toast: CatalogueComponent<ToastProps> = (props: ToastProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Toast(resolvedProps));
  }
  const {
    children,
    className: sourceClassName,
    label: sourceLabel,
    title,
    message: sourceMessage,
    description,
    tone = "info",
    columns,
    open = true,
    layer = "system",
    dismissible = true,
    dismissLabel,
    closeCommandId = "toast.dismiss",
    disabled = false,
    loading = false,
    bindings,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_FEEDBACK_LABEL, "toast");
  const message = boundedText(sourceMessage, MAX_FEEDBACK_TEXT, defaultMessage(tone));
  const toastTitle = boundedOptional(title, MAX_FEEDBACK_LABEL);
  const toastDescription = boundedOptional(description, MAX_FEEDBACK_TEXT);
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  const unavailable = disabled || loading || rest.style?.interaction?.disabled === true;
  const actions = feedbackBindings(
    bindings,
    dismissible,
    closeCommandId,
    boundedText(dismissLabel, MAX_FEEDBACK_LABEL, `dismiss ${label}`),
    unavailable,
  );
  if (!open) {
    return NativeView(
      cleanProps({
        ...rest,
        children: undefined,
        style: closedOverlayStyle(),
      }),
    );
  }
  return NativeOverlay(
    cleanProps({
      ...rest,
      children: feedbackChildren({
        children,
        ownerId: rest.id,
        narrow,
        title: toastTitle,
        message,
        description: toastDescription,
        tone,
        loading,
        dismissible,
        dismissLabel,
        closeCommandId,
        unavailable,
        label,
      }),
      className: mergeUIClassName(
        rest.style?.recipe === undefined
          ? feedbackClassName(tone, loading, unavailable)
          : undefined,
        sourceClassName,
      ),
      layer,
      label,
      style: feedbackStyle(rest.style, unavailable, actions !== undefined, narrow),
      semantics: feedbackSemantics(
        rest.semantics,
        label,
        message,
        toastDescription,
        tone,
        unavailable,
        "status",
      ),
      bindings: actions,
    }),
  );
};

/** A modal confirmation with explicit action state and invoker restoration metadata. */
export const ConfirmDialog: CatalogueComponent<ConfirmDialogProps> = (
  props: ConfirmDialogProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => ConfirmDialog(resolvedProps));
  }
  const {
    children,
    label: sourceLabel,
    title: sourceTitle,
    message: sourceMessage,
    description,
    details,
    tone: sourceTone,
    severity = "reversible",
    open = false,
    columns,
    controller,
    invokerId,
    layer = "modal",
    dismissible = true,
    disabled = false,
    loading = false,
    confirmDisabled = false,
    cancelDisabled = false,
    confirmLabel: sourceConfirmLabel,
    cancelLabel: sourceCancelLabel,
    dismissLabel,
    confirmCommandId = "confirm-dialog.confirm",
    cancelCommandId = "confirm-dialog.cancel",
    closeCommandId = cancelCommandId,
    confirmId,
    cancelId,
    defaultAction = "cancel",
    bindings,
    id,
    semantics: sourceSemantics,
    style: sourceStyle,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_FEEDBACK_LABEL, "confirmation");
  const title = boundedText(sourceTitle, MAX_FEEDBACK_LABEL, label);
  const message = boundedText(sourceMessage, MAX_FEEDBACK_TEXT, "are you sure?");
  const dialogDescription = boundedOptional(description, MAX_FEEDBACK_TEXT);
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  const tone = sourceTone ?? toneForSeverity(severity);
  const unavailable = disabled || loading || sourceStyle?.interaction?.disabled === true;
  const confirmUnavailable = unavailable || confirmDisabled;
  const cancelUnavailable = unavailable || cancelDisabled;
  const confirmText = boundedText(sourceConfirmLabel, MAX_FEEDBACK_LABEL, "confirm");
  const cancelText = boundedText(sourceCancelLabel, MAX_FEEDBACK_LABEL, "cancel");
  const rootBindings = feedbackBindings(
    bindings,
    dismissible,
    closeCommandId,
    boundedText(dismissLabel, MAX_FEEDBACK_LABEL, `cancel ${label}`),
    unavailable,
  );
  const controllerInvoker = controller?.snapshot.invokerId;
  const restorationTarget = controllerInvoker ?? invokerId;
  const semantics = dialogSemantics(
    sourceSemantics,
    label,
    dialogDescription,
    restorationTarget,
    unavailable,
  );
  const bodyChildren: UIChild[] = [
    Text({ text: title, tone: toneTextTone(tone) }),
    Text({ text: message }),
  ];
  for (const detail of boundedDetails(details))
    bodyChildren.push(Text({ text: detail, tone: "muted" }));
  if (dialogDescription !== undefined)
    bodyChildren.push(Text({ text: dialogDescription, tone: "muted" }));
  if (loading) bodyChildren.push(Text({ text: "loading...", tone: "muted" }));
  if (children !== undefined) bodyChildren.push(children);
  bodyChildren.push(
    NativeView({
      children: [
        Button({
          ...(confirmId === undefined ? {} : { id: confirmId }),
          label: confirmText,
          commandId: confirmCommandId,
          disabled: confirmUnavailable,
          semantics: { role: "button", state: { selected: defaultAction === "confirm" } },
          children: Text({ text: confirmText }),
        }),
        Button({
          ...(cancelId === undefined ? {} : { id: cancelId }),
          label: cancelText,
          commandId: cancelCommandId,
          disabled: cancelUnavailable,
          semantics: { role: "button", state: { selected: defaultAction === "cancel" } },
          children: Text({ text: cancelText }),
        }),
      ],
      style: confirmationActionStyle(narrow),
    }),
  );

  return dialogOverlay({
    ...rest,
    ...(id === undefined ? {} : { id }),
    children: NativeView({
      children: bodyChildren,
      style: { layout: { direction: "column", gap: 1, overflow: "clip" } },
    }),
    label,
    layer,
    open,
    controller,
    rootBindings,
    dialogSemantics: semantics,
    dialogStyle: dialogStyle(sourceStyle, unavailable, narrow),
    surfaceClassName: confirmationClassName(tone, loading, unavailable),
  });
};

interface DialogOverlayOptions extends UICommonProps {
  readonly label: string;
  readonly layer: "chrome" | "popover" | "modal" | "system";
  readonly open: boolean;
  readonly controller: DialogController | undefined;
  readonly rootBindings: AlertProps["bindings"];
  readonly dialogSemantics: UISemantics;
  readonly dialogStyle: UIStyle;
  /** Utility defaults are omitted when the caller selects a custom recipe. */
  readonly surfaceClassName?: string;
}

function dialogOverlay(options: DialogOverlayOptions): UIElement {
  const {
    children,
    controller,
    dialogSemantics: semantics,
    dialogStyle: style,
    surfaceClassName,
    layer,
    label,
    open,
    rootBindings: bindings,
    ...rest
  } = options;
  const isOpen = controller?.snapshot.open ?? open;
  if (!isOpen) {
    return NativeView(
      cleanProps({
        ...rest,
        children: undefined,
        semantics: undefined,
        bindings: undefined,
        style: closedOverlayStyle(),
      }),
    );
  }
  return NativeOverlay(
    cleanProps({
      ...rest,
      children,
      className: mergeUIClassName(
        style.recipe === undefined
          ? (surfaceClassName ?? UI_THEME_CLASS_NAMES["ui-dialog"])
          : undefined,
        rest.className,
      ),
      label,
      layer,
      style,
      semantics,
      bindings,
    }),
  );
}

interface FeedbackChildrenOptions {
  readonly children: UIChild | undefined;
  readonly ownerId: UIKey | undefined;
  readonly narrow: boolean;
  readonly title: string | undefined;
  readonly message: string;
  readonly description: string | undefined;
  readonly tone: FeedbackTone;
  readonly loading: boolean;
  readonly dismissible: boolean;
  readonly dismissLabel: string | undefined;
  readonly closeCommandId: string;
  readonly unavailable: boolean;
  readonly label: string;
}

function feedbackChildren(options: FeedbackChildrenOptions): UIChild[] {
  const content: UIChild[] = [];
  if (options.title !== undefined)
    content.push(Text({ text: options.title, tone: toneTextTone(options.tone) }));
  content.push(Text({ text: options.message }));
  if (options.description !== undefined)
    content.push(Text({ text: options.description, tone: "muted" }));
  if (options.loading) content.push(Text({ text: "loading...", tone: "muted" }));
  if (options.children !== undefined) content.push(options.children);
  if (options.dismissible) {
    const label = boundedText(options.dismissLabel, MAX_FEEDBACK_LABEL, `dismiss ${options.label}`);
    content.push(
      Button({
        ...(options.ownerId === undefined ? {} : { id: suffixedId(options.ownerId, "dismiss") }),
        label,
        commandId: options.closeCommandId,
        disabled: options.unavailable,
        ...(options.narrow
          ? {
              style: {
                layout: {
                  width: { kind: "percent" as const, basisPoints: 10_000 },
                  overflow: "clip" as const,
                },
              },
            }
          : {}),
        ...(options.ownerId === undefined
          ? {}
          : { semantics: { role: "button", relationships: [options.ownerId] } }),
        children: Text({ text: label }),
      }),
    );
  }
  return content;
}

function feedbackBindings(
  source: AlertProps["bindings"],
  dismissible: boolean,
  commandId: string,
  title: string,
  disabled: boolean,
): AlertProps["bindings"] {
  const bindings = source ?? (dismissible ? dismissBindings(commandId, title) : undefined);
  return disabled ? disableBindings(bindings) : bindings;
}

function feedbackStyle(
  style: UIStyle | undefined,
  disabled: boolean,
  focusable: boolean,
  narrow: boolean,
): UIStyle {
  return mergeInteraction(
    mergeLayout(style, {
      direction: style?.layout?.direction ?? "column",
      overflow: style?.layout?.overflow ?? "clip",
      ...(narrow && style?.layout?.width === undefined
        ? { width: { kind: "percent", basisPoints: 10_000 } }
        : {}),
    }),
    { disabled, focusable: focusable && !disabled },
  );
}

function confirmationClassName(tone: FeedbackTone, loading: boolean, disabled: boolean): string {
  const border =
    tone === "danger" ? "border-danger" : tone === "success" ? "border-success" : "border-accent";
  return [
    UI_THEME_CLASS_NAMES["ui-dialog"],
    border,
    loading ? "dim" : undefined,
    !loading && disabled ? UI_THEME_CLASS_NAMES["ui-disabled"] : undefined,
  ]
    .filter((value): value is string => value !== undefined)
    .join(" ");
}

function dialogStyle(style: UIStyle | undefined, disabled: boolean, narrow: boolean): UIStyle {
  return mergeInteraction(
    mergeLayout(style, {
      direction: style?.layout?.direction ?? "column",
      overflow: style?.layout?.overflow ?? "clip",
      ...(narrow ? { width: { kind: "percent", basisPoints: 10_000 } } : {}),
    }),
    { disabled, focusable: !disabled },
  );
}

function confirmationActionStyle(narrow: boolean): UIStyle {
  return {
    layout: {
      direction: narrow ? "column" : "row",
      gap: 1,
      overflow: "clip",
      ...(narrow ? { width: { kind: "percent", basisPoints: 10_000 } } : {}),
    },
  };
}

function feedbackSemantics(
  source: UISemantics | undefined,
  label: string,
  message: string,
  description: string | undefined,
  tone: FeedbackTone,
  disabled: boolean,
  role: "alert" | "status",
): UISemantics {
  return {
    ...source,
    role,
    name: source?.name ?? label,
    value: source?.value ?? message,
    ...(description === undefined && source?.description === undefined
      ? {}
      : { description: description ?? source?.description }),
    state: { ...source?.state, disabled },
    live:
      role === "alert"
        ? "assertive"
        : (source?.live ?? (tone === "danger" ? "assertive" : "polite")),
  };
}

function dialogSemantics(
  source: UISemantics | undefined,
  label: string,
  description: string | undefined,
  invokerId: UIKey | null | undefined,
  disabled: boolean,
): UISemantics {
  const relationships = source?.relationships === undefined ? [] : [...source.relationships];
  if (
    invokerId !== undefined &&
    invokerId !== null &&
    !relationships.some((relationship) => String(relationship) === String(invokerId))
  ) {
    relationships.push(invokerId);
  }
  return {
    ...source,
    role: "dialog",
    name: source?.name ?? label,
    ...(description === undefined && source?.description === undefined
      ? {}
      : { description: description ?? source?.description }),
    ...(relationships.length === 0 ? {} : { relationships }),
    state: { ...source?.state, disabled },
  };
}

function feedbackClassName(tone: FeedbackTone, loading: boolean, disabled: boolean): string {
  const surface = loading
    ? UI_THEME_CLASS_NAMES["ui-loading"]
    : tone === "danger"
      ? UI_THEME_CLASS_NAMES["ui-error"]
      : UI_THEME_CLASS_NAMES["ui-status"];
  const toneBorder =
    tone === "success" ? "border-success" : tone === "warning" ? "border-accent" : undefined;
  return [
    surface,
    toneBorder,
    !loading && disabled ? UI_THEME_CLASS_NAMES["ui-disabled"] : undefined,
  ]
    .filter((value): value is string => value !== undefined)
    .join(" ");
}

function toneTextTone(tone: FeedbackTone): "accent" | "danger" | "success" {
  switch (tone) {
    case "success":
      return "success";
    case "danger":
      return "danger";
    case "warning":
    case "info":
      return "accent";
  }
}

function toneForSeverity(severity: ConfirmDialogSeverity): FeedbackTone {
  switch (severity) {
    case "destructive":
      return "danger";
    case "permission":
      return "warning";
    case "reversible":
      return "info";
  }
}

function defaultMessage(tone: FeedbackTone): string {
  return tone === "danger" ? "something went wrong" : "notification";
}

function boundedDetails(details: string | readonly string[] | undefined): readonly string[] {
  if (details === undefined) return [];
  const values = typeof details === "string" ? [details] : details.slice(0, 32);
  return values
    .map((value) => boundedText(value, MAX_FEEDBACK_TEXT, ""))
    .filter((value) => value.length > 0);
}

function boundedOptional(value: string | undefined, maximum: number): string | undefined {
  return value === undefined ? undefined : boundedText(value, maximum, "");
}

function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  if (value === undefined) return fallback;
  const bounded = value.slice(0, maximum);
  const finalCodeUnit = bounded.charCodeAt(bounded.length - 1);
  const safe = finalCodeUnit >= 0xd800 && finalCodeUnit <= 0xdbff ? bounded.slice(0, -1) : bounded;
  return safe.trim().length === 0 ? fallback : safe;
}

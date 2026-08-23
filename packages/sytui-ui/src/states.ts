import type { CatalogueComponent } from "./component-types.ts";
import {
  Text as NativeText,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type StyleClassName,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";

const MAX_STATUS_DESCRIPTION_LENGTH = 16_384;
const MAX_STATUS_NAME_LENGTH = 4_096;
const MAX_STATUS_VALUE_LENGTH = 65_536;

/** Stable lifecycle states shared by data-bearing surfaces. */
export type StatusStateKind = "empty" | "loading" | "failure";

export interface StatusStateProps extends UICommonProps {
  readonly kind: StatusStateKind;
  readonly label?: string;
  readonly message?: string;
  readonly description?: string;
}

export type EmptyStateProps = Omit<StatusStateProps, "kind">;
export type LoadingStateProps = Omit<StatusStateProps, "kind">;
export type FailureStateProps = Omit<StatusStateProps, "kind">;

/** A visible, semantic lifecycle message that remains useful without colour. */
export const StatusState: CatalogueComponent<StatusStateProps> = (
  props: StatusStateProps,
): UIElement => {
  const {
    children,
    className: sourceClassName,
    kind,
    label: sourceLabel,
    message: sourceMessage,
    description,
    ...rest
  } = props;
  const label = statusText(sourceLabel, defaultLabel(kind), MAX_STATUS_NAME_LENGTH);
  const message = statusText(sourceMessage, defaultMessage(kind), MAX_STATUS_VALUE_LENGTH);
  const content = children ?? [
    NativeText({ text: message, className: messageClassName(kind) }),
    ...(description === undefined
      ? []
      : [NativeText({ text: description, className: "fg-muted" })]),
  ];
  return NativeView(
    cleanProps({
      ...rest,
      children: content,
      className: mergeUIClassName(
        rest.style?.recipe === undefined ? statusClassName(kind) : undefined,
        sourceClassName,
      ),
      label,
      style: mergeLayout(rest.style),
      semantics: statusSemantics(rest.semantics, kind, label, message, description),
    }),
  );
};

/** Renders a stable empty state instead of leaving a data surface blank. */
export const EmptyState: CatalogueComponent<EmptyStateProps> = (
  props: EmptyStateProps,
): UIElement => StatusState({ ...props, kind: "empty" });

/** Renders a stable in-progress state without requiring animation. */
export const LoadingState: CatalogueComponent<LoadingStateProps> = (
  props: LoadingStateProps,
): UIElement => StatusState({ ...props, kind: "loading" });

/** Renders an actionable failure state while retaining caller-owned recovery text. */
export const FailureState: CatalogueComponent<FailureStateProps> = (
  props: FailureStateProps,
): UIElement => StatusState({ ...props, kind: "failure" });

function defaultLabel(kind: StatusStateKind): string {
  switch (kind) {
    case "empty":
      return "empty state";
    case "loading":
      return "loading state";
    case "failure":
      return "failure state";
  }
}

function defaultMessage(kind: StatusStateKind): string {
  switch (kind) {
    case "empty":
      return "nothing to show";
    case "loading":
      return "loading...";
    case "failure":
      return "unable to load content";
  }
}

function statusClassName(kind: StatusStateKind): string {
  switch (kind) {
    case "empty":
      return UI_THEME_CLASS_NAMES["ui-status-empty"];
    case "loading":
      return UI_THEME_CLASS_NAMES["ui-status-loading"];
    case "failure":
      return UI_THEME_CLASS_NAMES["ui-status-failure"];
  }
}

function messageClassName(kind: StatusStateKind): StyleClassName {
  switch (kind) {
    case "empty":
      return "fg-muted dim";
    case "loading":
      return "fg-accent dim";
    case "failure":
      return "fg-danger bold";
  }
}

function mergeLayout(style: UIStyle | undefined): UIStyle {
  return {
    ...style,
    layout: {
      ...style?.layout,
      direction: style?.layout?.direction ?? "column",
      width: style?.layout?.width ?? { kind: "percent", basisPoints: 10_000 },
      overflow: style?.layout?.overflow ?? "clip",
    },
  };
}

function statusSemantics(
  source: UISemantics | undefined,
  kind: StatusStateKind,
  label: string,
  message: string,
  description: string | undefined,
): UISemantics {
  const semanticDescription = description ?? source?.description;
  return {
    ...source,
    role: "status",
    name: statusText(source?.name, label, MAX_STATUS_NAME_LENGTH),
    value: statusText(source?.value, message, MAX_STATUS_VALUE_LENGTH),
    ...(semanticDescription === undefined
      ? {}
      : {
          description: boundedStatusText(semanticDescription, MAX_STATUS_DESCRIPTION_LENGTH),
        }),
    live:
      source?.live ?? (kind === "failure" ? "assertive" : kind === "loading" ? "polite" : "off"),
  };
}

function boundedStatusText(value: string, maximumLength: number): string {
  if (value.length <= maximumLength) return value;
  const bounded = value.slice(0, maximumLength);
  const finalCodeUnit = bounded.charCodeAt(bounded.length - 1);
  return finalCodeUnit >= 0xd800 && finalCodeUnit <= 0xdbff ? bounded.slice(0, -1) : bounded;
}

function statusText(value: string | undefined, fallback: string, maximumLength: number): string {
  const bounded = boundedStatusText(value ?? fallback, maximumLength);
  return bounded.trim().length === 0 ? fallback : bounded;
}

function cleanProps(props: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}

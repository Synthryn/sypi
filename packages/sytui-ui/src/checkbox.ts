import type { CatalogueComponent } from "./component-types.ts";
import { View as NativeView, type UICommonProps, type UIElement } from "@sytui/jsx";
import { truncateGraphemes, truncateToCells, type UnicodeProfileId } from "@sytui/core";
import {
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  withRole,
} from "./component-helpers.ts";
import { actionBindings, cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { withResponsiveColumns } from "./responsive.ts";

const DEFAULT_COLUMNS = 80;
const MAX_COLUMNS = 32_768;
const MAX_LABEL_LENGTH = 4_096;
const MAX_ERROR_LENGTH = 4_096;

export interface CheckboxProps extends UICommonProps {
  readonly label?: string;
  readonly checked?: boolean;
  readonly disabled?: boolean;
  /** Loading controls stay visible but cannot be activated until ready. */
  readonly loading?: boolean;
  /** A bounded message rendered after the label and exposed to assistive output. */
  readonly error?: string;
  /** Terminal columns used to keep the text-first representation bounded. */
  readonly columns?: number;
  /** Unicode width profile used for the text-first representation. */
  readonly unicodeProfile?: UnicodeProfileId;
  readonly commandId?: string;
}

/** A controlled, text-first checkbox with paired keyboard and pointer activation. */
export const Checkbox: CatalogueComponent<CheckboxProps> = (props: CheckboxProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Checkbox(resolvedProps));
  }
  const {
    children,
    className: sourceClassName,
    label: sourceLabel = "checkbox",
    checked = false,
    disabled = false,
    loading = false,
    error: sourceError,
    columns,
    unicodeProfile,
    commandId = "checkbox.toggle",
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_LABEL_LENGTH, "checkbox");
  const error = normalizeMessage(sourceError, MAX_ERROR_LENGTH);
  const unavailable =
    disabled ||
    loading ||
    rest.style?.interaction?.disabled === true ||
    rest.semantics?.state?.disabled === true;
  const marker = loading ? "[~]" : checked ? "[x]" : "[ ]";
  const suffix = loading ? " loading" : error === undefined ? "" : ` error: ${error}`;
  const text = fitColumns(`${marker} ${label}${suffix}`, boundedColumns(columns), unicodeProfile);
  const description = descriptionFor(rest.semantics?.description, loading, error);

  return NativeView(
    cleanProps({
      ...rest,
      className: mergeUIClassName(
        mergeUIClassName(
          rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-checkbox"] : undefined,
          unavailable ? "dim fg-muted" : undefined,
        ),
        sourceClassName,
      ),
      label,
      children: [Text({ text }), ...(children === undefined ? [] : [children])],
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "row",
          width: fraction(1),
          overflow: rest.style?.layout?.overflow ?? "clip",
        }),
        { disabled: unavailable, focusable: true },
      ),
      semantics: withRole(
        {
          ...rest.semantics,
          ...(description === undefined ? {} : { description }),
          state: { ...rest.semantics?.state, checked, disabled: unavailable },
        },
        "checkbox",
        label,
      ),
      bindings:
        rest.bindings === undefined
          ? actionBindings(commandId, `toggle ${label}`, unavailable, ["Enter", " "])
          : unavailable
            ? disableBindings(rest.bindings)
            : rest.bindings,
    }),
  );
};

function boundedColumns(value: number | undefined): number {
  if (value === undefined) return DEFAULT_COLUMNS;
  if (!Number.isSafeInteger(value)) return 1;
  return Math.max(1, Math.min(MAX_COLUMNS, value));
}

function boundedText(value: string, maximum: number, fallback: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  if (normalized.length <= maximum) return normalized;
  return truncateGraphemes(normalized, maximum);
}

function normalizeMessage(value: string | undefined, maximum: number): string | undefined {
  if (value === undefined) return undefined;
  const normalized = boundedText(value, maximum, "");
  return normalized.length === 0 ? undefined : normalized;
}

function fitColumns(value: string, columns: number, profile: UnicodeProfileId | undefined): string {
  return truncateToCells(value, columns, "...", { profile });
}

function descriptionFor(
  source: string | undefined,
  loading: boolean,
  error: string | undefined,
): string | undefined {
  const parts = [
    source?.trim(),
    loading ? "loading" : undefined,
    error === undefined ? undefined : `error: ${error}`,
  ].filter((part): part is string => part !== undefined && part.length > 0);
  return parts.length === 0 ? undefined : parts.join("; ");
}

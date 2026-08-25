import type {
  Component,
  Input,
  RenderContext,
  SelectList,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { getSelectListTheme, theme } from "../../modes/interactive/theme/theme.ts";

const DEFAULT_CHOICE_ROWS = 5;

interface FormFieldBase<Key extends string, Value> {
  readonly key: Key;
  readonly label: string;
  readonly description?: string;
  readonly initialValue: Value;
  validate?(value: Value): string | undefined;
}

export interface TextFormField<Key extends string = string> extends FormFieldBase<Key, string> {
  readonly kind: "text";
  readonly placeholder?: string;
  readonly initialCursor?: "start" | "end";
}

export interface FormChoice<Value> {
  readonly value: Value;
  readonly label: string;
  readonly description?: string;
  readonly disabled?: boolean;
}

export interface ChoiceFormField<
  Key extends string = string,
  Value = unknown,
> extends FormFieldBase<Key, Value> {
  readonly kind: "choice";
  readonly choices: readonly FormChoice<Value>[];
  readonly emptyState?: string;
}

interface BooleanFieldPresentation {
  readonly trueLabel?: string;
  readonly falseLabel?: string;
}

export interface BooleanFormField<Key extends string = string>
  extends FormFieldBase<Key, boolean>, BooleanFieldPresentation {
  readonly kind: "boolean";
}

export interface ConfirmFormField<Key extends string = string>
  extends FormFieldBase<Key, boolean>, BooleanFieldPresentation {
  readonly kind: "confirm";
}

export type FormFieldDefinition =
  | TextFormField
  | ChoiceFormField
  | BooleanFormField
  | ConfirmFormField;

type FormFieldValue<Field extends FormFieldDefinition> = Field extends TextFormField
  ? string
  : Field extends ChoiceFormField<string, infer Value>
    ? Value
    : Field extends BooleanFormField | ConfirmFormField
      ? boolean
      : never;

export type FormValues<Fields extends readonly FormFieldDefinition[]> = {
  readonly [Field in Fields[number] as Field["key"]]: FormFieldValue<Field>;
};

export interface FormSubmitContext {
  readonly signal: AbortSignal;
}

export interface FormTheme extends SelectListTheme {
  readonly label: (text: string, focused: boolean) => string;
  readonly value: (text: string, focused: boolean) => string;
  readonly fieldDescription: (text: string) => string;
  readonly error: (text: string) => string;
  readonly action: (text: string, enabled: boolean) => string;
  readonly legend: (text: string) => string;
}

export interface FormOptions<Fields extends readonly FormFieldDefinition[]> {
  readonly fields: Fields;
  readonly theme?: FormTheme;
  readonly emptyState?: string;
  readonly requestRender?: () => void;
  readonly onSubmit?: (
    values: FormValues<Fields>,
    context: FormSubmitContext,
  ) => void | Promise<void>;
  readonly onCancel?: () => void;
}

interface FieldRuntimeBase<Field extends FormFieldDefinition> {
  readonly field: Field;
  readonly index: number;
  readonly control: Component;
  issue: string | undefined;
}

export interface TextFieldRuntime extends FieldRuntimeBase<TextFormField> {
  readonly kind: "text";
  readonly input: Input;
}

export interface ChoiceFieldRuntime extends FieldRuntimeBase<ChoiceFormField> {
  readonly kind: "choice";
  readonly list: SelectList;
  value: unknown;
}

export interface BooleanFieldRuntime extends FieldRuntimeBase<BooleanFormField | ConfirmFormField> {
  readonly kind: "boolean";
  readonly list: SelectList;
  value: boolean;
}

export type FieldRuntime = TextFieldRuntime | ChoiceFieldRuntime | BooleanFieldRuntime;
export type FormStatus = "active" | "submitting" | "submitted" | "cancelled" | "disposed";

export interface FieldRange {
  readonly start: number;
  readonly end: number;
}

export interface FormLayout {
  readonly lines: string[];
  readonly fields: readonly FieldRange[];
}

export function defaultFormTheme(): FormTheme {
  const listTheme = getSelectListTheme();
  return {
    ...listTheme,
    label: (text, focused): string =>
      focused ? theme.bold(theme.fg("accent", text)) : theme.bold(text),
    value: (text, focused): string =>
      focused ? theme.fg("accent", text) : theme.fg("muted", text),
    fieldDescription: (text): string => theme.fg("muted", text),
    error: (text): string => theme.fg("error", text),
    action: (text, enabled): string =>
      enabled ? theme.bold(theme.fg("accent", text)) : theme.fg("dim", text),
    legend: (text): string => theme.fg("dim", text),
  };
}

export function dimension(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

export function viewportRows(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

export function singleLine(value: string): string {
  return value.replace(/[\r\n]+/gu, " ").trim();
}

export function errorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : String(error);
  return singleLine(message) || fallback;
}

export function validationIssue(issue: string | undefined): string | undefined {
  if (issue === undefined) return undefined;
  return singleLine(issue) || "invalid value";
}

export function indentFor(width: number): string {
  return width >= 3 ? "  " : "";
}

export function addIndented(lines: string[], rendered: readonly string[], indent: string): void {
  for (const line of rendered) lines.push(indent + line);
}

export function clippedContext(
  parent: RenderContext,
  start: number,
  rows: number,
  rowOffset = 0,
  columnOffset = 0,
): RenderContext {
  return {
    publish(region): void {
      const regionStart = rowOffset + region.row;
      const regionEnd = regionStart + region.height;
      const visibleStart = Math.max(start, regionStart);
      const visibleEnd = Math.min(start + rows, regionEnd);
      if (visibleEnd <= visibleStart) return;
      parent.publish({
        ...region,
        column: columnOffset + region.column,
        row: visibleStart - start,
        height: visibleEnd - visibleStart,
      });
    },
    offset(moreRows, moreColumns = 0): RenderContext {
      return clippedContext(parent, start, rows, rowOffset + moreRows, columnOffset + moreColumns);
    },
  };
}

export { DEFAULT_CHOICE_ROWS };

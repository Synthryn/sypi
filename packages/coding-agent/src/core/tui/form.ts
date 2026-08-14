import {
  type CancelClaim,
  type Component,
  type Focusable,
  Input,
  matchesKey,
  type PointerIntent,
  type RenderContext,
  type SelectItem,
  SelectList,
  type SelectListTheme,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import { getSelectListTheme, theme } from "../../modes/interactive/theme/theme.ts";
import { clampLines } from "./width.ts";

const DEFAULT_CHOICE_ROWS = 5;
const WIDE_FIELD_COLUMNS = 36;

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

interface TextFieldRuntime extends FieldRuntimeBase<TextFormField> {
  readonly kind: "text";
  readonly input: Input;
}

interface ChoiceFieldRuntime extends FieldRuntimeBase<ChoiceFormField> {
  readonly kind: "choice";
  readonly list: SelectList;
  value: unknown;
}

interface BooleanFieldRuntime extends FieldRuntimeBase<BooleanFormField | ConfirmFormField> {
  readonly kind: "boolean";
  readonly list: SelectList;
  value: boolean;
}

type FieldRuntime = TextFieldRuntime | ChoiceFieldRuntime | BooleanFieldRuntime;
type FormStatus = "active" | "submitting" | "submitted" | "cancelled" | "disposed";

interface FieldRange {
  readonly start: number;
  readonly end: number;
}

interface FormLayout {
  readonly lines: string[];
  readonly fields: readonly FieldRange[];
}

function defaultFormTheme(): FormTheme {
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

function dimension(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function viewportRows(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function singleLine(value: string): string {
  return value.replace(/[\r\n]+/gu, " ").trim();
}

function errorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : String(error);
  return singleLine(message) || fallback;
}

function validationIssue(issue: string | undefined): string | undefined {
  if (issue === undefined) return undefined;
  return singleLine(issue) || "invalid value";
}

function indentFor(width: number): string {
  return width >= 3 ? "  " : "";
}

function addIndented(lines: string[], rendered: readonly string[], indent: string): void {
  for (const line of rendered) lines.push(indent + line);
}

function clippedContext(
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

/** A staged, typed form that composes the shared text and selection controls. */
export class Form<const Fields extends readonly FormFieldDefinition[]>
  implements Component, Focusable
{
  readonly cancelClaim: CancelClaim;
  readonly inputLayer: TuiInputLayer;

  private readonly options: FormOptions<Fields>;
  private readonly formTheme: FormTheme;
  private readonly runtimes: readonly FieldRuntime[];
  private focusIndex = 0;
  private hasFocus = true;
  private status: FormStatus = "active";
  private formIssue: string | undefined;
  private submitController: AbortController | undefined;

  constructor(options: FormOptions<Fields>) {
    this.options = options;
    this.formTheme = options.theme ?? defaultFormTheme();
    this.assertUniqueKeys(options.fields);
    this.runtimes = options.fields.map((field, index) => this.createRuntime(field, index));
    this.syncInputFocus();
    this.inputLayer = {
      pointerPolicy: "full",
      handleInput: (event): void => this.handleTypedInput(event),
    };
    this.cancelClaim = {
      rung: "focused-layer",
      isActive: (): boolean => this.status === "active" || this.status === "submitting",
      settle: (): void => {
        this.cancel();
      },
    };
  }

  get focused(): boolean {
    return this.hasFocus;
  }

  set focused(value: boolean) {
    this.hasFocus = value;
    this.syncInputFocus();
  }

  get focusedKey(): Fields[number]["key"] | undefined {
    return this.runtimes[this.focusIndex]?.field.key;
  }

  get dirty(): boolean {
    return this.runtimes.some((runtime) => this.runtimeDirty(runtime));
  }

  get submitting(): boolean {
    return this.status === "submitting";
  }

  getValues(): FormValues<Fields> {
    const values = this.runtimes.map((runtime) => [runtime.field.key, this.runtimeValue(runtime)]);
    return Object.fromEntries(values) as FormValues<Fields>;
  }

  getFieldIssue(key: Fields[number]["key"]): string | undefined {
    return this.runtimes.find((runtime) => runtime.field.key === key)?.issue;
  }

  focusField(key: Fields[number]["key"]): boolean {
    const index = this.runtimes.findIndex((runtime) => runtime.field.key === key);
    if (index < 0 || this.status !== "active") return false;
    this.setFocus(index);
    return true;
  }

  handleInput(data: string): void {
    if (this.status === "disposed" || this.status === "submitted" || this.status === "cancelled")
      return;
    if (matchesKey(data, "escape")) {
      this.cancel();
      return;
    }
    if (this.status === "submitting") return;
    if (matchesKey(data, "shift+tab")) {
      this.moveFocus(-1);
      return;
    }
    if (matchesKey(data, "tab")) {
      this.moveFocus(1);
      return;
    }

    const runtime = this.runtimes[this.focusIndex];
    if (runtime === undefined) {
      if (matchesKey(data, "enter")) void this.submit();
      return;
    }
    if (runtime.kind === "choice" && runtime.field.choices.length === 0) {
      if (matchesKey(data, "enter")) this.advance(runtime);
      return;
    }
    if (runtime.kind === "text") {
      const before = runtime.input.getValue();
      runtime.input.handleInput(data);
      if (runtime.input.getValue() !== before) this.changed(runtime);
      return;
    }
    runtime.list.handleInput(data);
  }

  render(width: number, context?: RenderContext): string[] {
    const columns = dimension(width);
    return clampLines(this.layout(columns, context).lines, columns);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    const columns = dimension(width);
    const height = viewportRows(rows);
    if (height === 0) return [];
    const measured = this.layout(columns, undefined, height);
    const start = this.viewportStart(measured, height);
    const renderContext =
      context === undefined ? undefined : clippedContext(context, start, height);
    const rendered = this.layout(columns, renderContext, height).lines.slice(start, start + height);
    return clampLines(rendered, columns);
  }

  getContentRows(width: number): number {
    return this.layout(dimension(width)).lines.length;
  }

  invalidate(): void {
    for (const runtime of this.runtimes) runtime.control.invalidate();
  }

  async submit(): Promise<boolean> {
    if (this.status !== "active") return false;
    if (!this.validateAll()) return false;

    const controller = new AbortController();
    this.submitController = controller;
    this.status = "submitting";
    this.formIssue = undefined;
    this.requestRender();
    try {
      await this.options.onSubmit?.(this.getValues(), { signal: controller.signal });
      if (controller.signal.aborted || this.status !== "submitting") return false;
      this.status = "submitted";
      this.requestRender();
      return true;
    } catch (error: unknown) {
      if (controller.signal.aborted || this.status !== "submitting") return false;
      this.status = "active";
      this.formIssue = errorMessage(error, "submit failed");
      this.requestRender();
      return false;
    } finally {
      if (this.submitController === controller) this.submitController = undefined;
    }
  }

  cancel(): boolean {
    if (this.status === "disposed" || this.status === "cancelled" || this.status === "submitted")
      return false;
    this.submitController?.abort();
    this.submitController = undefined;
    this.status = "cancelled";
    this.options.onCancel?.();
    this.requestRender();
    return true;
  }

  dispose(): void {
    if (this.status === "disposed") return;
    this.submitController?.abort();
    this.submitController = undefined;
    this.status = "disposed";
    for (const runtime of this.runtimes) runtime.control.dispose?.();
  }

  private assertUniqueKeys(fields: readonly FormFieldDefinition[]): void {
    const keys = new Set<string>();
    for (const field of fields) {
      if (field.key === "") throw new Error("form field key must not be empty");
      if (keys.has(field.key)) throw new Error(`form field key must be unique: ${field.key}`);
      keys.add(field.key);
    }
  }

  private createRuntime(field: FormFieldDefinition, index: number): FieldRuntime {
    if (field.kind === "text") return this.createTextRuntime(field, index);
    if (field.kind === "choice") return this.createChoiceRuntime(field, index);
    return this.createBooleanRuntime(field, index);
  }

  private createTextRuntime(field: TextFormField, index: number): TextFieldRuntime {
    const input = new Input();
    input.setValue(field.initialValue);
    input.handleInput("\x05");
    const runtime: TextFieldRuntime = {
      kind: "text",
      field,
      index,
      input,
      control: input,
      issue: undefined,
    };
    input.onSubmit = (): void => this.advance(runtime);
    input.onEscape = (): void => {
      this.cancel();
    };
    return runtime;
  }

  private createChoiceRuntime(field: ChoiceFormField, index: number): ChoiceFieldRuntime {
    const items: SelectItem[] = field.choices.map((choice, choiceIndex) => ({
      value: String(choiceIndex),
      label: choice.label,
      ...(choice.description === undefined ? {} : { description: choice.description }),
      ...(choice.disabled === undefined ? {} : { disabled: choice.disabled }),
    }));
    const list = new SelectList(items, this.choiceRows(items.length), this.formTheme, {
      regionIdPrefix: `form-choice-${index}`,
    });
    const runtime: ChoiceFieldRuntime = {
      kind: "choice",
      field,
      index,
      list,
      control: list,
      value: field.initialValue,
      issue: undefined,
    };
    const initialIndex = field.choices.findIndex((choice) =>
      Object.is(choice.value, field.initialValue),
    );
    if (initialIndex >= 0) list.setSelectedIndex(initialIndex);
    list.onSelect = (item): void => {
      const choice = field.choices[Number(item.value)];
      if (choice === undefined) return;
      runtime.value = choice.value;
      this.changed(runtime);
      this.advance(runtime);
    };
    list.onSelectionChange = (): void => this.requestRender();
    list.onCancel = (): void => {
      this.cancel();
    };
    return runtime;
  }

  private createBooleanRuntime(
    field: BooleanFormField | ConfirmFormField,
    index: number,
  ): BooleanFieldRuntime {
    const trueLabel = field.trueLabel ?? (field.kind === "confirm" ? "yes" : "on");
    const falseLabel = field.falseLabel ?? (field.kind === "confirm" ? "no" : "off");
    const list = new SelectList(
      [
        { value: "true", label: trueLabel },
        { value: "false", label: falseLabel },
      ],
      2,
      this.formTheme,
      { regionIdPrefix: `form-boolean-${index}` },
    );
    const runtime: BooleanFieldRuntime = {
      kind: "boolean",
      field,
      index,
      list,
      control: list,
      value: field.initialValue,
      issue: undefined,
    };
    list.setSelectedIndex(field.initialValue ? 0 : 1);
    list.onSelect = (item): void => {
      runtime.value = item.value === "true";
      this.changed(runtime);
      this.advance(runtime);
    };
    list.onSelectionChange = (): void => this.requestRender();
    list.onCancel = (): void => {
      this.cancel();
    };
    return runtime;
  }

  private handleTypedInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private moveFocus(delta: number): void {
    const count = this.runtimes.length;
    if (count === 0) return;
    this.setFocus((this.focusIndex + delta + count) % count);
  }

  private setFocus(index: number): void {
    if (index === this.focusIndex || index < 0 || index >= this.runtimes.length) return;
    this.focusIndex = index;
    this.formIssue = undefined;
    this.syncInputFocus();
    this.requestRender();
  }

  private syncInputFocus(): void {
    for (const runtime of this.runtimes) {
      if (runtime.kind === "text") {
        runtime.input.focused = this.hasFocus && runtime.index === this.focusIndex;
      }
    }
  }

  private changed(runtime: FieldRuntime): void {
    runtime.issue = undefined;
    this.formIssue = undefined;
    this.requestRender();
  }

  private advance(runtime: FieldRuntime): void {
    const issue = this.validateRuntime(runtime);
    runtime.issue = issue;
    if (issue !== undefined) {
      this.setFocus(runtime.index);
      this.requestRender();
      return;
    }
    if (runtime.index < this.runtimes.length - 1) this.setFocus(runtime.index + 1);
    else void this.submit();
  }

  private validateAll(): boolean {
    let firstInvalid = -1;
    for (const runtime of this.runtimes) {
      runtime.issue = this.validateRuntime(runtime);
      if (firstInvalid < 0 && runtime.issue !== undefined) firstInvalid = runtime.index;
    }
    if (firstInvalid < 0) return true;
    this.setFocus(firstInvalid);
    this.requestRender();
    return false;
  }

  private validateRuntime(runtime: FieldRuntime): string | undefined {
    try {
      if (runtime.kind === "text") {
        return validationIssue(runtime.field.validate?.(runtime.input.getValue()));
      }
      if (runtime.kind === "choice") {
        if (runtime.field.choices.length === 0) {
          return singleLine(runtime.field.emptyState ?? "no options available");
        }
        if (!runtime.field.choices.some((choice) => Object.is(choice.value, runtime.value))) {
          return "choose a listed value";
        }
        return validationIssue(runtime.field.validate?.(runtime.value));
      }
      return validationIssue(runtime.field.validate?.(runtime.value));
    } catch (error: unknown) {
      return errorMessage(error, "invalid value");
    }
  }

  private runtimeValue(runtime: FieldRuntime): unknown {
    return runtime.kind === "text" ? runtime.input.getValue() : runtime.value;
  }

  private runtimeDirty(runtime: FieldRuntime): boolean {
    return !Object.is(this.runtimeValue(runtime), runtime.field.initialValue);
  }

  private runtimeSummary(runtime: FieldRuntime): string {
    if (runtime.kind === "text") {
      const value = runtime.input.getValue();
      if (value !== "") return value;
      return runtime.field.placeholder === undefined || runtime.field.placeholder === ""
        ? "(empty)"
        : runtime.field.placeholder;
    }
    if (runtime.kind === "choice") {
      return (
        runtime.field.choices.find((choice) => Object.is(choice.value, runtime.value))?.label ??
        "(invalid choice)"
      );
    }
    if (runtime.value) {
      return runtime.field.trueLabel ?? (runtime.field.kind === "confirm" ? "yes" : "on");
    }
    return runtime.field.falseLabel ?? (runtime.field.kind === "confirm" ? "no" : "off");
  }

  private choiceRows(itemCount: number, viewportHeight?: number): number {
    const natural = Math.min(Math.max(itemCount, 1), DEFAULT_CHOICE_ROWS);
    if (viewportHeight === undefined) return natural;
    return Math.max(1, Math.min(natural, viewportHeight - 2));
  }

  private layout(width: number, context?: RenderContext, viewportHeight?: number): FormLayout {
    const lines: string[] = [];
    const fields: FieldRange[] = [];
    const showDescriptions = viewportHeight === undefined || viewportHeight >= 5;

    if (this.runtimes.length === 0) {
      lines.push(
        this.formTheme.fieldDescription(this.options.emptyState ?? "no fields configured"),
      );
    }

    for (const runtime of this.runtimes) {
      const start = lines.length;
      this.publishFieldRegion(context, runtime, start, width);
      this.renderField(lines, runtime, width, context?.offset(start), {
        showDescription: showDescriptions,
        ...(viewportHeight === undefined ? {} : { viewportHeight }),
      });
      fields.push({ start, end: lines.length });
    }

    if (this.formIssue !== undefined) {
      lines.push(...this.renderWrapped(this.formIssue, width, this.formTheme.error));
    }
    const footerRow = lines.length;
    lines.push(this.renderFooter(width));
    this.publishSubmitRegion(context, footerRow, width);
    return { lines, fields };
  }

  private renderField(
    lines: string[],
    runtime: FieldRuntime,
    width: number,
    context: RenderContext | undefined,
    options: { readonly showDescription: boolean; readonly viewportHeight?: number },
  ): void {
    const focused = runtime.index === this.focusIndex;
    const marker = focused ? "→ " : "  ";
    const dirty = this.runtimeDirty(runtime) ? " *" : "";
    const label = singleLine(runtime.field.label) || runtime.field.key;
    const summary = this.runtimeSummary(runtime);
    const labelText = this.formTheme.label(`${marker}${label}${dirty}`, focused);
    const valueText = this.formTheme.value(summary, focused);
    if (width >= WIDE_FIELD_COLUMNS) {
      lines.push(truncateToWidth(`${labelText}  ${valueText}`, width, "…"));
    } else {
      lines.push(truncateToWidth(labelText, width, "…"));
      lines.push(truncateToWidth(`${indentFor(width)}${valueText}`, width, "…"));
    }

    if (options.showDescription && runtime.field.description !== undefined) {
      const description = singleLine(runtime.field.description);
      if (description !== "") {
        lines.push(...this.renderWrapped(description, width, this.formTheme.fieldDescription));
      }
    }

    if (focused) {
      const indent = indentFor(width);
      const childWidth = Math.max(1, width - visibleWidth(indent));
      const controlRow = lines.length;
      if (runtime.kind === "text") {
        addIndented(lines, runtime.input.render(childWidth), indent);
      } else if (runtime.kind === "choice" && runtime.field.choices.length === 0) {
        lines.push(
          truncateToWidth(
            indent +
              this.formTheme.fieldDescription(
                singleLine(runtime.field.emptyState ?? "no options available"),
              ),
            width,
            "…",
          ),
        );
      } else {
        const itemCount = runtime.kind === "choice" ? runtime.field.choices.length : 2;
        runtime.list.setMaxVisible(this.choiceRows(itemCount, options.viewportHeight));
        addIndented(
          lines,
          runtime.list.render(childWidth, context?.offset(controlRow, visibleWidth(indent))),
          indent,
        );
      }
    }

    if (runtime.issue !== undefined) {
      lines.push(...this.renderWrapped(runtime.issue, width, this.formTheme.error));
    }
  }

  private renderWrapped(value: string, width: number, style: (text: string) => string): string[] {
    const indent = indentFor(width);
    const contentWidth = Math.max(1, width - visibleWidth(indent));
    return wrapTextWithAnsi(singleLine(value), contentWidth).map((line) =>
      truncateToWidth(indent + style(line), width, "…"),
    );
  }

  private renderFooter(width: number): string {
    if (this.status === "submitted") return this.formTheme.legend("submitted");
    const enabled = this.status === "active";
    const action = this.formTheme.action("[submit]", enabled);
    if (this.status === "submitting") {
      return truncateToWidth(`${action}  submitting · esc cancel`, width, "…");
    }
    const state = this.dirty ? "modified · " : "";
    const legend =
      width >= 52
        ? `${state}click fields · tab/shift+tab fields · enter next/submit · esc cancel`
        : width >= 24
          ? `${state}click fields · tab · enter · esc`
          : `${state}click · tab · enter · esc`;
    return truncateToWidth(`${action}  ${this.formTheme.legend(legend)}`, width, "…");
  }

  private publishFieldRegion(
    context: RenderContext | undefined,
    runtime: FieldRuntime,
    row: number,
    width: number,
  ): void {
    context?.publish({
      id: `form-field-${runtime.index}`,
      column: 0,
      row,
      width,
      height: 1,
      clickOnly: true,
      handlePointer: (intent): void => this.handleFieldPointer(runtime.index, intent),
    });
  }

  private handleFieldPointer(index: number, intent: PointerIntent): void {
    if (intent.kind === "activate" && this.status === "active") this.setFocus(index);
  }

  private publishSubmitRegion(
    context: RenderContext | undefined,
    row: number,
    width: number,
  ): void {
    const actionWidth = Math.min(width, visibleWidth("[submit]"));
    context?.publish({
      id: "form-submit",
      column: 0,
      row,
      width: Math.max(1, actionWidth),
      height: 1,
      clickOnly: true,
      handlePointer: (intent): void => {
        if (intent.kind === "activate") void this.submit();
      },
    });
  }

  private viewportStart(layout: FormLayout, rows: number): number {
    if (layout.lines.length <= rows) return 0;
    const focused = layout.fields[this.focusIndex];
    if (focused === undefined) return 0;
    const blockRows = focused.end - focused.start;
    if (blockRows >= rows) return focused.start;
    return Math.min(focused.start, Math.max(0, focused.end - rows));
  }

  private requestRender(): void {
    if (this.status !== "disposed") this.options.requestRender?.();
  }
}

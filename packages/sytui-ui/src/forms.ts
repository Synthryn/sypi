import type { CatalogueComponent } from "./component-types.ts";
import {
  Text as NativeText,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIChild,
  type UISemantics,
} from "@sytui/jsx";
import { Button, Text } from "./controls.ts";
import { disableBindings, mergeInteraction, mergeLayout } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";

const MAX_FORM_LABEL_LENGTH = 4_096;
const MAX_FORM_DESCRIPTION_LENGTH = 16_384;
const MAX_FORM_ERROR_LENGTH = 16_384;

export interface FormProps extends UICommonProps {
  readonly label?: string;
  readonly description?: string;
  readonly error?: string;
  readonly invalid?: boolean;
  readonly disabled?: boolean;
  readonly submitLabel?: string;
  readonly submitCommandId?: string;
  /** Replace the default submit button; custom controls own their bindings. */
  readonly submit?: UIChild;
}

export interface FormFieldProps extends UICommonProps {
  readonly label: string;
  readonly description?: string;
  readonly error?: string;
  readonly invalid?: boolean;
  readonly disabled?: boolean;
}

/** A controlled, semantic form surface with a portable submit action. */
export const Form: CatalogueComponent<FormProps> = (props: FormProps): UIElement => {
  const {
    children,
    label: sourceLabel,
    description,
    error,
    invalid = false,
    disabled = false,
    submitLabel: sourceSubmitLabel,
    submitCommandId = "form.submit",
    submit,
    bindings,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_FORM_LABEL_LENGTH, "form");
  const submitLabel = boundedText(sourceSubmitLabel, MAX_FORM_LABEL_LENGTH, "submit");
  const semanticError = boundedOptional(error, MAX_FORM_ERROR_LENGTH);
  const effectiveDisabled = disabled || rest.style?.interaction?.disabled === true;
  const isInvalid = invalid || semanticError !== undefined;
  const content: UIChild[] = [
    Text({ text: label, tone: isInvalid ? "danger" : effectiveDisabled ? "muted" : "default" }),
  ];
  const descriptionText = boundedOptional(description, MAX_FORM_DESCRIPTION_LENGTH);
  if (descriptionText !== undefined) content.push(Text({ text: descriptionText, tone: "muted" }));
  if (children !== undefined) content.push(children);
  content.push(
    submit === undefined
      ? Button({
          label: submitLabel,
          commandId: submitCommandId,
          disabled: effectiveDisabled,
          children: Text({ text: submitLabel }),
        })
      : submit,
  );
  if (semanticError !== undefined) content.push(formError(label, semanticError));

  return NativeView(
    cleanProps({
      ...rest,
      children: content,
      label,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "column",
          overflow: rest.style?.layout?.overflow ?? "clip",
        }),
        { disabled: effectiveDisabled, focusable: false },
      ),
      semantics: surfaceSemantics(
        rest.semantics,
        label,
        descriptionText,
        semanticError,
        effectiveDisabled,
        "form",
      ),
      bindings: effectiveDisabled ? disableBindings(bindings) : bindings,
    }),
  );
};

/** Groups a field with its visible label, help text, and caller-owned error. */
export const FormField: CatalogueComponent<FormFieldProps> = (props: FormFieldProps): UIElement => {
  const {
    children,
    label: sourceLabel,
    description,
    error,
    invalid = false,
    disabled = false,
    bindings,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_FORM_LABEL_LENGTH, "field");
  const descriptionText = boundedOptional(description, MAX_FORM_DESCRIPTION_LENGTH);
  const errorText = boundedOptional(error, MAX_FORM_ERROR_LENGTH);
  const effectiveDisabled = disabled || rest.style?.interaction?.disabled === true;
  const isInvalid = invalid || errorText !== undefined;
  const content: UIChild[] = [
    Text({
      text: label,
      tone: isInvalid ? "danger" : effectiveDisabled ? "muted" : "default",
    }),
  ];
  if (descriptionText !== undefined) content.push(Text({ text: descriptionText, tone: "muted" }));
  if (children !== undefined) content.push(children);
  if (errorText !== undefined) content.push(formError(label, errorText));

  return NativeView(
    cleanProps({
      ...rest,
      children: content,
      label,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "column",
          overflow: rest.style?.layout?.overflow ?? "clip",
        }),
        {
          disabled: effectiveDisabled,
          focusable: rest.style?.interaction?.focusable ?? false,
        },
      ),
      semantics: surfaceSemantics(
        rest.semantics,
        label,
        descriptionText,
        errorText,
        effectiveDisabled,
        "region",
      ),
      bindings: effectiveDisabled ? disableBindings(bindings) : bindings,
    }),
  );
};

function formError(label: string, error: string): UIElement {
  return NativeText({
    text: error,
    semantics: {
      role: "status",
      name: `${label} error`.slice(0, MAX_FORM_LABEL_LENGTH),
      value: error,
      live: "assertive",
    },
    style: { paint: { foreground: "danger", emphasis: ["bold"] } },
  });
}

function surfaceSemantics(
  source: UISemantics | undefined,
  label: string,
  description: string | undefined,
  error: string | undefined,
  disabled: boolean,
  role: "form" | "region",
): UISemantics {
  const semanticDescription = joinDescription(source?.description, description, error);
  return {
    ...source,
    role,
    name: source?.name ?? label,
    ...(semanticDescription === undefined ? {} : { description: semanticDescription }),
    state: { ...source?.state, disabled },
  };
}

function joinDescription(
  source: string | undefined,
  description: string | undefined,
  error: string | undefined,
): string | undefined {
  const parts = [source, description, error === undefined ? undefined : `error: ${error}`].filter(
    (value): value is string => value !== undefined && value.length > 0,
  );
  return parts.length === 0 ? undefined : parts.join("; ");
}

function boundedOptional(value: string | undefined, maximumLength: number): string | undefined {
  return value === undefined ? undefined : boundedText(value, maximumLength, "");
}

function boundedText(value: string | undefined, maximumLength: number, fallback: string): string {
  if (value === undefined || value.length === 0) return fallback;
  const bounded = value.slice(0, maximumLength);
  const finalCodeUnit = bounded.charCodeAt(bounded.length - 1);
  return finalCodeUnit >= 0xd800 && finalCodeUnit <= 0xdbff ? bounded.slice(0, -1) : bounded;
}

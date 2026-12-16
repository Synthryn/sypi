import type { ReactElement, ReactNode } from "react";
import {
  Button as SytuiButton,
  Checkbox as SytuiCheckbox,
  ListBox,
  ListBoxItem,
  Popover,
  Radio as SytuiRadio,
  RadioGroup as SytuiRadioGroup,
  Select as SytuiSelect,
  SelectValue,
  Switch as SytuiSwitch,
} from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import { useOnCard } from "./ground.ts";
import { Icon } from "./icon.tsx";
import { gap, gapY, px } from "./space.ts";
import { testIdKey } from "./test-id.ts";

export { SearchField, Segmented, type Segment } from "./list.tsx";
export { FieldFrame, fieldInk, ReadOnlyBox, TextBox } from "./text-box.tsx";

export interface SwitchProps {
  readonly checked?: boolean;
  readonly defaultChecked?: boolean;
  readonly onChange?: (checked: boolean) => void;
  readonly label: string;
  /** Draw the track alone; the label stays as the accessible name. */
  readonly hideLabel?: boolean;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly className?: string;
}

/** Themed wrapper around SyTUI's `Switch` with automatic ASCII/Unicode glyph selection. */
export function Switch({
  checked,
  defaultChecked,
  onChange,
  label,
  hideLabel = false,
  disabled = false,
  testId,
  className = "",
}: SwitchProps): ReactElement {
  const { config, theme } = useEnvironment();
  // An on track's knob is the ink colour: SyTUI's own `primary-foreground` is dark on the accent, and a
  // dark knob melts into the page behind the track, leaving a half-pill.
  return (
    <SytuiSwitch
      {...(checked === undefined ? {} : { isSelected: checked })}
      {...(defaultChecked === undefined ? {} : { defaultSelected: defaultChecked })}
      {...(onChange === undefined ? {} : { onChange })}
      isDisabled={disabled}
      glyphs={config.appearance.ascii ? "ascii" : "unicode"}
      aria-label={label}
      data-testid={testId ?? `switch-${testIdKey(label)}`}
      className={({ defaultClassName }) =>
        `${defaultClassName ?? ""} ${theme.typography.body} text-ink [--color-primary-foreground:var(--color-ink)] ${className}`
      }
    >
      {hideLabel ? null : label}
    </SytuiSwitch>
  );
}

export interface CheckboxProps {
  readonly checked?: boolean;
  readonly defaultChecked?: boolean;
  readonly indeterminate?: boolean;
  readonly onChange?: (checked: boolean) => void;
  readonly label: string;
  readonly hint?: ReactNode;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly className?: string;
}

/** Themed wrapper around SyTUI's `Checkbox` with optional secondary hint line. */
export function Checkbox({
  checked,
  defaultChecked,
  indeterminate = false,
  onChange,
  label,
  hint,
  disabled = false,
  testId,
  className = "",
}: CheckboxProps): ReactElement {
  const { config, theme } = useEnvironment();
  return (
    <div className={`flex flex-col ${className}`}>
      <SytuiCheckbox
        {...(checked === undefined ? {} : { isSelected: checked })}
        {...(defaultChecked === undefined ? {} : { defaultSelected: defaultChecked })}
        isIndeterminate={indeterminate}
        {...(onChange === undefined ? {} : { onChange })}
        isDisabled={disabled}
        glyphs={config.appearance.ascii ? "ascii" : "unicode"}
        aria-label={label}
        data-testid={testId ?? `checkbox-${testIdKey(label)}`}
        className={({ defaultClassName }) =>
          `${defaultClassName ?? ""} ${theme.typography.body} text-ink`
        }
      >
        {label}
      </SytuiCheckbox>
      {hint === undefined ? null : (
        <span className={`pl-col-3 ${theme.typography.footnote}`}>{hint}</span>
      )}
    </div>
  );
}

export interface RadioOption {
  readonly value: string;
  readonly label: string;
  readonly hint?: string;
  readonly disabled?: boolean;
}

export interface RadioProps {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly className?: string;
}

/** One radio option inside a `RadioGroup`. */
export function Radio({
  value,
  label,
  disabled = false,
  testId,
  className = "",
}: RadioProps): ReactElement {
  const { config, theme } = useEnvironment();
  return (
    <SytuiRadio
      value={value}
      isDisabled={disabled}
      glyphs={config.appearance.ascii ? "ascii" : "unicode"}
      aria-label={label}
      data-testid={testId ?? `radio-${testIdKey(value)}`}
      className={({ defaultClassName }) =>
        `${defaultClassName ?? ""} ${theme.typography.body} text-ink ${className}`
      }
    >
      {label}
    </SytuiRadio>
  );
}

export interface RadioGroupProps {
  readonly label: string;
  readonly value?: string | null;
  readonly defaultValue?: string | null;
  readonly onChange?: (value: string) => void;
  readonly options?: readonly RadioOption[];
  readonly orientation?: "horizontal" | "vertical";
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly className?: string;
  readonly children?: ReactNode;
}

/** Themed wrapper around SyTUI's `RadioGroup`, accepting either `options` or `Radio` children. */
export function RadioGroup({
  label,
  value,
  defaultValue,
  onChange,
  options,
  orientation = "vertical",
  disabled = false,
  testId,
  className = "",
  children,
}: RadioGroupProps): ReactElement {
  const { theme } = useEnvironment();
  return (
    <SytuiRadioGroup
      aria-label={label}
      {...(value === undefined ? {} : { value })}
      {...(defaultValue === undefined ? {} : { defaultValue })}
      {...(onChange === undefined ? {} : { onChange })}
      orientation={orientation}
      isDisabled={disabled}
      data-testid={testId ?? `radiogroup-${testIdKey(label)}`}
      className={({ defaultClassName }) =>
        `${defaultClassName ?? ""} flex ${orientation === "horizontal" ? `flex-row flex-wrap ${gap(2)}` : `flex-col ${gapY(0)}`} ${className}`
      }
    >
      {options === undefined
        ? children
        : options.map((opt) => (
            <div key={opt.value} className="flex flex-col">
              <Radio value={opt.value} label={opt.label} disabled={opt.disabled === true} />
              {opt.hint === undefined ? null : (
                <span className={`pl-col-3 ${theme.typography.footnote}`}>{opt.hint}</span>
              )}
            </div>
          ))}
    </SytuiRadioGroup>
  );
}

export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

export interface SelectProps {
  readonly label: string;
  readonly value?: string | null;
  readonly defaultValue?: string | null;
  readonly options: readonly (string | SelectOption)[];
  readonly onChange?: (value: string) => void;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly className?: string;
}

/** Themed wrapper around SyTUI's `Select` that sinks to `bg-canvas` inside a `Card`. */
export function Select({
  label,
  value,
  defaultValue,
  options,
  onChange,
  placeholder,
  disabled = false,
  testId,
  className = "",
}: SelectProps): ReactElement {
  const { theme } = useEnvironment();
  const sunk = useOnCard();
  const items: readonly SelectOption[] = options.map((opt) =>
    typeof opt === "string" ? { value: opt, label: opt } : opt,
  );
  const triggerFill = sunk ? "bg-canvas" : "bg-surface";

  return (
    <SytuiSelect
      aria-label={label}
      {...(value === undefined ? {} : { selectedKey: value })}
      {...(defaultValue === undefined ? {} : { defaultSelectedKey: defaultValue })}
      {...(onChange === undefined
        ? {}
        : {
            onSelectionChange: (key) => {
              if (key !== null) onChange(String(key));
            },
          })}
      {...(placeholder === undefined ? {} : { placeholder })}
      isDisabled={disabled}
      data-testid={testId ?? `select-${testIdKey(label)}`}
      className={({ defaultClassName }) => `${defaultClassName ?? ""} flex flex-col ${className}`}
    >
      <SytuiButton
        className={({ defaultClassName }) =>
          `${defaultClassName ?? ""} flex flex-row items-center justify-between ${gap(1)} ${px(2)} rounded-control border border-border ${triggerFill} text-ink hover:bg-mist focus-visible:border-focus ${theme.typography.chrome}`
        }
      >
        <SelectValue />
        <Icon name="chevronDown" className="text-subtle" />
      </SytuiButton>
      <Popover
        className={({ defaultClassName }) =>
          `${defaultClassName ?? ""} rounded-card border border-border bg-overlay ${px(1)}`
        }
      >
        <ListBox className={({ defaultClassName }) => `${defaultClassName ?? ""} flex flex-col`}>
          {items.map((item) => (
            <ListBoxItem
              key={item.value}
              id={item.value}
              textValue={item.label}
              className={({ defaultClassName }) =>
                `${defaultClassName ?? ""} rounded-control ${px(2)} text-ink data-[selected]:bg-selected data-[hovered]:bg-mist`
              }
            >
              {item.label}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </SytuiSelect>
  );
}

export interface FormFieldProps {
  readonly label: string;
  readonly hint?: ReactNode;
  readonly error?: ReactNode;
  readonly required?: boolean;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

/** Labelled form field: label above, sunk field surface inside `Card`, hint or danger error below. */
export function FormField({
  label,
  hint,
  error,
  required = false,
  className = "",
  testId,
  children,
}: FormFieldProps): ReactElement {
  const { theme } = useEnvironment();
  const sunk = useOnCard();
  return (
    <div
      {...(testId === undefined ? {} : { "data-testid": testId })}
      data-sunk={sunk ? "true" : "false"}
      className={`flex flex-col ${gapY(0)} ${className}`}
    >
      <div className={`flex flex-row items-center ${gap(1)} ${theme.typography.footnote}`}>
        <span className="text-subtle">{label}</span>
        {required ? <span className="text-danger">*</span> : null}
      </div>
      {children}
      {error !== undefined ? (
        <span
          role="alert"
          className={`${theme.typography.caption.replace(/\btext-subtle\b/gu, "").trim()} text-danger`}
        >
          {error}
        </span>
      ) : hint !== undefined ? (
        <span className={theme.typography.footnote}>{hint}</span>
      ) : null}
    </div>
  );
}

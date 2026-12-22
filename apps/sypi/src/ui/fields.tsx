import type { ReactElement } from "react";
import { Switch as SytuiSwitch } from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import { testIdKey } from "./test-id.ts";

export { SearchField, Segmented } from "./list.tsx";

interface SwitchProps {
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

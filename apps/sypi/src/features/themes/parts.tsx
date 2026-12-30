import { useState, type ReactElement, type Ref } from "react";
import { TextArea, type DirectHandle, type KeyboardEvent as KeyEvent } from "@synthryn/sytui";
import { FieldFrame } from "../../ui/text-box.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Segmented } from "../../ui/segmented.tsx";
import { ROW_SURFACE, Toolbar } from "../../ui/surfaces.tsx";
import { gap, gapY } from "../../ui/space.ts";
import { FLAT, GROUPS } from "./model.ts";
import type { Studio } from "./studio.ts";

export function Field({
  label,
  value,
  onChange,
  onKeyDown,
  handle,
  autoFocus,
  fit,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onKeyDown: (event: KeyEvent) => void;
  readonly handle?: Ref<DirectHandle>;
  /** Takes the focus when the sheet opens (the sheet's own `initialFocus` loses to its first control while a focus request is pending). */
  readonly autoFocus?: boolean;
  /** Longest value, in cells, shown whole: a longer one reads with its middle cut until the field takes the focus. */
  readonly fit?: number;
}): ReactElement {
  const { touch, buttonRows } = useMetrics();
  const [editing, setEditing] = useState(false);
  const cut = fit !== undefined && !editing && value.length > fit;
  return (
    <div className={`flex flex-row items-center ${gap(1)}`}>
      <span className="shrink-0 text-subtle" style={{ width: "7ch" }}>
        {label}
      </span>
      <FieldFrame
        className="flex flex-row items-center flex-1 min-w-0"
        style={{ height: `${touch ? buttonRows : 1}rem` }}
      >
        {cut ? (
          // A path with no space to break at would shrink to fit one line; the ends are what tell paths apart.
          <button
            data-testid={"themes-field-collapsed"}
            className={`flex-1 min-w-0 overflow-hidden whitespace-nowrap text-left text-ink rounded-field ${ROW_SURFACE}`}
            onFocus={() => setEditing(true)}
            onClick={() => setEditing(true)}
          >
            {`${value.slice(0, Math.ceil((fit - 1) / 2))}…${value.slice(-Math.floor((fit - 1) / 2))}`}
          </button>
        ) : (
          <TextArea
            data-testid={"themes-field"}
            {...(handle === undefined ? {} : { ref: handle })}
            {...(fit === undefined
              ? autoFocus === true
                ? { autoFocus }
                : {}
              : { autoFocus: editing, onBlur: () => setEditing(false) })}
            className={() => "h-[1rem] w-full text-ink"}
            value={value}
            onChange={onChange}
            onKeyDown={onKeyDown}
          />
        )}
      </FieldFrame>
    </div>
  );
}

/** Buttons in one toolbar, or on a narrow window in balanced rows: a wrap must never leave one button alone. */
export function Actions({
  label,
  rows,
  split,
}: {
  readonly label: string;
  readonly rows: readonly (readonly ReactElement[])[];
  readonly split: boolean;
}): ReactElement {
  const lines = split ? rows : [rows.flat()];
  return (
    <div className={`flex flex-col ${gapY(1)}`}>
      {lines.map((line, at) => (
        <Toolbar key={at} label={label} className="flex-wrap">
          {line}
        </Toolbar>
      ))}
    </div>
  );
}

/** The token groups: segments on a wide window, one row that steps through them on a phone (six segments would wrap and strand two). */
export function GroupTabs({
  studio,
  current,
  split,
  width,
}: {
  readonly studio: Studio;
  readonly current: string;
  readonly split: boolean;
  /** Cells of the editor column: the groups that do not fit it go on a further line. */
  readonly width: number;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.studio.text;
  const at = GROUPS.findIndex((g) => g.id === current);
  const go = (id: string): void => studio.select(FLAT.findIndex((e) => e.group === id));
  if (!split) {
    return (
      <div className="flex flex-row">
        <Segmented
          width={width}
          label={text.title}
          value={current}
          onChange={go}
          segments={GROUPS.map((g) => ({ id: g.id, label: text[g.title] }))}
        />
      </div>
    );
  }
  const step = (by: number): void =>
    go(GROUPS[(at + by + GROUPS.length) % GROUPS.length]?.id ?? current);
  const title = GROUPS[at]?.title;
  return (
    <div className={`flex flex-row items-center ${gap(1)}`}>
      <Button
        testId="themes-prev"
        variant="quiet"
        tabStop={false}
        label={"\u2039"}
        onPress={() => step(-1)}
      />
      <span className={`flex-1 text-center ${theme.typography.headline} text-ink`}>
        {`${title === undefined ? "" : text[title]}  ${at + 1}/${GROUPS.length}`}
      </span>
      <Button
        testId="themes-next"
        variant="quiet"
        tabStop={false}
        label={"\u203a"}
        onPress={() => step(1)}
      />
    </div>
  );
}

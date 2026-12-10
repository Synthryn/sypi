import { testIdKey } from "../../ui/test-id.ts";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { useContext, useRef, useState, type ReactElement, type RefCallback } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "sytui";
import { ICON_IDS, type IconId } from "../../theme/tokens.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Icon } from "../../ui/icon.tsx";
import { ListRow, Segmented } from "../../ui/list.tsx";
import { Chip, type Tone } from "../../ui/surfaces.tsx";
import { Reveal } from "../../ui/page-focus.ts";
import { Rounded, useCellCorners } from "../../ui/rounded.tsx";
import { FillButtons } from "./button-run.tsx";
import { moveCursor, nextCursor } from "./tree-keys.ts";

export type ButtonTone = "primary" | "secondary" | "danger";

const VARIANT = {
  primary: "primary",
  secondary: "secondary",
  danger: "destructive",
} as const;

/** The pack icon a package named, when this client has one; an unknown id draws the words alone. */
export function iconOf(id: string | undefined): IconId | undefined {
  return ICON_IDS.find((known) => known === id);
}

/** A control with no live handle: its label, a button as a chip. */
export function Inert({ node }: { readonly node: PublicClientNode }): ReactElement {
  const label =
    node.kind === "button" || node.kind === "input" || node.kind === "choice" ? node.label : "";
  const glyph = node.kind === "button" ? iconOf(node.icon) : undefined;
  return node.kind === "button" ? (
    <Chip text={label} {...(glyph === undefined ? {} : { icon: glyph })} />
  ) : (
    <span className="text-subtle">{label}</span>
  );
}

/**
 * A package's button as the kit's: its icon before the words, a spent one disabled. A danger
 * button asks for a second tap (it says so, and leaving it disarms it) when the setting is on.
 */
export function ViewButton({
  label,
  tone,
  disabled,
  icon,
  named = false,
  handle,
  onClick,
}: {
  readonly label: string;
  readonly tone: ButtonTone;
  readonly disabled: boolean;
  readonly icon?: string | undefined;
  /** Say the words even on a phone: the arrow of a text field would otherwise be a bare icon. */
  readonly named?: boolean;
  readonly handle?: RefCallback<DirectHandle>;
  readonly onClick: () => void;
}): ReactElement {
  const reveal = useContext(Reveal);
  const cells = useContext(FillButtons);
  const fills = cells > 0;
  const { config } = useEnvironment();
  const [armed, setArmed] = useState(false);
  const glyph = iconOf(icon);
  const asks = tone === "danger" && config.pluginViews.confirmDestructive;
  // A secondary or danger button with an icon names itself where there is room (Discard, Remove);
  // on a phone the icon stands for it, with the label as its accessible name and tooltip, unless it
  // shares its row with one other button at most (Post and Discard of an approval keep their words).
  const narrow = useRenderContext().viewport.columns < config.responsive.narrowColumns;
  const words =
    glyph !== undefined && tone !== "primary" && config.ui.labels !== "none"
      ? named || !narrow || (fills && cells <= 2)
      : undefined;
  return (
    <Button
      label={armed ? config.pluginViews.confirmText || label : label}
      // An icon-only button shows the question in words, or nothing would say it is waiting.
      {...(armed ? { iconOnly: false } : words === undefined ? {} : { iconOnly: !words })}
      variant={VARIANT[tone]}
      disabled={disabled}
      {...(glyph === undefined ? {} : { icon: glyph })}
      {...(handle === undefined ? {} : { handle })}
      className={fills ? "w-full" : "max-w-full"}
      onFocus={(event) => reveal(event.target)}
      onBlur={() => setArmed(false)}
      onPress={() => {
        if (asks && !armed) return setArmed(true);
        setArmed(false);
        onClick();
      }}
    />
  );
}

/** Up to this many options sit in one row beside the label; more are listed one per row. */
const INLINE_OPTIONS = 3;

interface Option {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
}

/** Columns a segment takes: its words, its icon and the padding either side. */
const segmentWidth = (option: Option): number =>
  option.label.length + (iconOf(option.icon) === undefined ? 0 : 2) + 5;

/**
 * A choice: a few options as one segmented control beside its label (chips once spent), or many as
 * rows steered by the arrow keys. A short list that would not fit the window is a list too.
 */
export function ChoiceControl({
  label,
  options,
  selectedId,
  mark,
  disabled,
  onPick,
  onLeave,
}: {
  readonly label: string;
  readonly options: readonly Option[];
  readonly selectedId: string | null;
  /** Put before the label of the selected option. */
  readonly mark: string;
  readonly disabled: boolean;
  readonly onPick: (optionId: string) => void;
  /** Escape in a long list: hands the keyboard back to where the person was typing. */
  readonly onLeave?: () => void;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const [cursor, setCursor] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const cells = useCellCorners();
  const reveal = useContext(Reveal);
  const at = moveCursor(options, cursor ?? selectedId, 0);
  const { gap } = theme.spacing[config.density];
  const room = options.reduce((sum, option) => sum + segmentWidth(option), label.length + 2);
  const inline = options.length <= INLINE_OPTIONS && room <= columns - 4;
  if (inline) {
    return (
      <div className={`flex flex-row flex-wrap items-center ${gap}`}>
        <span className="text-ink flex-1 min-w-0 break-words">{label}</span>
        {disabled ? (
          options.map((option) => {
            const glyph = iconOf(option.icon);
            const tone: Tone = option.id === selectedId ? "accent" : "neutral";
            return (
              <Chip
                key={option.id}
                text={option.label}
                tone={tone}
                {...(glyph === undefined ? {} : { icon: glyph })}
              />
            );
          })
        ) : (
          <div onFocus={(event) => reveal(event.target)}>
            <Segmented
              label={label}
              value={selectedId ?? ""}
              segments={options.map((option) => {
                const glyph = iconOf(option.icon);
                return {
                  id: option.id,
                  label: option.label,
                  ...(glyph === undefined ? {} : { icon: glyph }),
                };
              })}
              onChange={(id) => {
                setCursor(id);
                onPick(id);
              }}
            />
          </div>
        )}
      </div>
    );
  }
  return (
    <div
      className="flex flex-col"
      tabIndex={0}
      onFocus={(event) => {
        setFocused(true);
        reveal(event.target);
      }}
      onBlur={() => setFocused(false)}
      onKeyDown={(event) => {
        if (disabled || event.modifiers.length > 0) return;
        if (event.key === "Escape" && onLeave !== undefined) {
          event.preventDefault();
          event.stopPropagation();
          onLeave();
          return;
        }
        const step = nextCursor(options, options[at]?.id, event.key);
        if (step === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        if (step.pick !== undefined) onPick(step.pick);
        else if (step.move !== undefined) setCursor(step.move);
      }}
    >
      {label !== "" && <span className={`${theme.typography.headline} text-ink`}>{label}</span>}
      <Rounded
        fill="bg-raised"
        radius="rounded-card"
        // The border is always there so focusing never moves the list; on cells the focus ring colours the edges.
        {...(focused && !disabled
          ? { outline: "border-ring" }
          : cells
            ? {}
            : { outline: "border-transparent" })}
        pad=""
        cellPad=""
        className="flex flex-col"
      >
        {options.map((option) => {
          const chosen = option.id === selectedId;
          const here = focused && !disabled && options[at]?.id === option.id;
          const glyph = iconOf(option.icon);
          return (
            <ListRow
              key={option.id}
              title={option.label}
              dense
              tabStop={false}
              disabled={disabled}
              selected={focused && !disabled ? here : chosen}
              {...(glyph === undefined
                ? {
                    leading: (
                      <span className={chosen ? "text-accent" : "text-subtle"}>
                        {chosen ? "●" : "○"}
                      </span>
                    ),
                  }
                : { icon: glyph })}
              {...(chosen
                ? {
                    accessory:
                      mark.trim() === "" ? (
                        <Icon name="success" className="text-accent" />
                      ) : (
                        <span className="text-accent">{mark.trim()}</span>
                      ),
                  }
                : {})}
              onPress={() => {
                setCursor(option.id);
                onPick(option.id);
              }}
            />
          );
        })}
      </Rounded>
    </div>
  );
}

/** A labelled text field on the canvas colour, with the button that sends it level with it. */
export function InputControl({
  label,
  value,
  apply,
  disabled,
  onChange,
  onApply,
  handle,
}: {
  readonly label: string;
  readonly value: string;
  readonly apply: string;
  readonly disabled: boolean;
  readonly onChange: (next: string) => void;
  readonly onApply: () => void;
  readonly handle?: RefCallback<DirectHandle>;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  const reveal = useContext(Reveal);
  // The whole box is brought into view, not the one text row inside it.
  const box = useRef<DirectHandle>(null);
  return (
    <div className="flex flex-col">
      <span className={theme.typography.footnote}>{label}</span>
      <div className={`flex flex-row items-center ${gap}`}>
        <Rounded
          ref={box}
          fill="bg-canvas"
          radius="rounded-field"
          pad="px-2"
          cellPad="px-0"
          frame="flex-1 min-w-0 focus-within:ring-2 focus-within:ring-ring"
          className="flex flex-col justify-center"
          style={{ height: "3rem" }}
        >
          <TextArea
            data-testid={`plugin-input-${testIdKey(label)}`}
            {...(handle === undefined ? {} : { ref: handle })}
            className="h-[1rem] w-full text-ink"
            onFocus={(event) => reveal(box.current ?? event.target)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              if (!disabled) onApply();
            }}
            value={value}
            onChange={(next) => onChange(next.replaceAll("\n", ""))}
          />
        </Rounded>
        <ViewButton
          label={apply}
          icon="send"
          named
          tone="secondary"
          disabled={disabled}
          onClick={onApply}
        />
      </div>
    </div>
  );
}

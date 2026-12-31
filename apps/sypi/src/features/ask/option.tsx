import type { ReactElement, Ref } from "react";
import type { DirectHandle } from "@synthryn/sytui";
import type { AskEntity } from "../../state/entities.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Chip } from "../../ui/surfaces.tsx";
import { testIdKey } from "../../ui/test-id.ts";
import { askOptionId, describes, optionName } from "./model.ts";

/** One choice of the question card: a radio or checkbox card with its number. */
export function AskOption({
  ask,
  index,
  chosen,
  highlighted,
  tall,
  handle,
  onPress,
}: {
  readonly ask: AskEntity;
  readonly index: number;
  readonly chosen: boolean;
  /** The row under the arrows. */
  readonly highlighted: boolean;
  /** As tall as an option with a description. */
  readonly tall: boolean;
  readonly handle: Ref<DirectHandle>;
  readonly onPress: () => void;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const settings = config.ask;
  const metrics = useMetrics();
  const { gap } = theme.spacing[config.density];
  const option = ask.options[index];
  if (option === undefined) return null;
  const described = describes(ask, settings) && option.description !== null;
  const recommended = ask.recommended.includes(option.label);
  const marker =
    ask.mode === "multiple"
      ? chosen
        ? settings.checkOn
        : settings.checkOff
      : chosen
        ? settings.radioOn
        : settings.radioOff;
  return (
    <button
      id={askOptionId(ask.id, index)}
      role="option"
      aria-label={optionName(
        option,
        recommended ? settings.recommended : "",
        describes(ask, settings),
      )}
      aria-posinset={index + 1}
      aria-setsize={ask.options.length}
      aria-selected={chosen}
      data-testid={`ask-option-${testIdKey(option.label)}`}
      ref={handle}
      // The arrows and digits drive the list from the card's key field, so Tab passes it by.
      tabIndex={-1}
      // Text sits on whole rows: a gap of a row would hide the last option, and one line centred in two rows would move its box over the one above. So the gap is a line in the card's colour.
      className={`flex flex-row ${described || tall ? "items-start" : "items-center"} text-left shrink-0 pixel:ring-2 pixel:ring-inset pixel:ring-canvas ${gap} px-2 ${
        highlighted ? "bg-selected" : "bg-surface"
      } rounded-control ${metrics.touch ? "py-row-1" : ""} ${tall ? "min-h-[2rem]" : ""}`}
      onClick={onPress}
    >
      <span className={chosen ? "text-primary" : "text-subtle"}>{marker}</span>
      <div className="flex flex-col flex-1 min-w-0">
        <div className={`flex flex-row items-center ${gap}`}>
          <span
            className={`min-w-0 break-words ${theme.typography.strong} ${chosen ? "text-primary" : "text-ink"}`}
          >
            {option.label}
          </span>
          {recommended && <Chip tone="success" text={settings.recommended} />}
        </div>
        {described && <span className="text-subtle break-words">{option.description}</span>}
      </div>
      {index < 9 && <span className="text-subtle">{String(index + 1)}</span>}
    </button>
  );
}

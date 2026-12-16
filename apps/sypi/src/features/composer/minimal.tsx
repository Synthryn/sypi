import type { ReactElement } from "react";
import { Slot } from "../../slots/slot.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import type { FrameProps } from "./frame.tsx";
import { useHintText } from "./hint.ts";

/**
 * The Minimal composer: no buttons, a filled prompt that starts with a `›` glyph and grows with
 * the text, and the key hint on a quiet line under it.
 */
export function MinimalFrame(props: FrameProps): ReactElement {
  const { theme, config } = useEnvironment();
  const hint = useHintText(true);
  return (
    <div className={`flex flex-col ${theme.typography.body}`}>
      {props.list}
      <Slot id="composer.banner" />
      {props.pastes.length > 0 && (
        <div className="flex flex-row flex-wrap gap-1 text-accent">
          {props.pastes.map((paste) => (
            <button
              key={paste.token}
              data-testid={`composer-paste-${paste.token}`}
              onClick={paste.expand}
            >
              {paste.label}
            </button>
          ))}
        </div>
      )}
      <Slot id="composer.attachments" />
      <Slot id="composer.attachments.har" />
      <Slot id="composer.attachments.annotate" />
      <div className="flex flex-row items-start gap-1 px-col-1 bg-surface">
        <span className="shrink-0 text-accent">{"\u203a"}</span>
        <div className="flex flex-col flex-1 min-w-0">{props.field}</div>
      </div>
      {config.ui.hints && hint !== "" && (
        <span className={`truncate text-subtle ${theme.typography.chrome}`}>{hint}</span>
      )}
      {props.notice !== undefined && <span className="text-danger text-sm">{props.notice}</span>}
    </div>
  );
}

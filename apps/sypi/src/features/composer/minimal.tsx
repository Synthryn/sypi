import type { ReactElement } from "react";
import { Slot } from "../../slots/slot.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import type { FrameProps } from "./frame.tsx";

/** A full-width line in the border colour. */
const Rule = (): ReactElement => <div className="border-t border-border" />;

/**
 * The Minimal composer: no buttons, a rule above and below one prompt row that starts with a `›`
 * glyph and grows with the text. The key hint lives in the field's placeholder.
 */
export function MinimalFrame(props: FrameProps): ReactElement {
  const { theme } = useEnvironment();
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
      <Rule />
      <div className="flex flex-row items-start gap-1">
        <span className="shrink-0 text-accent">{"\u203a"}</span>
        <div className="flex flex-col flex-1 min-w-0">{props.field}</div>
      </div>
      <Rule />
      {props.notice !== undefined && <span className="text-danger text-sm">{props.notice}</span>}
    </div>
  );
}

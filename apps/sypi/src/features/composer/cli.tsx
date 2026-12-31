import type { ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { Slot } from "../../slots/slot.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import type { FrameProps } from "./frame.tsx";
import { useCliHint } from "./hint.ts";
import { promptMarker } from "./marker.ts";

/**
 * The minimal composer, as a CLI prompt: a `❯` and the field on one row (growing with the text),
 * the key hint at its right edge, and the completion list under it. No buttons or band.
 */
export function CliFrame(props: FrameProps): ReactElement {
  const { theme, config } = useEnvironment();
  const hint = useCliHint(props.running);
  const { columns } = useRenderContext().viewport;
  const marker = promptMarker(config.composer.marker, config.appearance.ascii);
  return (
    <div {...props.boxProps} className={`flex flex-col ${theme.typography.body}`}>
      <Slot id="composer.banner" />
      {props.pastes.length > 0 && (
        <div className="flex flex-row flex-wrap gap-1 text-primary">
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
      <div className="flex flex-row items-start gap-1">
        {marker !== "" && <span className="shrink-0 font-bold text-primary">{marker}</span>}
        <div className="flex-1 min-w-0" style={{ height: `${props.rowsAt()}rem` }}>
          {props.field}
        </div>
        {config.ui.hints && hint !== "" && props.ready !== true && columns >= 60 && (
          <span className={`shrink truncate whitespace-pre text-subtle ${theme.typography.chrome}`}>
            {`${hint} `}
          </span>
        )}
      </div>
      {props.list}
      {props.vimPending !== undefined && props.vimPending !== "" && (
        <span className="text-warning text-sm" data-testid="composer-vim-pending">
          {props.vimPending}
        </span>
      )}
      {props.notice !== undefined && <span className="text-danger text-sm">{props.notice}</span>}
    </div>
  );
}

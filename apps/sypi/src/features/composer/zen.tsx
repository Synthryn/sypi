import { useState, type ReactElement } from "react";
import { useRenderContext } from "sytui";
import { Slot } from "../../slots/slot.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import type { FrameProps } from "./frame.tsx";
import { useHintText } from "./hint.ts";
import { promptMarker } from "./marker.ts";
import { asciiSafe } from "../tool-cards/card.tsx";

/**
 * The hint's items kept while the line fits `room` cells: the newline key goes first, then the files
 * route and the later key routes, down to the send and commands routes alone, like the mockup.
 */
function fitHint(hint: string, room: number, SEP: string): string {
  const items = hint.split(SEP);
  const [send = "", , commands = "", files = "", ...routes] = items;
  const tiers =
    items.length < 5
      ? items.map((_, at) => items.slice(0, items.length - at))
      : [
          items,
          [send, commands, files, ...routes],
          [send, commands, ...routes.slice(0, 2)],
          [send, commands, ...routes.slice(0, 1).map((route) => route.split(" ")[0] ?? route)],
          [send, commands],
        ];
  const fits = tiers.map((tier) => tier.join(SEP)).find((line) => line.length <= room);
  return (fits ?? (tiers.at(-1) ?? []).join(SEP)).slice(0, Math.max(0, room));
}

/**
 * The Zen composer: no buttons, a filled prompt that starts with a `❯` glyph (`composer.marker`) and grows with
 * the text, and the key hint on a quiet line under it.
 */
/** A row of half blocks in the raised fill's colour, clipped to the width: half a row of the band. */
export function HalfRow({
  glyph,
  tone = "text-raised",
}: {
  readonly glyph: string;
  readonly tone?: string;
}): ReactElement {
  return (
    <div className={`relative h-1 shrink-0 overflow-hidden ${tone}`}>
      <div className="absolute inset-0 whitespace-pre">{glyph.repeat(400)}</div>
    </div>
  );
}

const label = (text: string): string => ` ${text} `;

export function ZenFrame(props: FrameProps): ReactElement {
  const { theme, config } = useEnvironment();
  const hint = useHintText(true);
  // A running turn queues what you type: the prompt shows an ellipsis, like the mockup.
  const marker = props.running
    ? asciiSafe(config.appearance.ascii, theme.icons.more, "...")
    : promptMarker(config.composer.marker, config.appearance.ascii, true);
  // The room it is given plus the shell's two padding cells: the landing narrows it below the window.
  const [width, setWidth] = useState<number | undefined>(undefined);
  const columns = Math.min(useRenderContext().viewport.columns, (width ?? Infinity) + 2);
  const attach = props.onAttach !== undefined && columns >= 60;
  const send = columns >= 40;
  const stop = props.running && send;
  const caps =
    (attach ? label(config.ui.attachLabel).length : 0) +
    (stop ? label(config.composer.stopLabel).length + 1 : 0) +
    (send ? label(props.running ? "Queue" : config.composer.sendLabel).length + 3 : 0);
  // The mockup's composer is four cells inside the window; its hint keeps two cells of that for its edges.
  const ascii = config.appearance.ascii;
  const room = Math.max(0, columns - 6 - caps - (ascii && send ? 2 : 0));
  return (
    <div
      className={`flex flex-col ${theme.typography.body}`}
      onLayoutChange={(event) => setWidth(event.contentRect.width)}
    >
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
      {/* The mockup's band: half a row of fill above and below the prompt. The grid has no half rows, so
          half blocks in the fill's colour draw them: a row of lower halves, the prompt row, a row of
          upper halves. ASCII has no half blocks: the prompt row alone. */}
      <div className="flex flex-col">
        {!ascii && <HalfRow glyph="▄" />}
        <div className="flex flex-row items-start gap-1 bg-raised px-col-2">
          {marker !== "" && <span className="shrink-0 text-accent">{marker}</span>}
          <div className="flex flex-col flex-1 min-w-0">{props.field}</div>
        </div>
        {!ascii && <HalfRow glyph="▀" />}
      </div>
      <div className={`flex flex-row items-center pl-col-1 ${theme.typography.chrome}`}>
        <span className="flex-1 min-w-0 truncate whitespace-pre text-subtle">
          {config.ui.hints && hint !== ""
            ? fitHint(hint, room, asciiSafe(config.appearance.ascii, " \u00b7 ", " | "))
            : ""}
        </span>
        {attach && (
          <button className="shrink-0 whitespace-pre text-subtle" onClick={props.onAttach}>
            {label(config.ui.attachLabel)}
          </button>
        )}
        {stop && (
          <button
            className="shrink-0 whitespace-pre bg-danger/20 text-danger"
            onClick={props.onStop}
          >
            {label(config.composer.stopLabel)}
          </button>
        )}
        {stop && " "}
        {send && (
          <button
            className={`shrink-0 whitespace-pre bg-raised ${props.ready === false ? "text-subtle-dim" : "text-subtle"}`}
            onClick={props.onSend}
          >
            {ascii
              ? `[${label(props.running ? "Queue" : config.composer.sendLabel)}]`
              : label(props.running ? "Queue" : config.composer.sendLabel)}
          </button>
        )}
      </div>
      {props.notice !== undefined && <span className="text-danger text-sm">{props.notice}</span>}
    </div>
  );
}

import { useState, type ReactElement } from "react";
import { useRenderContext } from "sytui";
import { Slot } from "../../slots/slot.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import type { FrameProps } from "./frame.tsx";
import { useHintText } from "./hint.ts";
import { promptMarker } from "./marker.ts";
import { ZenBox } from "../../ui/zen-box.tsx";
import { ZenCap } from "../../ui/zen-cap.tsx";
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
  const ascii = config.appearance.ascii;
  const stop = props.running && send;
  const caps =
    (attach ? label(config.ui.attachLabel).length : 0) +
    (stop ? label(config.composer.stopLabel).length + 2 : 0) +
    (send ? label(props.running ? "Queue" : config.composer.sendLabel).length + 3 : 0);
  // The mockup's composer is four cells inside the window; its hint keeps two cells of that for its edges.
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
      {/* The mockup's band: a row clear above, then half a row of fill above and below the prompt. Two
          rows centring one line put it on a half row: pixels lift the fill around the line, cells keep the
          line on the upper row. Longer text grows the band from its top. */}
      <ZenBox className="mt-1 flex flex-row items-center min-h-[2rem]">
        <div className="flex flex-row flex-1 min-w-0 items-start gap-1">
          {marker !== "" && <span className="shrink-0 text-accent">{marker}</span>}
          <div className="flex flex-col flex-1 min-w-0">{props.field}</div>
        </div>
      </ZenBox>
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
          <ZenCap
            fill="bg-danger-soft"
            ink="text-danger"
            edge="text-danger-soft"
            ascii={ascii}
            label={config.composer.stopLabel}
            onPress={props.onStop}
          />
        )}
        {send && (
          <button
            className={`shrink-0 flex flex-row whitespace-pre ${props.ready === false ? "text-subtle-dim" : "text-subtle"}`}
            onClick={props.onSend}
          >
            {/* The mockup's cap: half a cell of fill each side of the label. */}
            {!ascii && <span className="text-raised">{"\u2590"}</span>}
            <span className="bg-raised">
              {ascii
                ? `[${label(props.running ? "Queue" : config.composer.sendLabel)}]`
                : label(props.running ? "Queue" : config.composer.sendLabel)}
            </span>
            {!ascii && <span className="text-raised">{"\u258c"}</span>}
          </button>
        )}
      </div>
      {props.notice !== undefined && <span className="text-danger text-sm">{props.notice}</span>}
    </div>
  );
}

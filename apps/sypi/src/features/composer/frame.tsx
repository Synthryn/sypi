import { useState, type ReactElement, type ReactNode } from "react";
import { useRenderContext, type DirectLayoutEvent } from "@synthryn/sytui";
import { Slot } from "../../slots/slot.tsx";
import type { ContextTargetProps } from "../context-menu/target.ts";
import { stopHintsDrawn, useStopHint } from "../run-control/stop-hint.tsx";
import type { AppStore } from "../../state/app-state.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useProportionalText } from "../../shell/pixel-text.ts";
import { Badge } from "../../ui/badge.tsx";
import { Button, ICON_INSET, IconButton } from "../../ui/button.tsx";
import { Column } from "../../ui/column.tsx";
import { ControlHeight } from "../../ui/control-size.ts";
import { useBoxHeight, useMetrics } from "../../ui/metrics.ts";
import { gap, px, py } from "../../ui/space.ts";
import { useStacked } from "./box-form.ts";
import { useHintText } from "./hint.ts";
import { MainButton } from "./main-button.tsx";
import { visualRows } from "./model.ts";

export interface FrameProps {
  /** The box's own handlers: its menu target, and focus on a press anywhere in it. */
  readonly boxProps: ContextTargetProps;
  /** The completion popover, floating over what is above the card. */
  readonly list: ReactNode;
  /** The app state: the model button, mode badges, and context gauge read from it. */
  readonly app: AppStore;
  /** The text field; it fills the rows the frame gives it. */
  readonly field: ReactNode;
  readonly draft: string;
  /** Rows the draft gets in a field this wide; by default as wide as it was last drawn. */
  readonly rowsAt: (columns?: number) => number;
  /** Collapsed pastes still in the draft, each expandable. */
  readonly pastes: readonly {
    readonly token: string;
    readonly label: string;
    readonly expand: () => void;
  }[];
  readonly notice: string | undefined;
  /** What resolves the notice, offered beside it. */
  readonly noticeFix?: { readonly label: string; readonly run: () => void } | undefined;
  /** The keys of an unfinished vim normal-mode command (`d`, `2d`); empty when none waits. */
  readonly vimPending?: string | undefined;
  /** The word the last typed word completes to (Tab accepts); drawn as the quiet hint line. */
  readonly completion?: string | undefined;
  readonly running: boolean;
  /** Whether there is something to send: without it the button is a disabled Send, or Stop while a reply runs. */
  readonly ready?: boolean;
  /** Whether the draft is a shell line (`share` adds output to context, `local` keeps it local). */
  readonly shell?: "share" | "local" | undefined;
  /** The + button; without it the button is not drawn. */
  readonly onAttach?: (() => void) | undefined;
  readonly onSend: () => void;
  readonly onStop: () => void;
}

const OUTLINE = {
  none: undefined,
  line: "border-hair",
  accent: "border-primary",
} as const;

const rem = (rows: number): string => `${rows}rem`;
const ch = (columns: number): string => `${columns}ch`;
/** Columns the box keeps free at each side. */
const SIDE = 2;
/** The buttons' columns until they are measured: nearly always right, so the first frame fits too. */
const FIRST_WIDTHS = { attach: 4, main: 14 };

/**
 * The message box. Text, attachment icon and button share a row, which grows upwards with the text;
 * where that leaves the text too little (`useStacked`), it takes the whole width and the two get a
 * row below. They hold the lower corners either way and only the text's padding changes, so the
 * field stays mounted, with its cursor.
 */

export function ComposerFrame(props: FrameProps): ReactElement {
  const { config, actions, graphics } = useEnvironment();
  const metrics = useMetrics();
  const height = useBoxHeight();
  const { columns } = useRenderContext().viewport;
  const [boxWidth, setBoxWidth] = useState(columns);
  const { ui, composer, responsive } = config;
  const ascii = config.appearance.ascii;
  const narrow = columns < responsive.narrowColumns;
  const effectiveWidth = Math.min(columns, boxWidth > 0 ? boxWidth : columns);
  const keys = useHintText();
  const hint = props.pastes.length === 0 ? keys : "chips are sent in full";
  const showInlineHint =
    !narrow && effectiveWidth >= responsive.composerHintColumns && ui.hints && hint !== "";
  const showKeyCap = !narrow && effectiveWidth >= responsive.composerKeyColumns;
  const note = props.notice;
  const completion = note === undefined ? props.completion : undefined;
  const attach = props.onAttach;
  const planMode = useStore(props.app, (s) => s.planMode);
  const proportional = useProportionalText();
  const focused = useStore(props.app, (s) => s.focus === true);
  const vimNormal = useStore(props.app, (s) => s.vimNormal);
  const vimActive = vimNormal !== undefined || config.keyPresets.preset === "vim";
  const outline = props.shell !== undefined ? "border-warning" : OUTLINE[composer.border];
  // Drawn as pixels, the return sign is a smear and makes the engine load installed fonts.
  const enterGlyph = ascii || proportional ? "Enter" : "\u23ce";

  // Rows of the buttons, and of the air above and below the text that centres one line on them.
  const tall = metrics.touch || (attach !== undefined && ui.iconSize === "large");
  const buttonRows = tall ? 3 : height === "double" ? 2 : 1;
  const beside = Math.floor(buttonRows / 2);
  // With a draft the button is Send, so where no other line says how to stop the reply, the box does.
  const stopHint = useStopHint();
  const unsaid = useStore(stopHintsDrawn, (count) => count === 0);
  const showStopHint = props.running && props.ready === true && unsaid && stopHint !== "";
  const [widths, setWidths] = useState(FIRST_WIDTHS);
  const measured = (part: Partial<typeof FIRST_WIDTHS>): void =>
    setWidths((now) => ({ ...now, ...part }));
  const left = attach === undefined ? 0 : widths.attach + 1;
  const right = widths.main + 1;
  const inside = effectiveWidth - 2 * SIDE;
  const stacked = useStacked(inside - left - right, (room) => visualRows(props.draft, room) === 1);
  const textRows = props.rowsAt(Math.max(1, stacked ? inside : inside - left - right));
  // A three-row button brings its own air; a two-row one gets a row between it and the text.
  const under = stacked ? (buttonRows === 2 ? 3 : buttonRows) : beside;
  // SyTUI draws a box half a row in where its content is centred and one row shorter than it: the
  // least air a three-row button can have.
  const airy = graphics && !metrics.tight;
  const lifted = airy && buttonRows === 3;
  const [extraRows, setExtraRows] = useState(0);
  const badges =
    vimActive ||
    (props.vimPending ?? "") !== "" ||
    planMode !== undefined ||
    props.shell !== undefined;
  const above = props.pastes.length > 0 || badges || focused || showInlineHint;

  return (
    <ControlHeight value={height}>
      <Column className="">
        <div
          className="flex flex-col w-full"
          onLayoutChange={(event: DirectLayoutEvent) => {
            const w = event.contentRect.width;
            if (w > 0 && w !== boxWidth) setBoxWidth(w);
          }}
        >
          {/* The popover floats: opening it neither moves nor redraws what is above the composer. */}
          <div className="relative h-0 z-20">
            {props.list === null ? null : (
              <div className="absolute bottom-0 left-0 right-0 flex flex-col">{props.list}</div>
            )}
          </div>
          <div
            {...props.boxProps}
            className={`flex flex-row items-center bg-surface rounded-card ${outline === undefined ? "" : `border ${outline}`} ${px(SIDE)} ${lifted ? "mt-row-1" : `${py(metrics.tight || buttonRows === 2 ? 0 : 1)} ${airy ? "mb-row-1" : ""}`}`}
            {...(lifted
              ? { style: { height: rem(extraRows + beside + textRows + under + 1) } }
              : {})}
          >
            <div className="flex flex-col flex-1 min-w-0">
              <div
                className="flex flex-col shrink-0"
                onLayoutChange={({ rect }: DirectLayoutEvent) => setExtraRows(rect.height)}
              >
                <Slot id="composer.banner" />
                {above && (
                  <div
                    className={`flex flex-row flex-wrap items-center ${gap(1)} ${buttonRows === 2 ? "pt-row-1" : ""}`}
                  >
                    {props.pastes.map((paste) => (
                      <Button
                        key={paste.token}
                        testId={`composer-paste-${paste.token}`}
                        icon="box"
                        iconOnly={false}
                        variant="primary"
                        label={paste.label}
                        onPress={paste.expand}
                      />
                    ))}
                    {showInlineHint && (
                      <span className="min-w-0 truncate text-subtle text-sm">{hint}</span>
                    )}
                    {vimActive && (
                      <Badge
                        tone={vimNormal === true ? "info" : "success"}
                        testId="composer-badge-vim"
                      >
                        {vimNormal === true ? "vim: normal" : "vim: insert"}
                      </Badge>
                    )}
                    {props.vimPending !== undefined && props.vimPending !== "" && (
                      <Badge tone="warning" testId="composer-vim-pending">
                        {props.vimPending}
                      </Badge>
                    )}
                    {planMode !== undefined && (
                      <Badge tone="accent" testId="composer-badge-plan">
                        {`plan: ${planMode}`}
                      </Badge>
                    )}
                    {props.shell !== undefined && (
                      <Badge tone="warning" icon="terminal" testId="composer-badge-shell">
                        {`Shell ${ascii ? "-" : "\u00b7"} ${props.shell === "share" ? "shared" : "local"}`}
                      </Badge>
                    )}
                    {focused && (
                      <Button
                        icon="close"
                        variant="quiet"
                        iconOnly={false}
                        label={config.focus.leaveLabel}
                        testId="composer-leave-focus"
                        onPress={() => void actions.run("focus.toggle")}
                      />
                    )}
                  </div>
                )}
                <Slot id="composer.attachments" />
                <Slot id="composer.attachments.har" />
                <Slot id="composer.attachments.annotate" />
              </div>
              <div className="relative flex flex-col min-w-0">
                <div
                  className="flex flex-col min-w-0"
                  style={{
                    paddingTop: rem(beside),
                    paddingBottom: rem(under),
                    paddingLeft: ch(stacked ? 0 : left),
                    paddingRight: ch(stacked ? 0 : right),
                  }}
                >
                  <div style={{ height: rem(textRows) }}>{props.field}</div>
                </div>
                {attach !== undefined && (
                  <div
                    className="absolute bottom-0 left-0 flex flex-row items-center"
                    style={{ height: rem(buttonRows) }}
                    onLayoutChange={({ rect }: DirectLayoutEvent) =>
                      measured({ attach: rect.width })
                    }
                  >
                    <div className={`${ICON_INSET[ui.iconSize]} flex flex-row items-center`}>
                      <IconButton
                        icon="attach"
                        variant="quiet"
                        label={ui.attachLabel}
                        testId="composer-plus"
                        onPress={attach}
                      />
                    </div>
                  </div>
                )}
                <div
                  className={`absolute bottom-0 right-0 flex flex-row items-center ${gap(1)}`}
                  style={{ height: rem(buttonRows) }}
                  onLayoutChange={({ rect }: DirectLayoutEvent) => measured({ main: rect.width })}
                >
                  {showStopHint && <span className="shrink-0 text-subtle text-sm">{stopHint}</span>}
                  <Slot id="composer.items" />
                  <MainButton
                    running={props.running}
                    ready={props.ready === true}
                    cap={showKeyCap ? enterGlyph : undefined}
                    onSend={props.onSend}
                    onStop={props.onStop}
                  />
                </div>
              </div>
            </div>
          </div>
          {note === undefined && completion === undefined ? null : (
            <div className={`flex flex-row items-center ${gap(1)} ${px(2)}`}>
              <span className={note === undefined ? "text-subtle text-sm" : "text-danger text-sm"}>
                {note ?? `Tab: ${completion}`}
              </span>
              {note === undefined || props.noticeFix === undefined ? null : (
                <Button
                  variant="secondary"
                  iconOnly={false}
                  label={props.noticeFix.label}
                  testId="composer-notice-fix"
                  onPress={props.noticeFix.run}
                />
              )}
            </div>
          )}
        </div>
      </Column>
    </ControlHeight>
  );
}

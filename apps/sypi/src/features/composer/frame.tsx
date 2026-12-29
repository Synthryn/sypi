import { useState, type ReactElement, type ReactNode } from "react";
import { useRenderContext, type DirectLayoutEvent } from "@synthryn/sytui";
import { Slot } from "../../slots/slot.tsx";
import type { ContextTargetProps } from "../context-menu/target.ts";
import type { AppStore } from "../../state/app-state.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useProportionalText } from "../../shell/pixel-text.ts";
import { Badge } from "../../ui/badge.tsx";
import { Button, ICON_INSET, IconButton } from "../../ui/button.tsx";
import { ContextGauge } from "../../ui/chat.tsx";
import { Column } from "../../ui/column.tsx";
import { ControlHeight } from "../../ui/control-size.ts";
import { Kbd } from "../../ui/kbd.tsx";
import { useBarHeight, useMetrics } from "../../ui/metrics.ts";
import { gap, px, py } from "../../ui/space.ts";
import { useHintText } from "./hint.ts";

export interface FrameProps {
  /** The box's own handlers: its menu target, and focus on a press anywhere in it. */
  readonly boxProps: ContextTargetProps;
  /** The completion popover, floating over what is above the card. */
  readonly list: ReactNode;
  /** The app state: the model button, mode badges, and context gauge read from it. */
  readonly app: AppStore;
  /** The text field, in a box whose height follows the text. */
  readonly field: ReactNode;
  /** Collapsed pastes still in the draft, each expandable. */
  readonly pastes: readonly {
    readonly token: string;
    readonly label: string;
    /** Its end is missing. */
    readonly cut: boolean;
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
  /** Whether there is a draft to send; Send is disabled without one. */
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

export function ComposerFrame(props: FrameProps): ReactElement {
  const { config, actions } = useEnvironment();
  const metrics = useMetrics();
  const height = useBarHeight();
  const { columns } = useRenderContext().viewport;
  const [boxWidth, setBoxWidth] = useState(columns);
  const { ui, composer, responsive } = config;
  const ascii = config.appearance.ascii;
  const narrow = columns < responsive.narrowColumns;
  const hint = useHintText();
  const effectiveWidth = Math.min(columns, boxWidth > 0 ? boxWidth : columns);
  const showInlineHint =
    !narrow && effectiveWidth >= responsive.composerHintColumns && ui.hints && hint !== "";
  const showKeyCap = !narrow && effectiveWidth >= responsive.composerKeyColumns;
  const note = props.notice;
  const completion = note === undefined ? props.completion : undefined;
  const attach = props.onAttach;
  const planMode = useStore(props.app, (s) => s.planMode);
  const context = useStore(props.app, (s) => s.context);
  // The meter belongs to the conversation: the landing composer has no context to measure yet.
  const landing = useStore(props.app, (s) => s.stage !== undefined);
  // The status line's context segment already says it; the meter stands in when that is not drawn.
  const proportional = useProportionalText();
  const inStatus = useStore(props.app, (s) => s.statusDrawn?.split(",").includes("context"));
  const meter =
    !landing && !narrow && !inStatus && config.session.contextShow ? context?.percent : undefined;
  const focused = useStore(props.app, (s) => s.focus === true);
  const vimNormal = useStore(props.app, (s) => s.vimNormal);
  const vimActive = vimNormal !== undefined || config.keyPresets.preset === "vim";
  const outline = props.shell !== undefined ? "border-warning" : OUTLINE[composer.border];
  // Drawn as pixels, the return sign is a smear and makes the engine load installed fonts.
  const enterGlyph = ascii || proportional ? "Enter" : "\u23ce";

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
            className={`flex flex-col bg-surface rounded-card ${outline === undefined ? "" : `border ${outline}`} ${px(2)} ${py(metrics.tight ? 0 : 1)}`}
          >
            <Slot id="composer.banner" />
            {props.pastes.length === 0 ? null : (
              <div className={`flex flex-row flex-wrap ${gap(1)}`}>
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
              </div>
            )}
            <Slot id="composer.attachments" />
            <Slot id="composer.attachments.har" />
            <Slot id="composer.attachments.annotate" />
            <div className="flex flex-col min-w-0 justify-center">{props.field}</div>
            <div
              // Air between the text and the toolbar.
              className={`flex flex-row items-center min-w-0 ${metrics.tight ? "" : "pt-[0.5rem]"} ${gap(1)}`}
              // A touch-width window gives its controls two rows, a finger's reach.
              {...(columns <= responsive.touchColumns && !metrics.tight
                ? { style: { minHeight: "2rem" } }
                : {})}
            >
              {attach !== undefined && (
                <div className={`${ICON_INSET[ui.iconSize]} flex flex-row items-center`}>
                  <IconButton
                    icon="attach"
                    variant="quiet"
                    label={ui.attachLabel}
                    testId="composer-plus"
                    onPress={attach}
                  />
                </div>
              )}
              <Slot id="composer.items" />
              {vimActive && (
                <Badge tone={vimNormal === true ? "info" : "success"} testId="composer-badge-vim">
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
                  {props.shell === "share"
                    ? ascii
                      ? "Shell - shared"
                      : "Shell \u00b7 shared"
                    : ascii
                      ? "Shell - local"
                      : "Shell \u00b7 local"}
                </Badge>
              )}
              <div className="flex-1" />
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
              {meter === undefined || meter === null ? null : (
                <ContextGauge
                  pct={meter}
                  width={5}
                  className="shrink-0"
                  onPress={() => void actions.run("context.open")}
                />
              )}
              {showInlineHint && (
                <span className="min-w-0 truncate text-subtle text-sm">
                  {props.pastes.length === 0
                    ? hint
                    : props.pastes.some((paste) => paste.cut)
                      ? "a cut paste is not sent in full"
                      : "chips are sent in full"}
                </span>
              )}
              {props.running ? (
                <div className={`flex flex-row items-center shrink-0 ${gap(1)}`}>
                  <div className="flex flex-row items-center">
                    <Button
                      icon="stop"
                      variant="secondary"
                      iconOnly={false}
                      label={composer.stopLabel}
                      testId="composer-stop"
                      onPress={props.onStop}
                    />
                  </div>
                  <Button
                    icon="clock"
                    variant="primary"
                    iconOnly={false}
                    label="Queue"
                    testId="composer-send"
                    trailing={
                      showKeyCap ? (
                        <Kbd flat on>
                          {enterGlyph}
                        </Kbd>
                      ) : undefined
                    }
                    onPress={props.onSend}
                  />
                </div>
              ) : (
                // Send is the one thing on the row that never gives way: the hint and the meter shrink first.
                <div className="flex flex-row items-center shrink-0">
                  <Button
                    icon="send"
                    variant="primary"
                    disabled={props.ready !== true}
                    iconOnly={false}
                    label={composer.sendLabel}
                    testId="composer-send"
                    trailing={
                      showKeyCap ? (
                        <Kbd flat on={props.ready === true}>
                          {enterGlyph}
                        </Kbd>
                      ) : undefined
                    }
                    onPress={props.onSend}
                  />
                </div>
              )}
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

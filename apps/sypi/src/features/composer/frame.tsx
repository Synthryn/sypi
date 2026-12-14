import { useState, type ReactElement, type ReactNode } from "react";
import { useRenderContext, type DirectLayoutEvent } from "sytui";
import { Slot } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import { useStore } from "../../state/store.ts";
import { providerIconId } from "../statusline/provider-icon.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Badge } from "../../ui/badge.tsx";
import { Button, IconButton } from "../../ui/button.tsx";
import { ContextGauge } from "../../ui/chat.tsx";
import { Kbd } from "../../ui/kbd.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Rounded } from "../../ui/rounded.tsx";
import { gap, px, py } from "../../ui/space.ts";
import { useHintText } from "./hint.ts";

export interface FrameProps {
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
    readonly expand: () => void;
  }[];
  readonly notice: string | undefined;
  /** The word the last typed word completes to (Tab accepts); drawn as the quiet hint line. */
  readonly completion?: string | undefined;
  readonly running: boolean;
  /** Whether the draft is a shell line (`share` adds output to context, `local` keeps it local). */
  readonly shell?: "share" | "local" | undefined;
  /** The + button; without it the button is not drawn. */
  readonly onAttach?: (() => void) | undefined;
  readonly onSend: () => void;
  readonly onStop: () => void;
}

/** The card's outline colour: the hairline border on pixels, half-block edges on cells. */
const OUTLINE = {
  none: undefined,
  line: "border-hair",
  accent: "border-accent",
} as const;

/**
 * Two-zone composer card:
 * - Top zone: banner, attachment/paste chips, and multiline text field.
 * - Bottom toolbar row: left attach/model/plugin items + active mode badges; right clickable
 *   ContextGauge, quiet newline hint (hidden on narrow), and Send (or Stop + Queue while running).
 */
export function ComposerFrame(props: FrameProps): ReactElement {
  const { config, actions } = useEnvironment();
  const metrics = useMetrics();
  const { columns } = useRenderContext().viewport;
  const [boxWidth, setBoxWidth] = useState(columns);
  const { ui, composer } = config;
  const ascii = config.appearance.ascii;
  const narrow = columns < config.responsive.narrowColumns;
  const hint = useHintText();
  const effectiveWidth = Math.min(columns, boxWidth > 0 ? boxWidth : columns);
  const showInlineHint = !narrow && effectiveWidth >= 76 && ui.hints && hint !== "";
  const showKeyCap = !narrow && effectiveWidth >= 56;
  const compactGauge = narrow || effectiveWidth < 60;
  const note = props.notice;
  const completion = note === undefined ? props.completion : undefined;
  const attach = props.onAttach;
  const model = useStore(props.app, (s) => s.runtime?.model);
  const contextPercent = useStore(props.app, (s) => s.context?.percent);
  const planMode = useStore(props.app, (s) => s.planMode);
  const vimNormal = useStore(props.app, (s) => s.vimNormal);
  const staged = useStore(props.app, (s) => s.stage !== undefined);
  const vimActive = vimNormal !== undefined || config.keyPresets.preset === "vim";
  const outline = props.shell !== undefined ? "border-warning" : OUTLINE[composer.border];
  const enterGlyph = ascii ? "Enter" : "\u23ce";

  return (
    <div
      className={`flex flex-col ${px(metrics.page)} ${narrow ? "" : py(0)}`}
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
      <Rounded
        fill="bg-surface"
        radius="rounded-card"
        {...(outline === undefined ? {} : { outline })}
        pad={`${px(2)} ${py(1)}`}
        cellPad={px(1)}
        className="flex flex-col focus-within:border-focus"
      >
        <Slot id="composer.banner" />
        {props.pastes.length === 0 ? null : (
          <div className={`flex flex-row flex-wrap ${gap(1)}`}>
            {props.pastes.map((paste) => (
              <Button
                key={paste.token}
                testId={`composer-paste-${paste.token}`}
                size="compact"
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
        <div
          className="flex flex-col min-w-0 justify-center"
          style={{
            minHeight: `${metrics.touch ? metrics.buttonRows : 1}rem`,
          }}
        >
          {props.field}
        </div>
        <div className={`flex flex-row items-center min-w-0 ${gap(1)}`}>
          {attach !== undefined && (
            <IconButton
              icon="attach"
              variant="quiet"
              size="compact"
              label={ui.attachLabel}
              testId="composer-plus"
              onPress={attach}
            />
          )}
          <IconButton
            icon={providerIconId(model?.includes("/") ? model.slice(0, model.indexOf("/")) : model)}
            variant="quiet"
            size="compact"
            label={ui.modelLabel}
            testId="composer-model"
            onPress={() => void actions.run("model.pick")}
          />
          <Slot id="composer.items" />
          {vimActive && (
            <Badge tone={vimNormal === true ? "info" : "success"} testId="composer-badge-vim">
              {vimNormal === true ? "vim: normal" : "vim: insert"}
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
          {!staged && (
            <ContextGauge
              pct={contextPercent ?? 0}
              width={compactGauge ? 4 : 8}
              onPress={() => void actions.run("context.open")}
            />
          )}
          {showInlineHint && (
            <span className="min-w-0 truncate text-subtle text-sm">
              {props.pastes.length > 0 ? "chips are sent in full" : hint}
            </span>
          )}
          {props.running ? (
            <div className={`flex flex-row items-center shrink-0 ${gap(1)}`}>
              <div className="flex flex-row items-center">
                <Button
                  icon="stop"
                  variant="secondary"
                  size="compact"
                  iconOnly={false}
                  label={composer.stopLabel}
                  testId="composer-stop"
                  onPress={props.onStop}
                />
                {showKeyCap && <Kbd keys="escape" />}
              </div>
              <div className="flex flex-row items-center">
                <Button
                  icon="clock"
                  variant="primary"
                  size="compact"
                  iconOnly={false}
                  label="Queue"
                  testId="composer-send"
                  onPress={props.onSend}
                />
                {showKeyCap && <Kbd>{enterGlyph}</Kbd>}
              </div>
            </div>
          ) : (
            <div className="flex flex-row items-center shrink-0">
              <Button
                icon="send"
                variant="primary"
                size="compact"
                label={composer.sendLabel}
                testId="composer-send"
                onPress={props.onSend}
              />
              {showKeyCap && <Kbd>{enterGlyph}</Kbd>}
            </div>
          )}
        </div>
      </Rounded>
      {note === undefined && completion === undefined ? null : (
        <span
          className={`${px(2)} ${note === undefined ? "text-subtle text-sm" : "text-danger text-sm"}`}
        >
          {note ?? `Tab: ${completion}`}
        </span>
      )}
    </div>
  );
}

import type { ReactElement, ReactNode } from "react";
import { useRenderContext } from "sytui";
import { Slot } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import { useStore } from "../../state/store.ts";
import { providerIconId } from "../statusline/provider-icon.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button, IconButton } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Rounded } from "../../ui/rounded.tsx";
import { gap, px, py } from "../../ui/space.ts";
import { useHintText } from "./hint.ts";

export interface FrameProps {
  /** The completion popover, floating over what is above the card. */
  readonly list: ReactNode;
  /** The app state: the model button shows the current model's provider. */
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
  /** The + button; without it the button is not drawn. */
  readonly onAttach?: (() => void) | undefined;
  readonly onSend: () => void;
  readonly onStop: () => void;
}

/** The card's outline colour: the border on pixels, the half-block edges on cells. */
const OUTLINE = {
  none: undefined,
  line: "border-border",
  accent: "border-accent",
} as const;

/**
 * The composer's card: attach and model icon buttons, the text field and a compact Send button (three rows on a touch screen) on one
 * line (stacked above a toolbar on a narrow window), padded two columns by one row, with at most one
 * quiet hint line under it.
 */
export function ComposerFrame(props: FrameProps): ReactElement {
  const { config, actions } = useEnvironment();
  const metrics = useMetrics();
  const { columns } = useRenderContext().viewport;
  const { ui, composer } = config;
  const narrow = columns < config.responsive.narrowColumns;
  const hint = useHintText();
  const note = props.notice;
  const completion = note === undefined ? props.completion : undefined;
  const attach = props.onAttach;
  const model = useStore(props.app, (s) => s.runtime?.model);
  const tools = (
    <>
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
      {attach !== undefined && <span className="self-center text-border">│</span>}
      <IconButton
        icon={providerIconId(model?.includes("/") ? model.slice(0, model.indexOf("/")) : model)}
        variant="quiet"
        size="compact"
        label={ui.modelLabel}
        testId="composer-model"
        onPress={() => void actions.run("model.pick")}
      />
    </>
  );
  const send = props.running ? (
    <Button
      icon="stop"
      variant="destructive"
      size="compact"
      iconOnly={false}
      label={composer.stopLabel}
      testId="composer-stop"
      onPress={props.onStop}
    />
  ) : (
    <Button
      icon="send"
      variant="primary"
      size="compact"
      label={composer.sendLabel}
      testId="composer-send"
      onPress={props.onSend}
    />
  );
  const outline = OUTLINE[composer.border];
  return (
    <div className={`flex flex-col ${px(metrics.page)} ${narrow ? "" : py(0)}`}>
      {/* The popover floats: opening it neither moves nor redraws what is above the composer. */}
      <div className="relative h-0 z-20">
        {props.list === null ? null : (
          <div className="absolute bottom-0 left-0 right-0 flex flex-col">{props.list}</div>
        )}
      </div>
      <Rounded
        fill="bg-raised"
        radius="rounded-dialog"
        {...(outline === undefined ? {} : { outline })}
        pad={`${px(2)} ${py(1)}`}
        cellPad={px(1)}
        className={`flex flex-col ${gap(1)}`}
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
        {narrow ? (
          <>
            <div className="flex flex-col">{props.field}</div>
            <Slot id="composer.attachments" />
            <Slot id="composer.attachments.har" />
            <Slot id="composer.attachments.annotate" />
            <div className={`flex flex-row items-center ${gap(1)}`}>
              {tools}
              <div className="flex-1" />
              {send}
            </div>
          </>
        ) : (
          <>
            <Slot id="composer.attachments" />
            <Slot id="composer.attachments.har" />
            <Slot id="composer.attachments.annotate" />
            <div className={`flex flex-row items-end ${gap(1)}`}>
              {tools}
              <div
                className="flex flex-col flex-1 min-w-0 justify-center"
                style={{
                  minHeight: `${metrics.touch ? metrics.buttonRows : 1}rem`,
                }}
              >
                {props.field}
              </div>
              {send}
            </div>
          </>
        )}
      </Rounded>
      {note === undefined &&
      completion === undefined &&
      !(ui.hints && hint !== "" && !narrow) ? null : (
        <span
          className={`${px(2)} ${note === undefined ? "text-subtle text-sm" : "text-danger text-sm"}`}
        >
          {note ?? (completion === undefined ? hint : `Tab: ${completion}`)}
        </span>
      )}
    </div>
  );
}

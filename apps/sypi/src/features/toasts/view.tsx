import { useContext, useState, type ReactElement } from "react";
import {
  Toast,
  ToastRegion,
  ToastStateContext,
  type ToastProps,
  useRenderContext,
} from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { Appear } from "../../ui/appear.tsx";
import { testIdKey } from "../../ui/test-id.ts";
import { Button as KitButton } from "../../ui/button.tsx";
import { ROW_SURFACE } from "../../ui/surfaces.tsx";
import { newerSyTUI } from "../../ui/control-size.ts";
import { lerpCells, useMotion } from "../../ui/motion.ts";
import { FloatingSurface } from "../../ui/menu.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { modalsOpen } from "../../ui/modals-open.ts";
import { TONE_TEXT } from "../../ui/tone.ts";
import { useBoxOver } from "../../shell/main-area.ts";
import { useStore } from "../../state/store.ts";
import { useCountdown } from "./countdown.ts";
import { useToastFocus } from "./focus.ts";
import type { ToastButton, ToastHub, ToastRequest } from "./hub.ts";

function ToastCard({
  hub,
  toast,
}: {
  readonly hub: ToastHub;
  readonly toast: ToastProps<ToastRequest>["toast"];
}): ReactElement {
  const focus = useToastFocus(hub, toast.key);
  const place = useBoxOver();
  const { theme, config, actions } = useEnvironment();
  const state = useContext(ToastStateContext);
  const metrics = useMetrics();
  const request = toast.content;
  // The card is `toasts.width` wide, never wider than the window; its padding takes two columns each side.
  const { columns } = useRenderContext().viewport;
  const width = Math.min(config.toasts.width, columns - 2);
  const tone = request.tone ?? "info";
  // The toast comes in from the edge it is stacked against; centred stacks only rise.
  const slide = useMotion(1, "standard", "out", config.toasts.slide ? 0 : 1);
  const edge = config.toasts.placement.endsWith("end")
    ? 1
    : config.toasts.placement.endsWith("start")
      ? -1
      : 0;
  const [held, setHeld] = useState(false);
  // The host element takes focus-within handlers that its prop type does not list.
  const within = {
    ref: focus.ref,
    onFocusWithin: () => {
      focus.onFocusWithin();
      setHeld(true);
    },
    onBlurWithin: () => {
      focus.onBlurWithin();
      setHeld(false);
    },
  };
  // The text column: the card less its frame and padding, the gap and the close button.
  const bar = width - (metrics.touch ? 10 : 8);
  const timed =
    (request.durationMs ?? 0) > 0 && config.toasts.countdown && !config.progress.reduceMotion;
  const lit = useCountdown(request.durationMs ?? 0, bar, held, !timed);
  const { gap } = theme.spacing[config.density];
  const act = (): void => {
    if (request.actionId !== undefined) void actions.run(request.actionId, request.argument);
    state?.close(toast.key);
  };
  const press = (item: ToastButton): void => {
    void actions.run(item.actionId, item.argument);
    state?.close(toast.key);
  };
  const body = (
    <>
      <span aria-hidden className={`shrink-0 ${TONE_TEXT[tone]}`}>
        {theme.icons[tone]}
      </span>
      <div className="flex flex-col flex-1 min-w-0">
        {request.title !== undefined && (
          <span className={`${theme.typography.strong} text-ink truncate`}>{request.title}</span>
        )}
        <span className={request.title === undefined ? "text-ink" : theme.typography.footnote}>
          {request.text}
        </span>
      </div>
    </>
  );
  // The row between two toasts: the newer SyTUI's stack leaves it itself.
  const apart = newerSyTUI ? "" : config.toasts.placement.startsWith("top") ? "mb-1" : "mt-1";
  return (
    <Toast
      toast={toast}
      data-tone={tone}
      style={{
        width: `${width}ch`,
        maxWidth: "100%",
        ...(edge === 0 || slide >= 1 ? {} : { left: `${edge * lerpCells(12, 0, slide)}ch` }),
      }}
      className={() =>
        `relative flex flex-row items-start ${apart} rounded-card ${theme.typography.body}`
      }
    >
      <FloatingSurface className="w-full" onLayoutChange={place}>
        <Appear size="micro" rise={1} className="w-full">
          <div
            // A touch window's close button is three rows: the words sit beside its glyph.
            className={`flex flex-row ${metrics.touch ? "items-center" : "items-start"} gap-2 w-full`}
            onHoverStart={() => setHeld(true)}
            onHoverEnd={() => setHeld(false)}
            {...within}
          >
            <div className="flex flex-col flex-1 min-w-0">
              {request.actionId === undefined ? (
                <div className={`flex flex-row min-w-0 ${gap}`}>{body}</div>
              ) : (
                <button
                  data-testid={"toast-action"}
                  className={`flex flex-row min-w-0 text-left ${gap} rounded-row ${ROW_SURFACE}`}
                  onClick={act}
                >
                  {body}
                </button>
              )}
              {request.buttons !== undefined && request.buttons.length > 0 && (
                <div className={`flex flex-row flex-wrap ${gap}`}>
                  {request.buttons.map((item) => (
                    <KitButton
                      key={`${item.actionId}:${item.label}`}
                      testId={`toast-action-${item.actionId}${item.argument === undefined ? "" : `-${testIdKey(item.argument)}`}`}
                      label={item.label}
                      variant="secondary"
                      size="compact"
                      iconOnly={false}
                      onPress={() => press(item)}
                    />
                  ))}
                </div>
              )}
              {timed && <span className={TONE_TEXT[tone]}>{"\u2581".repeat(lit)}</span>}
            </div>
            <KitButton
              label={config.toasts.dismiss}
              lead={config.toasts.closeGlyph}
              variant="close"
              size="compact"
              iconOnly
              testId="toast-dismiss"
              onPress={() => state?.close(toast.key)}
            />
          </div>
        </Appear>
      </FloatingSurface>
    </Toast>
  );
}

/** The stack: SyTUI's toast region over the shell, at the placement the settings name. */
export function ToastStack({ hub }: { readonly hub: ToastHub }): ReactElement {
  const { queue } = hub;
  const { config } = useEnvironment();
  // Over a centred sheet the top edge is where its close icon is, and the bottom edge is free.
  const sheet = useStore(modalsOpen, (count) => count > 0);
  const { columns } = useRenderContext().viewport;
  hub.narrow = columns < config.responsive.narrowColumns;
  const placement =
    sheet && columns >= config.responsive.narrowColumns
      ? config.toasts.placement.replace("top", "bottom")
      : config.toasts.placement;
  // Clear top-right screen Close [esc] chrome and narrow fullscreen sheet headers without spacing out stacked toasts.
  const clearTop = placement.startsWith("top")
    ? sheet && columns < config.responsive.narrowColumns
      ? "pt-[calc(var(--spacing-row-2)+var(--spacing-row-1))]"
      : "pt-row-2"
    : "";
  return (
    <ToastRegion
      queue={queue}
      placement={placement as typeof config.toasts.placement}
      className={({ defaultClassName }) => `${defaultClassName ?? ""} ${clearTop}`.trim()}
    >
      {({ toast }) => <ToastCard hub={hub} toast={toast} />}
    </ToastRegion>
  );
}

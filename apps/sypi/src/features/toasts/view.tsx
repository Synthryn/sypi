import { useContext, useState, type ReactElement } from "react";
import {
  Toast,
  ToastRegion,
  ToastStateContext,
  type ToastProps,
  type ToastQueue,
  useRenderContext,
} from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { Appear } from "../../ui/appear.tsx";
import { testIdKey } from "../../ui/test-id.ts";
import { Button as KitButton } from "../../ui/button.tsx";
import { ROW_SURFACE } from "../../ui/surfaces.tsx";
import { Rounded } from "../../ui/rounded.tsx";
import { lerpCells, useMotion } from "../../ui/motion.ts";
import { useMetrics } from "../../ui/metrics.ts";
import { modalsOpen } from "../../ui/modals-open.ts";
import { useStore } from "../../state/store.ts";
import { useCountdown } from "./countdown.ts";
import type { ToastButton, ToastRequest, ToastTone } from "./hub.ts";

const TONE: Readonly<Record<ToastTone, { readonly look: string; readonly text: string }>> = {
  info: { look: "bg-overlay", text: "text-info" },
  success: { look: "bg-overlay", text: "text-success" },
  warning: { look: "bg-overlay", text: "text-warning" },
  danger: { look: "bg-overlay", text: "text-danger" },
};

function ToastCard({ toast }: { readonly toast: ToastProps<ToastRequest>["toast"] }): ReactElement {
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
  // Over a fullscreen sheet a top stack would sit on its close icon: it starts below the title row.
  const sheet = useStore(modalsOpen, (count) => count > 0);
  const clear =
    sheet && columns < config.responsive.narrowColumns && config.toasts.placement.startsWith("top")
      ? "mt-[calc(var(--spacing-row-2)+var(--spacing-row-1))]"
      : "";
  const [held, setHeld] = useState(false);
  // Typed loosely like the other hosts of these two: the host element has them, its prop type does not list them.
  const within = { onFocusWithin: () => setHeld(true), onBlurWithin: () => setHeld(false) };
  // The text column: the card less its padding, the gap and the close button.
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
      <span className={`shrink-0 ${TONE[tone].text}`}>{theme.icons[tone]}</span>
      <div className="flex flex-col flex-1 min-w-0">
        {request.title !== undefined && (
          <span className={`${theme.typography.strong} text-ink truncate`}>{request.title}</span>
        )}
        <span className="text-ink">{request.text}</span>
      </div>
    </>
  );
  return (
    <Toast
      toast={toast}
      style={{
        width: `${width}ch`,
        maxWidth: "100%",
        ...(edge === 0 || slide >= 1 ? {} : { left: `${edge * lerpCells(12, 0, slide)}ch` }),
      }}
      className={`relative flex flex-row items-start ${clear} ${config.toasts.placement.startsWith("top") ? "mb-1" : "mt-1"} rounded-card ${theme.elevation.popover} ${theme.typography.body}`}
    >
      <Rounded
        fill={TONE[tone].look}
        radius="rounded-card"
        pad={`px-4 ${metrics.touch ? "py-0" : "py-row-1"}`}
        cellPad="px-2"
        frame="w-full"
        className={`flex flex-row items-start ${gap}`}
      >
        <Appear size="micro" rise={1} className="w-full">
          <div
            className="flex flex-row items-start gap-2 w-full"
            onHoverStart={() => setHeld(true)}
            onHoverEnd={() => setHeld(false)}
            {...within}
          >
            <div className={`flex flex-col flex-1 min-w-0 ${metrics.touch ? "py-row-1" : ""}`}>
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
              {timed && <span className={TONE[tone].text}>{"\u2581".repeat(lit)}</span>}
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
      </Rounded>
    </Toast>
  );
}

/** The stack: SyTUI's toast region over the shell, at the placement the settings name. */
export function ToastStack({ queue }: { readonly queue: ToastQueue<ToastRequest> }): ReactElement {
  const { config } = useEnvironment();
  // Over a centred sheet the top edge is where its close icon is, and the bottom edge is free.
  const sheet = useStore(modalsOpen, (count) => count > 0);
  const { columns } = useRenderContext().viewport;
  const placement =
    sheet && columns >= config.responsive.narrowColumns
      ? config.toasts.placement.replace("top", "bottom")
      : config.toasts.placement;
  return (
    <ToastRegion queue={queue} placement={placement as typeof config.toasts.placement}>
      {({ toast }) => <ToastCard toast={toast} />}
    </ToastRegion>
  );
}

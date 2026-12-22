import { useSyncExternalStore, type ReactElement } from "react";
import { type ToastQueue, useRenderContext } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { PRESSED } from "../../ui/surfaces.tsx";
import { TONE_SOFT, TONE_TEXT } from "../../ui/tone.ts";
import type { ToastRequest } from "./hub.ts";

/** How many notices Minimal stacks; older ones wait their turn in the notification center. */
const SHOWN = 3;

/**
 * Minimal's toasts: a soft box per notice, right-aligned in the flow under the settings gear's
 * row. The footer grows to hold them, so they never draw over the composer, the hint row or the
 * status line; a press runs the notice's action and dismisses it.
 */
export function CliToasts({
  queue,
}: {
  readonly queue: ToastQueue<ToastRequest>;
}): ReactElement | null {
  const { theme, config, actions } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const toasts = useSyncExternalStore(
    (listener) => queue.subscribe(listener),
    () => queue.visibleToasts,
  );
  if (toasts.length === 0) return null;
  const width = Math.min(config.toasts.width, columns - 2);
  return (
    <div className="flex flex-col items-end shrink-0 pt-row-1" data-testid="cli-toasts">
      {toasts.slice(-SHOWN).map((toast) => {
        const request = toast.content;
        const tone = request.tone ?? "info";
        const press = (): void => {
          if (request.actionId !== undefined) void actions.run(request.actionId, request.argument);
          queue.close(toast.key);
        };
        return (
          <button
            key={toast.key}
            data-testid="toast-action"
            style={{ width: `${width}ch` }}
            className={`flex flex-col px-col-1 text-left ${TONE_SOFT[tone]} ${PRESSED}`}
            onClick={press}
          >
            <span
              className={TONE_TEXT[tone]}
            >{`${theme.icons[tone]} ${request.title ?? request.text}`}</span>
            {request.title !== undefined && <span className="text-subtle">{request.text}</span>}
          </button>
        );
      })}
    </div>
  );
}

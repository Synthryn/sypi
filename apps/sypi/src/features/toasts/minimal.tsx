import { useContext, type ReactElement } from "react";
import {
  Toast,
  ToastRegion,
  ToastStateContext,
  type ToastProps,
  type ToastQueue,
  useRenderContext,
} from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { PRESSED } from "../../ui/surfaces.tsx";
import type { ToastRequest, ToastTone } from "./hub.ts";

const TONE: Readonly<Record<ToastTone, string>> = {
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
};

/** One notification as a single dim line: the tone's glyph, the title and the text; a press runs its action and dismisses it. */
function ToastLine({ toast }: { readonly toast: ToastProps<ToastRequest>["toast"] }): ReactElement {
  const { theme, actions } = useEnvironment();
  // The region sizes to its content: the line is given the window less the shell's one-cell margins.
  const { columns } = useRenderContext().viewport;
  const state = useContext(ToastStateContext);
  const request = toast.content;
  const tone = request.tone ?? "info";
  const press = (): void => {
    if (request.actionId !== undefined) void actions.run(request.actionId, request.argument);
    state?.close(toast.key);
  };
  const text = request.title === undefined ? request.text : `${request.title}: ${request.text}`;
  return (
    <Toast toast={toast} style={{ width: `${columns - 2}ch` }} className="flex flex-row ml-1">
      <button
        data-testid="toast-action"
        className={`flex flex-row flex-1 min-w-0 gap-1 text-left ${PRESSED}`}
        onClick={press}
      >
        <span className={`shrink-0 ${TONE[tone]}`}>{theme.icons[tone]}</span>
        <span className="flex-1 min-w-0 truncate text-subtle">{text}</span>
      </button>
    </Toast>
  );
}

/** Minimal's toasts: one dim line at a time along the bottom edge, never a floating card. */
export function MinimalToasts({
  queue,
}: {
  readonly queue: ToastQueue<ToastRequest>;
}): ReactElement {
  return (
    <ToastRegion queue={queue} placement="bottom start">
      {({ toast }) => <ToastLine toast={toast} />}
    </ToastRegion>
  );
}

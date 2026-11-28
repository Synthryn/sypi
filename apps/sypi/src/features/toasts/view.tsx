import { useContext, type ReactElement } from "react";
import {
  Button,
  Toast,
  ToastRegion,
  ToastStateContext,
  type ToastProps,
  type ToastQueue,
} from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import type { ToastButton, ToastRequest, ToastTone } from "./hub.ts";

const TONE: Readonly<Record<ToastTone, { readonly look: string; readonly text: string }>> = {
  info: { look: "border-info bg-info-soft", text: "text-info" },
  success: { look: "border-success bg-success-soft", text: "text-success" },
  warning: { look: "border-warning bg-warning-soft", text: "text-warning" },
  danger: { look: "border-danger bg-danger-soft", text: "text-danger" },
};

function ToastCard({ toast }: { readonly toast: ToastProps<ToastRequest>["toast"] }): ReactElement {
  const { theme, config, actions } = useEnvironment();
  const state = useContext(ToastStateContext);
  const request = toast.content;
  const tone = request.tone ?? "info";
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
          <span className={`${theme.typography.strong} text-ink`}>{request.title}</span>
        )}
        <span className="text-ink">{request.text}</span>
      </div>
    </>
  );
  return (
    <Toast
      toast={toast}
      style={{ width: `${config.toasts.width}ch`, maxWidth: "100%" }}
      className={`flex flex-row items-start px-3 py-1 border ${gap} ${TONE[tone].look} ${theme.radius.card} ${theme.typography.body}`}
    >
      <div className="flex flex-col flex-1 min-w-0">
        {request.actionId === undefined ? (
          <div className={`flex flex-row flex-1 min-w-0 ${gap}`}>{body}</div>
        ) : (
          <button className={`flex flex-row flex-1 min-w-0 text-left ${gap}`} onClick={act}>
            {body}
          </button>
        )}
        {request.buttons !== undefined && request.buttons.length > 0 && (
          <div className={`flex flex-row ${gap}`}>
            {request.buttons.map((item) => (
              <button
                key={`${item.actionId}:${item.label}`}
                className={`px-2 bg-raised text-accent ${theme.radius.control}`}
                onClick={() => press(item)}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <Button slot="close" aria-label={config.toasts.dismiss} className="shrink-0 text-subtle">
        {config.toasts.closeGlyph}
      </Button>
    </Toast>
  );
}

/** The stack: SyTUI's toast region over the shell, at the placement the settings name. */
export function ToastStack({ queue }: { readonly queue: ToastQueue<ToastRequest> }): ReactElement {
  const { config } = useEnvironment();
  return (
    <ToastRegion queue={queue} placement={config.toasts.placement}>
      {({ toast }) => <ToastCard toast={toast} />}
    </ToastRegion>
  );
}

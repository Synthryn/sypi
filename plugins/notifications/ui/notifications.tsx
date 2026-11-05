/** @jsxImportSource @sytui/react */

import {
  Button,
  Stack,
  Text,
  useAction,
  useRenderContext,
  useSyncExternalStore,
} from "@sytui/react";
import type { UIViewport } from "sytui";
import {
  validateNotificationPayload,
  type NotificationDeliveryStatus,
  type NotificationTerminalNotice,
} from "../src/protocol.ts";

export interface TerminalNotificationState {
  readonly notice: NotificationTerminalNotice | null;
  readonly status: NotificationDeliveryStatus | null;
}

export interface TerminalNotificationOptions {
  readonly initial: TerminalNotificationState;
  readonly onDismiss: (deliveryId: string) => void;
  readonly onNavigate: (deliveryId: string) => void;
}

function capture(input: TerminalNotificationState): TerminalNotificationState {
  const notice =
    input.notice === null ? null : validateNotificationPayload("terminalNotice", input.notice);
  const status =
    input.status === null ? null : validateNotificationPayload("deliveryStatus", input.status);
  if (notice && /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(notice.title + notice.body)) {
    throw new SyntaxError("notification text must be runtime-minimized single-line text");
  }
  if (
    notice &&
    status &&
    (notice.deliveryId !== status.deliveryId || notice.source.eventId !== status.sourceEventId)
  ) {
    throw new SyntaxError("notification status does not match notice");
  }
  return { notice, status };
}

/** Local presentation only: supplied data and callbacks are not delivery authority. */
export function createTerminalNotification(options: TerminalNotificationOptions) {
  let state = capture(options.initial);
  let generation = 0;
  let disposed = false;
  let dismissed = false;
  let revision = 0;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  function invalidate(): void {
    revision++;
    for (const listener of listeners) listener();
  }
  const rowStyle = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };

  /** Owns the notice's commands for exactly as long as this generation's notice is mounted. */
  function NoticeActions({ deliveryId }: { readonly deliveryId: string }): null {
    const captured = generation;
    const current = () => !disposed && !dismissed && captured === generation;
    useAction(`notification.open.${captured}`, () => {
      if (current()) options.onNavigate(deliveryId);
    });
    useAction(`notification.dismiss.${captured}`, () => {
      if (!current()) return;
      dismissed = true;
      invalidate();
      options.onDismiss(deliveryId);
    });
    return null;
  }

  function view(columns: number, rows: number) {
    if (disposed || dismissed) return <Text text="" />;
    if (!state.notice && !state.status) return <Text text="No notification" />;
    if (columns < 26 || rows < 8) return <Text text="Resize for notification" />;
    const status = state.status;
    const labels: Record<NotificationDeliveryStatus["status"], string> = {
      queued: "Queued",
      suppressed: "Suppressed",
      submitted: "Submitted",
      failed: "Failed; not submitted",
      unknown: "Unknown; may be submitted",
      cancelled: "Cancelled before submission",
    };
    return (
      <Stack
        direction="column"
        gap={0}
        label="Notification"
        className="col overflow-clip"
        style={{ layout: { height: { kind: "cells", value: 8 }, minWidth: 0 } }}
      >
        <Text text={state.notice?.title ?? "Notification status"} style={rowStyle} />
        <Text text={state.notice?.body ?? ""} style={rowStyle} />
        <Text text={status ? labels[status.status] : "No submission status"} style={rowStyle} />
        <Text
          text={status ? `${status.channel}: ${status.reason}` : "Presentation only"}
          style={rowStyle}
        />
        {state.notice ? (
          <Stack direction="column" gap={0}>
            <NoticeActions key={generation} deliveryId={state.notice.deliveryId} />
            <Button
              label="Open notification context"
              commandId={`notification.open.${generation}`}
              style={rowStyle}
            >
              Open context
            </Button>
            <Button
              label="Dismiss notification"
              commandId={`notification.dismiss.${generation}`}
              style={rowStyle}
            >
              Dismiss
            </Button>
          </Stack>
        ) : null}
      </Stack>
    );
  }

  function Notification({ viewport }: { readonly viewport?: UIViewport | undefined }) {
    useSyncExternalStore(subscribe, () => revision);
    const host = useRenderContext();
    const { columns, rows } = viewport ?? host.viewport;
    return view(columns, rows);
  }

  return {
    Component: Notification,
    view,
    update(next: TerminalNotificationState): void {
      if (disposed) return;
      const captured = capture(next);
      if (captured.notice?.deliveryId !== state.notice?.deliveryId) dismissed = false;
      state = captured;
      generation++;
      invalidate();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      generation++;
      invalidate();
      listeners.clear();
    },
  };
}

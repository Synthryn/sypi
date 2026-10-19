/** @jsxImportSource sytui */

import { createAppSource } from "sytui";
import { Button, Stack, Text } from "sytui/ui";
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
  const rowStyle = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };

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

  const source = createAppSource({
    initialState: null,
    render: (_state, context) =>
      view(context?.viewport.columns ?? 80, context?.viewport.rows ?? 24),
  });

  return {
    source,
    view,
    get actions() {
      const capturedGeneration = generation;
      const deliveryId = state.notice?.deliveryId;
      function current(): boolean {
        return (
          !disposed && !dismissed && capturedGeneration === generation && deliveryId !== undefined
        );
      }
      return {
        [`notification.open.${generation}`]: () => {
          if (current() && deliveryId !== undefined) options.onNavigate(deliveryId);
        },
        [`notification.dismiss.${generation}`]: () => {
          if (!current() || deliveryId === undefined) return;
          dismissed = true;
          source.invalidate();
          options.onDismiss(deliveryId);
        },
      };
    },
    update(next: TerminalNotificationState): void {
      if (disposed) return;
      const captured = capture(next);
      if (captured.notice?.deliveryId !== state.notice?.deliveryId) dismissed = false;
      state = captured;
      generation++;
      source.invalidate();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      generation++;
      source.dispose();
    },
  };
}

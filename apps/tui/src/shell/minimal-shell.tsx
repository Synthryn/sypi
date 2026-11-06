/** @jsxImportSource @sytui/react */
import { Button, Dialog, Divider, Panel, ScrollArea, Stack, StatusLine, Text } from "@sytui/react";
import { createHash } from "node:crypto";
import type { ScrollBarModel } from "sytui/ui";
import type { ComponentType, ReactElement } from "react";
import type { UIViewport } from "sytui";
import {
  appearanceTextColor,
  displayAppearanceText,
  type PresentationPalette,
} from "../presentation/select.ts";
import type { MinimalStatusLine, RuntimeClientSnapshot } from "./shell.tsx";
import { OwnedAction } from "../presentation/owned-actions.tsx";
import { COMPACT_ROW_BUTTON } from "../presentation/one-row-button.ts";

/** Status-line controls read as plain muted text; only focus and hover draw them as controls. */
const STATUS_BUTTON = {
  ...COMPACT_ROW_BUTTON,
  className: "border-0 rounded-none fg-muted",
} as const;

export interface MinimalShellState {
  readonly snapshot: RuntimeClientSnapshot;
  readonly palette: PresentationPalette;
  /** Minimal always paints the selected palette now; shell.tsx still sets this and can drop it. */
  readonly applyPalette: boolean;
  readonly sidebarNotice: string | undefined;
  readonly composerMessage: string | undefined;
  readonly contextDetailsOpen: boolean;
  readonly profileId: string;
  readonly runId: string;
  readonly generation: string;
  readonly status: MinimalStatusLine;
  readonly queueExpanded: boolean;
  readonly queueError: string;
  readonly queueMutable: boolean;
  readonly resizeQueue: (contentRows: number, height: number) => ScrollBarModel;
}

export function createMinimalShell(
  read: () => MinimalShellState,
  Composer: ComponentType,
  Navigation: ComponentType<{
    readonly columns: number;
    readonly rows: number;
  }>,
  contextDetailsInvoker: string,
) {
  /** Reads the shell's state on every render; the caller re-renders it when that state changes. */
  return function MinimalShell({ viewport }: { readonly viewport: UIViewport }): ReactElement {
    const { columns, rows } = viewport;
    const state = read();
    const { snapshot, palette } = state;
    const canvas = palette.canvasMinimal ?? palette.canvas;
    const ink = (foreground: string) => ({
      style: {
        paint: {
          foreground: appearanceTextColor(foreground, canvas, palette.contrast),
        },
      },
    });
    const surface = (background: string) => ({
      style: {
        paint: {
          background,
          foreground: appearanceTextColor(palette.mist, background, palette.contrast),
          border: palette.border,
        },
      },
    });
    const muted = ink(palette.muted);
    const roleColor = palette.roleUser ?? palette.indigo;
    const accent = { className: "bold", ...ink(roleColor) };
    const bullet = displayAppearanceText("•", palette.textDisplay);
    const queueRows =
      snapshot.queue?.rows.filter(
        (row) =>
          row.state === "queued" ||
          row.state === "running" ||
          row.state === "suspended" ||
          snapshot.queue?.children?.some(
            (child) =>
              child.parent.submissionId === row.scope.submissionId &&
              child.parent.identity.sessionId === row.scope.identity.sessionId &&
              child.parent.identity.historyId === row.scope.identity.historyId &&
              child.parent.identity.runtimeId === row.scope.identity.runtimeId,
          ),
      ) ?? [];
    const expanded = columns >= 60 || state.queueExpanded;
    const approvalsText = `${snapshot.projection.waitingApprovals.length || ""} approvals`.trim();
    const usageText =
      state.status.usage?.label === "Usage" ? "usage" : (state.status.usage?.label ?? "");
    // The stop control sits beside the status line and takes its cells (bullet, gap, "esc interrupt").
    const stopWidth = state.status.stop ? (state.status.stop.disabled ? 1 : 16) : 0;
    // An idle, empty queue is noise in Minimal; it appears once there is anything to act on.
    const showQueue =
      snapshot.queue !== undefined &&
      (queueRows.length > 0 || snapshot.queue.paused || state.queueError.length > 0);
    const queueHeight = showQueue
      ? Math.min(
          Math.max(rows <= 14 ? 1 : 3, Math.min(Math.floor(rows / 3), rows - 14)),
          4 + (expanded ? queueRows.length * 3 : 0),
        )
      : 0;
    const queueContentRows =
      2 +
      (snapshot.queue?.paused ? 1 : 0) +
      (columns < 60 ? 1 : 0) +
      (state.queueError ? 1 : 0) +
      (queueRows.some((row) => row.state === "running") ? 1 : 0) +
      (expanded
        ? queueRows.reduce(
            (total, row) =>
              total +
              1 +
              (row.state === "queued" || row.state === "suspended" ? 1 : 0) +
              (row.state === "suspended" ? 1 : 0) +
              (snapshot.queue?.children?.filter(
                (child) =>
                  child.parent.submissionId === row.scope.submissionId &&
                  child.parent.identity.sessionId === row.scope.identity.sessionId &&
                  child.parent.identity.historyId === row.scope.identity.historyId &&
                  child.parent.identity.runtimeId === row.scope.identity.runtimeId,
              ).length ?? 0),
            0,
          )
        : 0);
    const queueScroll = state.resizeQueue(queueContentRows, queueHeight);
    const queueLine = {
      layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 },
    };
    const queueDisabled = !state.queueMutable || snapshot.connection !== "connected";
    return (
      <Stack
        {...surface(canvas)}
        className="col h-full overflow-clip"
        direction="column"
        label="Minimal session"
      >
        <Stack className="row" direction="row" gap={1}>
          <Text {...accent} text="SyPi" />
          <Text {...muted} text={bullet} />
          <Text {...muted} className="grow" text={snapshot.profile.label} />
        </Stack>
        <Text text=" " />
        {state.sidebarNotice ? <Text text={state.sidebarNotice} /> : null}
        <Stack className="col grow overflow-clip" direction="column" label="conversation">
          <Navigation
            columns={columns}
            rows={Math.max(
              0,
              rows - (rows <= 18 ? 7 : 9) - queueHeight - (state.sidebarNotice ? 1 : 0),
            )}
          />
        </Stack>
        {showQueue && snapshot.queue ? (
          <Stack
            direction="column"
            gap={0}
            style={{
              layout: { height: { kind: "cells", value: queueHeight } },
            }}
          >
            <ScrollArea
              label="queue items"
              className="col grow min-h-0 min-w-0 w-full"
              scrollbar={queueScroll}
              scrollCommandId="queue.scroll"
            >
              <Text
                style={queueLine}
                text={`Queue${snapshot.queue.paused ? " PAUSED" : ""} · ${queueRows.length} items`}
              />
              <Text
                style={queueLine}
                text={`Global capacity: 1 provider turn${snapshot.queue.mode === "single-controller" ? ` · single-controller: ${snapshot.queue.controller}` : ""}`}
              />
              {snapshot.queue.paused ? (
                <Button
                  className="rounded-none"
                  style={queueLine}
                  label="Resume queue"
                  commandId="queue.continue"
                  disabled={queueDisabled}
                />
              ) : null}
              {columns < 60 ? (
                <Button
                  className="rounded-none"
                  style={queueLine}
                  label={state.queueExpanded ? "Collapse queue" : "Expand queue"}
                  commandId="queue.expand"
                />
              ) : null}
              {state.queueError ? <Text style={queueLine} text={state.queueError} /> : null}
              {queueRows.some((row) => row.state === "running") ? (
                <Button
                  className="rounded-none"
                  style={queueLine}
                  label="Stop and continue queue"
                  commandId="workspace.stop-continue-pointer"
                  disabled={queueDisabled}
                />
              ) : null}
              {expanded
                ? queueRows.map((row, index) => {
                    const key = createHash("sha256")
                      .update(JSON.stringify(row.scope))
                      .digest("hex");
                    return (
                      <Stack key={key} direction="column" gap={0}>
                        <Text
                          style={queueLine}
                          text={`${index + 1}. ${row.state === "queued" && snapshot.queue?.paused ? "paused" : row.state} · ${row.profileId} · ${row.text.replace(/\s+/gu, " ")}`}
                        />
                        {(snapshot.queue?.children ?? [])
                          .filter(
                            (child) =>
                              child.parent.submissionId === row.scope.submissionId &&
                              child.parent.identity.sessionId === row.scope.identity.sessionId &&
                              child.parent.identity.historyId === row.scope.identity.historyId &&
                              child.parent.identity.runtimeId === row.scope.identity.runtimeId,
                          )
                          .map((child) => (
                            <Text
                              style={queueLine}
                              text={`  Child ${child.roleLabel} · ${child.lifecycle === "terminal" ? (child.outcome === "interrupted" ? "stopped" : child.outcome) : child.lifecycle}${child.retirement === "unknown" ? " · retirement unknown" : ""} · handoff ${child.handoff ?? "none"}`}
                            />
                          ))}
                        {row.state === "queued" || row.state === "suspended" ? (
                          <Button
                            className="rounded-none"
                            style={queueLine}
                            label={`Remove ${index + 1}`}
                            commandId={`queue.remove.${key}`}
                            disabled={queueDisabled}
                          />
                        ) : null}
                        {row.state === "suspended" ? (
                          <Button
                            className="rounded-none"
                            style={queueLine}
                            label={`Resume ${index + 1}`}
                            commandId={`queue.resume.${key}`}
                            disabled={queueDisabled}
                          />
                        ) : null}
                      </Stack>
                    );
                  })
                : null}
            </ScrollArea>
          </Stack>
        ) : null}
        <Divider columns={columns} label="composer rule" {...ink(roleColor)} />
        <Stack direction="row" gap={1} className="row" label="message composer">
          <Text {...accent} text={displayAppearanceText("›", palette.textDisplay)} />
          <Stack direction="column" gap={0} className="col grow w-full min-w-0">
            <Composer />
            {state.composerMessage === undefined ? null : (
              <Text
                {...ink(palette.coral)}
                text={displayAppearanceText(state.composerMessage, palette.textDisplay)}
              />
            )}
          </Stack>
        </Stack>
        {state.status.usage ? (
          <OwnedAction
            commandId={state.status.usage.commandId}
            onAction={state.status.usage.action}
          />
        ) : null}
        <Stack className="row" direction="row" gap={state.status.stop?.disabled === false ? 1 : 0}>
          <Stack className="row grow min-w-0" direction="row">
            <StatusLine
              columns={columns - stopWidth}
              ascii={palette.textDisplay === "ascii"}
              left={[
                columns < 50 ? null : "SyPi",
                state.status.model ?? snapshot.profile.label,
                snapshot.connection === "connected" ? null : snapshot.connection,
                {
                  // A node cannot be measured, so the width is the label's; the percentage outranks every other segment.
                  content: (
                    <Button
                      key="context"
                      id={contextDetailsInvoker}
                      label="Runtime context details"
                      commandId="session.context.details"
                      variant="ghost"
                      {...STATUS_BUTTON}
                    >
                      {state.status.context ?? "context"}
                    </Button>
                  ),
                  priority: 10,
                  width: (state.status.context ?? "context").length,
                  minWidth: 11,
                },
              ]}
              right={[
                state.status.approvals || snapshot.projection.waitingApprovals.length > 0
                  ? {
                      content: (
                        <Button
                          key="approvals"
                          label="Approvals"
                          commandId="workspace.approvals"
                          variant="ghost"
                          {...STATUS_BUTTON}
                        >
                          {approvalsText}
                        </Button>
                      ),
                      width: approvalsText.length,
                    }
                  : null,
                state.status.usage
                  ? {
                      content: (
                        <Button
                          key="usage"
                          id={state.status.usage.id}
                          label={state.status.usage.label}
                          commandId={state.status.usage.commandId}
                          disabled={state.status.usage.disabled}
                          variant="ghost"
                          {...STATUS_BUTTON}
                        >
                          {usageText}
                        </Button>
                      ),
                      width: usageText.length,
                    }
                  : null,
                state.status.originals
                  ? {
                      content: (
                        <Stack
                          key="originals"
                          className="row shrink-0"
                          direction="row"
                          style={{
                            layout: { width: { kind: "cells", value: "Originals".length } },
                          }}
                        >
                          <state.status.originals.Component />
                        </Stack>
                      ),
                      width: "Originals".length,
                    }
                  : null,
              ]}
            />
          </Stack>
          {state.status.stop ? (
            <>
              {state.status.stop.disabled ? null : <Text {...muted} text={bullet} />}
              <Button
                id={state.status.stop.id}
                label="Stop"
                commandId="workspace.stop"
                disabled={state.status.stop.disabled}
                variant="ghost"
                {...STATUS_BUTTON}
              >
                {state.status.stop.disabled ? " " : "esc interrupt"}
              </Button>
            </>
          ) : null}
        </Stack>
        <Dialog
          open={state.contextDetailsOpen}
          label="Runtime context details"
          title="Runtime context details"
          columns={columns}
          invokerId={contextDetailsInvoker}
          closeCommandId="session.context.close"
          closeOnEscape={true}
        >
          <Panel
            {...surface(palette.raised)}
            className={
              columns >= (palette.spacing === "comfortable" ? 68 : 60)
                ? "col gap-1 p-1 rounded-lg bg-raised border-border"
                : columns <= 40
                  ? "col px-1 rounded-lg bg-raised border-border"
                  : "col p-1 rounded-lg bg-raised border-border"
            }
            label="runtime context"
          >
            <Text {...muted} text="profile" />
            <Text text={snapshot.profile.label} />
            <Text {...muted} text={state.profileId} />
            <Text {...muted} text="active run" />
            <Text text={state.runId} />
            <Text {...muted} text="generation" />
            <Text text={state.generation} />
          </Panel>
          <Button label="Close runtime context details" commandId="session.context.close" />
        </Dialog>
      </Stack>
    );
  };
}

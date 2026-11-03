/** @jsxImportSource @sytui/react */
import { Button, Dialog, Panel, ScrollArea, Stack, Text } from "@sytui/react";
import { createHash } from "node:crypto";
import type { ScrollBarModel } from "sytui/ui";
import type { ComponentType, ReactElement } from "react";
import type { UIViewport } from "sytui";
import {
  appearanceTextColor,
  displayAppearanceText,
  type PresentationPalette,
} from "../presentation/select.ts";
import type { RuntimeClientSnapshot } from "./shell.tsx";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";

export interface MinimalShellState {
  readonly snapshot: RuntimeClientSnapshot;
  readonly palette: PresentationPalette;
  readonly applyPalette: boolean;
  readonly sidebarNotice: string | undefined;
  readonly composerMessage: string | undefined;
  readonly contextDetailsOpen: boolean;
  readonly profileId: string;
  readonly runId: string;
  readonly generation: string;
  readonly queueExpanded: boolean;
  readonly queueError: string;
  readonly queueMutable: boolean;
  readonly resizeQueue: (contentRows: number, height: number) => ScrollBarModel;
}

export function createMinimalShell(
  read: () => MinimalShellState,
  Composer: ComponentType,
  Navigation: ComponentType<{ readonly columns: number; readonly rows: number }>,
  contextDetailsInvoker: string,
) {
  /** Reads the shell's state on every render; the caller re-renders it when that state changes. */
  return function MinimalShell({ viewport }: { readonly viewport: UIViewport }): ReactElement {
    const { columns, rows } = viewport;
    const state = read();
    const { snapshot, palette, applyPalette } = state;
    const surface = (background: string) =>
      applyPalette
        ? {
            style: {
              paint: {
                background,
                foreground: appearanceTextColor(palette.mist, background, palette.contrast),
                border: palette.border,
              },
            },
          }
        : {};
    const muted = applyPalette
      ? {
          style: {
            paint: {
              foreground: appearanceTextColor(palette.muted, palette.raised, palette.contrast),
            },
          },
        }
      : { className: "fg-muted", tone: "muted" as const };
    const accent = applyPalette
      ? {
          className: "bold",
          style: {
            paint: {
              foreground: appearanceTextColor(palette.coral, palette.canvas, palette.contrast),
            },
          },
        }
      : { className: "fg-accent bold", tone: "accent" as const };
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
    const queueLine = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };
    const queueDisabled = !state.queueMutable || snapshot.connection !== "connected";
    return (
      <Stack
        {...surface(palette.canvas)}
        className="col h-full overflow-clip"
        direction="column"
        label="Minimal session"
      >
        <Stack className="row" direction="row" gap={1}>
          <Text {...accent} text="SyPi" />
          <Text
            {...muted}
            className="grow fg-muted"
            text={displayAppearanceText(
              `· ${snapshot.profile.label} · ${snapshot.connection}${snapshot.projection.waitingApprovals.length ? ` · ${snapshot.projection.waitingApprovals.length} approvals` : ""}`,
              palette.textDisplay,
            )}
          />
          <Button
            id={contextDetailsInvoker}
            label="Runtime context details"
            commandId="session.context.details"
            {...ONE_ROW_BUTTON}
          >
            context
          </Button>
        </Stack>
        {state.sidebarNotice ? <Text text={state.sidebarNotice} /> : null}
        <Panel {...surface(palette.canvas)} className="col grow overflow-clip" label="conversation">
          <Navigation
            columns={columns}
            rows={Math.max(
              0,
              rows - (rows <= 18 ? 7 : 10) - queueHeight - (state.sidebarNotice ? 1 : 0),
            )}
          />
        </Panel>
        {showQueue && snapshot.queue ? (
          <Stack
            direction="column"
            gap={0}
            style={{ layout: { height: { kind: "cells", value: queueHeight } } }}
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
        <Text {...accent} text={"─".repeat(Math.max(0, columns))} />
        <Panel
          {...surface(palette.surface)}
          className="col gap-1 rounded-md bg-surface border-border"
          label="message composer"
        >
          <Composer />
          {state.composerMessage === undefined ? null : (
            <Text
              {...(applyPalette
                ? {
                    style: {
                      paint: {
                        foreground: appearanceTextColor(
                          palette.coral,
                          palette.raised,
                          palette.contrast,
                        ),
                      },
                    },
                  }
                : { tone: "muted" as const })}
              text={displayAppearanceText(state.composerMessage, palette.textDisplay)}
            />
          )}
        </Panel>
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

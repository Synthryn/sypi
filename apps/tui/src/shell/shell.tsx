/** @jsxImportSource sytui */

import { createAppSource, createControllerSource } from "sytui";
import { randomUUID } from "node:crypto";
import {
  AgentStream,
  AppShell,
  Composer,
  Panel,
  Stack,
  StatusBar,
  Text,
  TextInputController,
  cx,
  type AgentStreamProps,
} from "sytui/ui";
import type { EventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import { FULL_PALETTE } from "../presentation/full.tsx";
import {
  appearanceTextColor,
  displayAppearanceText,
  type PresentationPalette,
} from "../presentation/select.ts";

export type RuntimeTranscriptEntry = NonNullable<AgentStreamProps["entries"]>[number];

export interface RuntimeClientSnapshot {
  readonly connection: "connected" | "disconnected";
  readonly profile: { readonly id: string; readonly label: string };
  readonly projection: EventProjection;
  readonly transcript: readonly RuntimeTranscriptEntry[];
}

export interface RuntimeClientAdmissionUncertain {
  readonly status: "reconciliation-required";
  readonly sequenceId: string;
}

export type RuntimeClientPeer = (
  frame: Uint8Array,
) => Promise<void | RuntimeClientAdmissionUncertain>;

function sameExecution(left: ExecutionIdentity | null, right: ExecutionIdentity | null): boolean {
  return left === null
    ? right === null
    : right !== null &&
        left.profileId === right.profileId &&
        left.runId === right.runId &&
        left.generation === right.generation &&
        left.configRevision === right.configRevision;
}

function activeExecution(projection: EventProjection): ExecutionIdentity | null {
  if (projection.runtime !== "active") return null;
  return (
    projection.submissions
      .toReversed()
      .find(
        ({ disposition, execution, terminal }) =>
          disposition === "started" &&
          execution !== null &&
          terminal === null &&
          !projection.completedStreams.some((completed) => sameExecution(execution, completed)),
      )?.execution ?? null
  );
}

export function createRuntimeClientShell(
  initial: RuntimeClientSnapshot,
  sendFrame: RuntimeClientPeer,
  fullBranding = false,
  getPalette: () => PresentationPalette | undefined = () => undefined,
) {
  const draft = new TextInputController({ multiline: true, maxLength: 4_096 });
  let snapshot = initial;
  let contextRevision = 0;
  let sequence = 0;
  let sendError = false;
  let pendingAdmission:
    | { readonly sequenceId: string; readonly frame: Uint8Array; readonly text: string }
    | undefined;

  const appSource = createAppSource({
    initialState: null,
    render: (_state, context) => {
      const current = snapshot;
      const selectedPalette = getPalette();
      const palette = selectedPalette ?? FULL_PALETTE;
      const applyPalette = fullBranding || selectedPalette !== undefined;
      const spacing = palette.spacing;
      const gap = spacing === "compact" ? 0 : spacing === "comfortable" ? 2 : 1;
      const textProps = (
        foreground: string,
        fallbackClassName: string | undefined,
        fallbackTone: "default" | "muted" | "accent" | undefined,
        fullClassName?: string,
      ) => {
        const visibleForeground = appearanceTextColor(foreground, palette.raised, palette.contrast);
        if (applyPalette) {
          const className =
            fullClassName ?? (fallbackClassName?.includes("bold") ? "bold" : undefined);
          return {
            style: { paint: { foreground: visibleForeground } },
            ...(className === undefined ? {} : { className }),
          };
        }
        return {
          ...(fallbackClassName === undefined ? {} : { className: fallbackClassName }),
          ...(fallbackTone === undefined ? {} : { tone: fallbackTone }),
        };
      };
      const fullSurfaceStyle = (background: string) =>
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
      const columns = context?.viewport.columns ?? 80;
      const rows = context?.viewport.rows ?? 24;
      const sidebarVisible = columns >= (spacing === "comfortable" ? 68 : 60);
      const compact = columns < 40 || spacing === "compact";
      const contentColumns = sidebarVisible ? columns - 20 : columns;
      const execution = activeExecution(current.projection);
      const canSubmit =
        pendingAdmission === undefined &&
        current.connection === "connected" &&
        execution !== null &&
        current.profile.id === execution.profileId;
      const pending = current.projection.waitingApprovals;
      const firstPending = pending[0];
      const infoPanelClass = sidebarVisible
        ? cx("col", "gap-1", "p-1", "bg-raised", "border-border")
        : columns <= 40
          ? cx("col", "px-1", "bg-raised", "border-border")
          : cx("col", "p-1", "bg-raised", "border-border");
      const composerMessage =
        pendingAdmission !== undefined
          ? "Admission uncertain · reconcile"
          : current.connection === "disconnected"
            ? "Disconnected · draft kept"
            : execution === null
              ? "No active run"
              : current.profile.id !== execution.profileId
                ? "Select the active run profile to send"
                : sendError
                  ? "Send failed · draft kept"
                  : undefined;
      const displayedComposerMessage =
        composerMessage === undefined
          ? undefined
          : displayAppearanceText(composerMessage, palette.textDisplay);

      const runtimePanel = (
        <Panel
          {...fullSurfaceStyle(palette.raised)}
          className={infoPanelClass}
          label="runtime context"
        >
          <Text {...textProps(palette.muted, "fg-muted", "muted")} text="profile" />
          <Text
            {...textProps(palette.indigo, "fg-accent bold", "accent", "bold")}
            text={current.profile.label}
          />
          <Text {...textProps(palette.muted, "fg-muted", "muted")} text={current.profile.id} />
          <Text {...textProps(palette.muted, "fg-muted", "muted")} text="active run" />
          <Text
            {...textProps(palette.mist, undefined, execution ? "default" : "muted")}
            text={execution?.runId ?? "none"}
          />
          <Text {...textProps(palette.muted, "fg-muted", "muted")} text="generation" />
          <Text
            {...textProps(palette.mist, undefined, execution ? "default" : "muted")}
            text={execution?.generation ?? "none"}
          />
        </Panel>
      );
      const approvalsPanel = (
        <Panel {...fullSurfaceStyle(palette.raised)} className={infoPanelClass} label="approvals">
          <Text
            {...textProps(
              pending.length === 0 ? palette.muted : palette.indigo,
              undefined,
              pending.length === 0 ? "muted" : "accent",
            )}
            text={pending.length === 0 ? "No pending approvals" : `${pending.length} pending`}
          />
          {firstPending ? (
            <Text
              {...textProps(palette.indigo, undefined, "accent")}
              text={
                columns <= 40
                  ? firstPending.approvalId
                  : displayAppearanceText(
                      `${firstPending.approvalId} · ${firstPending.execution.runId}`,
                      palette.textDisplay,
                    )
              }
            />
          ) : null}
          {firstPending && columns <= 40 ? (
            <Text
              {...textProps(palette.indigo, undefined, "accent")}
              text={`run ${firstPending.execution.runId}`}
            />
          ) : null}
          {pending.length > 1 ? (
            <Text
              {...textProps(palette.muted, undefined, "muted")}
              text={`+${pending.length - 1} more`}
            />
          ) : null}
          <Text {...textProps(palette.muted, "fg-muted", "muted")} text="Info only" />
        </Panel>
      );

      return (
        <AppShell
          {...(applyPalette
            ? {
                style: {
                  paint: {
                    background: palette.canvas,
                    foreground: appearanceTextColor(palette.mist, palette.canvas, palette.contrast),
                  },
                },
              }
            : {})}
          className={cx("col", gap === 0 ? undefined : `gap-${gap}`, "bg-canvas")}
          columns={columns}
          rows={rows}
          label="SyPi runtime client"
          navbar={
            <Stack
              {...fullSurfaceStyle(palette.raised)}
              className={cx("row", "gap-1", "bg-raised")}
              direction="row"
              gap={1}
            >
              <Text
                {...textProps(palette.indigo, "fg-accent bold", "accent", "bold")}
                text="SyPi"
              />
              {columns > 20 ? (
                <Text {...textProps(palette.muted, "fg-muted", "muted")} text="runtime session" />
              ) : null}
            </Stack>
          }
          navbarLabel="runtime client header"
          {...(sidebarVisible
            ? {
                sidebar: (
                  <Stack
                    {...fullSurfaceStyle(palette.surface)}
                    className={cx("col", "gap-1", "bg-surface")}
                    direction="column"
                    gap={1}
                  >
                    {runtimePanel}
                    {approvalsPanel}
                  </Stack>
                ),
              }
            : {})}
          sidebarLabel="session details"
          sidebarOpen={sidebarVisible}
          sidebarWidth={20}
          sidebarNarrowMode="drawer"
          contentLabel="runtime session content"
          statusBar={
            <StatusBar
              {...(applyPalette
                ? {
                    style: { paint: { background: palette.surface } },
                    partStyles: {
                      item: {
                        style: {
                          paint: {
                            foreground: appearanceTextColor(
                              palette.muted,
                              palette.surface,
                              palette.contrast,
                            ),
                          },
                        },
                      },
                      value: {
                        style: {
                          paint: {
                            foreground: appearanceTextColor(
                              palette.mist,
                              palette.surface,
                              palette.contrast,
                            ),
                          },
                        },
                      },
                    },
                  }
                : {})}
              columns={columns}
              label="runtime status"
              items={[
                {
                  id: "connection",
                  label: "runtime",
                  value: current.connection,
                  ...(!applyPalette
                    ? { tone: current.connection === "connected" ? "success" : "danger" }
                    : {}),
                  required: true,
                },
                {
                  id: "profile",
                  label: "profile",
                  value: current.profile.label,
                  ...(!applyPalette ? { tone: "accent" as const } : {}),
                },
                {
                  id: "run",
                  label: "run",
                  value: execution?.runId ?? "none",
                  ...(!applyPalette ? { tone: "muted" as const } : {}),
                },
              ]}
            />
          }
          statusBarLabel="session status"
        >
          <Stack
            className={cx("col", gap === 0 ? undefined : `gap-${gap}`, "h-full", "overflow-clip")}
            direction="column"
            gap={gap}
          >
            {!sidebarVisible ? (
              <Stack className={cx("col", "gap-1")} direction="column" gap={1}>
                {runtimePanel}
                {approvalsPanel}
              </Stack>
            ) : null}
            <Panel
              {...fullSurfaceStyle(palette.surface)}
              className={cx(
                "col",
                "gap-1",
                "py-1",
                "bg-surface",
                "border-border",
                "grow",
                "overflow-clip",
              )}
              label="conversation"
            >
              <AgentStream
                columns={contentColumns}
                entries={current.transcript}
                {...(compact
                  ? {
                      maxMaterialized: 1,
                      offset: Math.max(0, current.transcript.length - 1),
                      followTail: false,
                    }
                  : {})}
                label="runtime transcript"
                emptyLabel="No runtime messages yet"
              />
            </Panel>
            <Panel
              {...fullSurfaceStyle(palette.surface)}
              className={cx("col", "gap-1", "py-1", "bg-surface", "border-border")}
              label="message composer"
            >
              <Composer
                {...(applyPalette
                  ? {
                      style: { paint: { background: palette.surface } },
                      partStyles: {
                        actions: {
                          style: {
                            paint: {
                              background: palette.surface,
                              foreground: appearanceTextColor(
                                palette.mist,
                                palette.surface,
                                palette.contrast,
                              ),
                            },
                          },
                        },
                        submit: {
                          style: {
                            paint: {
                              background: palette.coral,
                              foreground: appearanceTextColor(
                                palette.actionForeground,
                                palette.coral,
                                palette.contrast,
                              ),
                            },
                          },
                        },
                        status: {
                          style: {
                            paint: {
                              foreground: appearanceTextColor(
                                palette.coral,
                                palette.surface,
                                palette.contrast,
                              ),
                            },
                          },
                        },
                      },
                    }
                  : {})}
                columns={contentColumns}
                controller={draft}
                disabled={!canSubmit}
                label="Message"
                placeholder="Message this run"
                status={sendError || pendingAdmission ? "error" : "idle"}
                {...(displayedComposerMessage === undefined
                  ? {}
                  : { statusMessage: displayedComposerMessage })}
                submitCommandId="message.submit"
                submitLabel="send"
              />
            </Panel>
          </Stack>
        </AppShell>
      );
    },
  });
  const source = createControllerSource({ controllers: { draft }, source: appSource });

  const submit = (): void => {
    if (pendingAdmission !== undefined) return;
    const captured = snapshot;
    const execution = activeExecution(captured.projection);
    const text = draft.snapshot.value;
    if (
      captured.connection !== "connected" ||
      !execution ||
      captured.profile.id !== execution.profileId ||
      text.trim().length === 0
    ) {
      return;
    }

    const requestId = `sypi-${++sequence}`;
    const submissionId = randomUUID();
    const contextAtSubmit = contextRevision;
    const frame = encodeRpcRequest("client.session.submit", requestId, {
      sequenceId: submissionId,
      payload: { text },
      execution: {
        profileId: execution.profileId,
        runId: execution.runId,
        generation: execution.generation,
        configRevision: execution.configRevision,
      },
    });
    sendError = false;
    source.invalidate();
    void sendFrame(frame).then(
      (acknowledgment) => {
        if (acknowledgment !== undefined) {
          if (
            acknowledgment.status === "reconciliation-required" &&
            acknowledgment.sequenceId === submissionId
          ) {
            pendingAdmission = Object.freeze({
              sequenceId: submissionId,
              frame: frame.slice(),
              text,
            });
            sendError = false;
          } else {
            sendError = true;
          }
          source.invalidate();
          return null;
        }

        const latestExecution = activeExecution(snapshot.projection);
        if (
          contextRevision === contextAtSubmit &&
          snapshot.connection === "connected" &&
          snapshot.profile.id === execution.profileId &&
          sameExecution(latestExecution, execution) &&
          draft.snapshot.value === text
        ) {
          draft.setValue("");
        }
        return null;
      },
      () => {
        sendError = true;
        source.invalidate();
        return null;
      },
    );
  };

  return {
    draft,
    source,
    submit,
    updateSnapshot(next: RuntimeClientSnapshot): void {
      if (
        snapshot.connection !== next.connection ||
        snapshot.profile.id !== next.profile.id ||
        !sameExecution(activeExecution(snapshot.projection), activeExecution(next.projection))
      ) {
        contextRevision++;
      }
      snapshot = next;
      sendError = false;
      source.invalidate();
    },
    dispose(): void {
      source.dispose();
      draft.dispose();
    },
  };
}

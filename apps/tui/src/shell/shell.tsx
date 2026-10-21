/** @jsxImportSource sytui */

import { resolveViewportTree } from "@sytui/jsx";
import { createAppSource, createControllerSource } from "sytui";
import { randomUUID } from "node:crypto";
import {
  AppShell,
  Button,
  Dialog,
  Panel,
  Stack,
  StatusBar,
  Text,
  TextInputController,
  cx,
  type AgentStreamProps,
  type TextProps,
  type PanelProps,
} from "sytui/ui";
import type { EventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import type { PrivateSavedSidebarRead } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { selectSidebarModules } from "./sidebar-layout.ts";
import { allocateNodeId } from "../presentation/node-id.ts";
import { createMultilineComposer, type MultilineComposerOptions } from "../composer/composer.tsx";
import { createTranscriptNavigation } from "../transcript/navigation.tsx";
import { FULL_PALETTE } from "../presentation/full.tsx";
import {
  appearanceTextColor,
  displayAppearanceText,
  type PresentationPalette,
} from "../presentation/select.ts";

export type RuntimeTranscriptEntry =
  | NonNullable<AgentStreamProps["entries"]>[number]
  | {
      readonly id: string;
      readonly kind: "user";
      readonly status: "completed";
      readonly title?: string;
      readonly content: string;
    };

export interface RuntimeClientSnapshot {
  readonly connection: "connected" | "disconnected";
  readonly profile: { readonly id: string; readonly label: string };
  readonly projection: EventProjection;
  readonly transcript: readonly RuntimeTranscriptEntry[];
  readonly selectionRevision?: string;
}

/** The runtime accepted this exact submitted text for the captured profile and session. */
export interface RuntimeUserAdmission {
  readonly submissionId: string;
  readonly text: string;
  readonly profileId: string;
  readonly identity: EventProjection["identity"];
}

export interface RuntimeClientAdmissionUncertain {
  readonly status: "reconciliation-required";
  readonly sequenceId: string;
}

export type RuntimeClientPeer = (frame: Uint8Array) => Promise<
  | void
  | RuntimeClientAdmissionUncertain
  | {
      readonly status: "admitted";
      readonly sequenceId: string;
    }
>;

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

/** Raw UUIDs are noise in narrow panels; other identifiers stay verbatim. */
function shortId(id: string): string {
  return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu.test(id)
    ? id.slice(0, 8)
    : id;
}

export function createRuntimeClientShell(
  initial: RuntimeClientSnapshot,
  sendFrame: RuntimeClientPeer,
  fullBranding = false,
  getPalette: () => PresentationPalette | undefined = () => undefined,
  presentation: "full" | "minimal" = "full",
  submitKey?: MultilineComposerOptions["submitKey"],
  getSavedSidebar?: () => PrivateSavedSidebarRead | undefined,
  onUserAdmitted?: (admitted: RuntimeUserAdmission) => void,
  getSelectionRevision?: () => string | undefined,
) {
  const draft = new TextInputController({ multiline: true, maxLength: 4_096 });
  let draftContentRevision = 0;
  let lastDraftValue = draft.snapshot.value;
  const unsubscribeDraftEdits = draft.subscribe((next) => {
    if (next.value !== lastDraftValue) {
      lastDraftValue = next.value;
      draftContentRevision++;
    }
  });
  let snapshot = initial;
  const transcript = createTranscriptNavigation(initial);
  let contextRevision = 0;
  let sequence = 0;
  let sendError = false;
  let sending = false;
  let disposed = false;
  let contextDetailsOpen = false;
  const contextDetailsInvoker = allocateNodeId();
  let admissionObserved = false;
  let observeAdmission: ((next: RuntimeClientSnapshot) => void) | undefined;
  let pendingAdmission:
    | { readonly sequenceId: string; readonly frame: Uint8Array; readonly text: string }
    | undefined;
  const composer = createMultilineComposer({
    controller: draft,
    height: 3,
    ...(submitKey === undefined ? {} : { submitKey }),
    submit: () => submit(),
    getState: () => {
      const selectedPalette = getPalette();
      const palette = selectedPalette ?? FULL_PALETTE;
      const execution = activeExecution(snapshot.projection);
      return {
        disabled:
          sending ||
          pendingAdmission !== undefined ||
          snapshot.connection !== "connected" ||
          execution === null ||
          snapshot.profile.id !== execution.profileId,
        status: sendError ? "error" : "idle",
        ...(fullBranding || selectedPalette !== undefined
          ? {
              submitColors: {
                background: palette.coral,
                foreground: appearanceTextColor(
                  palette.actionForeground,
                  palette.coral,
                  palette.contrast,
                ),
              },
            }
          : {}),
      };
    },
  });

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
      ): Pick<TextProps, "style" | "className" | "tone"> => {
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
      const fullSurfaceStyle = (background: string): Pick<PanelProps, "style"> =>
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
      const savedSidebar = getSavedSidebar?.();
      const sidebarState = savedSidebar?.state;
      const runtimeModule =
        !getSavedSidebar || sidebarState?.status === "ready"
          ? selectSidebarModules(
              sidebarState?.status === "ready" ? sidebarState.value?.modules : undefined,
            )[0]
          : undefined;
      const sidebarNotice =
        getSavedSidebar && sidebarState?.status !== "ready"
          ? `Saved sidebar unavailable${sidebarState ? ` · ${sidebarState.reason}` : " · refresh required"}`
          : undefined;
      // Markdown wraps at the resolved viewport, not its container, so resolve it at the column width.
      const fitTranscript = (width: number, height: number) =>
        resolveViewportTree(transcript.view(width, height), {
          viewport: { columns: width, rows: Math.max(1, height) },
        });
      const sidebarVisible = columns >= (spacing === "comfortable" ? 68 : 60);
      const contentColumns = sidebarVisible ? columns - 20 : columns;
      const execution = activeExecution(current.projection);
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
          : sending && !admissionObserved
            ? "Sending message"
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
          <Text
            {...textProps(palette.muted, "fg-muted", "muted")}
            text={shortId(current.profile.id)}
          />
          <Text {...textProps(palette.muted, "fg-muted", "muted")} text="active run" />
          <Text
            {...textProps(palette.mist, undefined, execution ? "default" : "muted")}
            text={execution ? shortId(execution.runId) : "none"}
          />
          <Text {...textProps(palette.muted, "fg-muted", "muted")} text="generation" />
          <Text
            {...textProps(palette.mist, undefined, execution ? "default" : "muted")}
            text={execution ? shortId(execution.generation) : "none"}
          />
        </Panel>
      );
      const detailsButton = (
        <Button
          id={contextDetailsInvoker}
          label="Runtime context details"
          commandId="session.context.details"
          style={{ layout: { height: { kind: "cells", value: 1 }, padding: 0 } }}
        />
      );
      const contextModule = runtimeModule?.effectiveVisible ? (
        runtimeModule.preference.expanded && !contextDetailsOpen ? (
          runtimePanel
        ) : (
          <Panel label="Runtime context">{detailsButton}</Panel>
        )
      ) : null;
      const detailsDialog = (
        <Dialog
          open={contextDetailsOpen}
          label="Runtime context details"
          title="Runtime context details"
          columns={columns}
          invokerId={contextDetailsInvoker}
          closeCommandId="session.context.close"
          closeOnEscape={true}
        >
          {runtimePanel}
          <Button label="Close runtime context details" commandId="session.context.close" />
        </Dialog>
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

      if (presentation === "minimal") {
        return (
          <Stack
            {...fullSurfaceStyle(palette.canvas)}
            className="col h-full overflow-clip"
            direction="column"
            label="Minimal session"
          >
            <Text
              {...textProps(palette.muted, "fg-muted", "muted")}
              text={displayAppearanceText(
                `${current.connection} · ${current.profile.label}${pending.length ? ` · ${pending.length} approvals` : ""}`,
                palette.textDisplay,
              )}
            />
            {sidebarNotice ? <Text text={sidebarNotice} /> : null}
            {detailsButton}
            <Panel
              {...fullSurfaceStyle(palette.canvas)}
              className="col grow overflow-clip"
              label="conversation"
            >
              {fitTranscript(columns, Math.max(0, rows - 10 - (sidebarNotice ? 1 : 0)))}
            </Panel>
            <Panel
              {...fullSurfaceStyle(palette.surface)}
              className="col gap-1 bg-surface border-border"
              label="message composer"
            >
              {composer.source.render(composer.source.getSnapshot(), context)}
              {displayedComposerMessage === undefined ? null : (
                <Text
                  {...textProps(palette.coral, undefined, "muted")}
                  text={displayedComposerMessage}
                />
              )}
            </Panel>
            {detailsDialog}
          </Stack>
        );
      }

      const compactContent = !sidebarVisible && rows < 28;
      const compactLineStyle = { layout: { height: { kind: "cells" as const, value: 1 } } };
      // Reserve two shell rows, three information rows, and eight ordinary composer rows.
      const transcriptRows = compactContent
        ? Math.max(0, rows - 2 - 3 - 8)
        : Math.max(0, rows - (sidebarVisible ? 10 : 20));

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
          className={cx(
            "col",
            compactContent || gap === 0 ? undefined : `gap-${gap}`,
            "h-full",
            "bg-canvas",
          )}
          columns={columns}
          rows={rows}
          label="SyPi runtime client"
          sidebarLabel="session details"
          sidebarOpen={false}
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
                  value: execution ? shortId(execution.runId) : "none",
                  ...(!applyPalette ? { tone: "muted" as const } : {}),
                },
              ]}
            />
          }
          statusBarLabel="session status"
        >
          <Stack direction="row" className="row grow h-full overflow-clip">
            {sidebarVisible && runtimeModule?.preference.side !== "right" ? (
              <Stack direction="column" style={{ layout: { width: { kind: "cells", value: 20 } } }}>
                {contextModule}
                {approvalsPanel}
              </Stack>
            ) : null}
            <Stack
              className={cx(
                "col",
                "grow",
                compactContent || gap === 0 ? undefined : `gap-${gap}`,
                "h-full",
                "overflow-clip",
              )}
              direction="column"
              gap={compactContent ? 0 : gap}
            >
              {sidebarNotice ? <Text text={sidebarNotice} /> : null}
              {compactContent ? (
                <Stack {...fullSurfaceStyle(palette.raised)} direction="column" gap={0}>
                  {detailsButton}
                  <Panel label="approvals">
                    <Text
                      style={compactLineStyle}
                      text={displayAppearanceText(
                        pending.length === 0
                          ? "No pending approvals · Info only"
                          : `${pending.length} pending · ${firstPending?.approvalId ?? "unknown"} · run ${firstPending?.execution.runId ?? "unknown"}${pending.length > 1 ? ` · +${pending.length - 1} more` : ""} · Info only`,
                        palette.textDisplay,
                      )}
                    />
                  </Panel>
                </Stack>
              ) : !sidebarVisible ? (
                <Stack className={cx("col", "gap-1")} direction="column" gap={1}>
                  {detailsButton}
                  {approvalsPanel}
                </Stack>
              ) : null}
              <Panel
                {...fullSurfaceStyle(palette.surface)}
                className={cx(
                  "col",
                  compactContent ? undefined : "gap-1",
                  compactContent ? undefined : "py-1",
                  "bg-surface",
                  "border-border",
                  "grow",
                  "overflow-clip",
                )}
                label="conversation"
              >
                {fitTranscript(contentColumns, transcriptRows)}
              </Panel>
              <Panel
                {...fullSurfaceStyle(palette.surface)}
                className={cx(
                  "col",
                  compactContent ? undefined : "gap-1",
                  compactContent ? undefined : "py-1",
                  "bg-surface",
                  "border-border",
                )}
                label="message composer"
              >
                {composer.source.render(composer.source.getSnapshot(), context)}
                {displayedComposerMessage === undefined ? null : (
                  <Text
                    {...textProps(palette.coral, undefined, "muted")}
                    text={displayedComposerMessage}
                  />
                )}
              </Panel>
            </Stack>
            {sidebarVisible && runtimeModule?.preference.side === "right" ? (
              <Stack direction="column" style={{ layout: { width: { kind: "cells", value: 20 } } }}>
                {contextModule}
                {approvalsPanel}
              </Stack>
            ) : null}
          </Stack>
          {detailsDialog}
        </AppShell>
      );
    },
  });
  const source = createControllerSource({ controllers: { draft }, source: appSource });
  const unsubscribeTranscript = transcript.source.subscribe(() => source.invalidate());
  const unsubscribeComposer = composer.source.subscribe(() => source.invalidate());

  const submit = (): void => {
    if (disposed || sending || pendingAdmission !== undefined) return;
    const captured = snapshot;
    const execution = activeExecution(captured.projection);
    const text = draft.snapshot.value;
    const selectionRevision = getSelectionRevision?.() ?? captured.selectionRevision;
    if (
      captured.connection !== "connected" ||
      !execution ||
      !selectionRevision ||
      captured.profile.id !== execution.profileId ||
      text.trim().length === 0
    ) {
      return;
    }

    const requestId = `sypi-${++sequence}`;
    const submissionId = randomUUID();
    const contextAtSubmit = contextRevision;
    const draftRevisionAtSubmit = draftContentRevision;
    const frame = encodeRpcRequest("client.session.submit", requestId, {
      sequenceId: submissionId,
      payload: { text },
      selectionRevision,
    });
    admissionObserved = false;
    observeAdmission = (next) => {
      if (
        admissionObserved ||
        contextRevision !== contextAtSubmit ||
        next.connection !== "connected" ||
        next.profile.id !== captured.profile.id ||
        next.projection.identity.runtimeId !== captured.projection.identity.runtimeId ||
        next.projection.identity.historyId !== captured.projection.identity.historyId ||
        next.projection.identity.sessionId !== captured.projection.identity.sessionId
      )
        return;
      const accepted = next.projection.submissions.find(
        (submission) =>
          submission.submissionId === submissionId &&
          (submission.disposition === "started" || submission.disposition === "queued") &&
          submission.execution !== null &&
          submission.execution.profileId === execution.profileId,
      );
      if (!accepted) return;
      // Admission allocates its own execution; the trusted history and submission key bind it to this request.
      admissionObserved = true;
      // Deferred so the client can extend its transcript outside this snapshot notification.
      queueMicrotask(() => {
        if (!disposed)
          onUserAdmitted?.({
            submissionId,
            text,
            profileId: captured.profile.id,
            identity: captured.projection.identity,
          });
      });
      if (pendingAdmission?.sequenceId === submissionId) pendingAdmission = undefined;
      if (draftContentRevision === draftRevisionAtSubmit && draft.snapshot.value === text) {
        draft.setValue("");
      }
      sendError = false;
    };
    sendError = false;
    sending = true;
    composer.update();
    source.invalidate();
    let response: ReturnType<RuntimeClientPeer>;
    try {
      response = sendFrame(frame);
    } catch {
      sending = false;
      sendError = true;
      composer.update();
      source.invalidate();
      return;
    }
    void response.then(
      (acknowledgment) => {
        if (disposed) return null;
        sending = false;
        composer.update();
        if (admissionObserved) {
          sendError = false;
          source.invalidate();
          return null;
        }
        if (acknowledgment !== undefined) {
          if (acknowledgment.status === "admitted" && acknowledgment.sequenceId === submissionId) {
            admissionObserved = true;
            if (
              contextRevision === contextAtSubmit &&
              draftContentRevision === draftRevisionAtSubmit &&
              draft.snapshot.value === text
            )
              draft.setValue("");
            onUserAdmitted?.({
              submissionId,
              text,
              profileId: captured.profile.id,
              identity: captured.projection.identity,
            });
            sendError = false;
            source.invalidate();
            return null;
          }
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
            sendError = contextRevision === contextAtSubmit;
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
          draftContentRevision === draftRevisionAtSubmit &&
          draft.snapshot.value === text
        ) {
          draft.setValue("");
        }
        source.invalidate();
        return null;
      },
      () => {
        if (disposed) return null;
        sending = false;
        sendError = !admissionObserved && contextRevision === contextAtSubmit;
        composer.update();
        source.invalidate();
        return null;
      },
    );
  };

  return {
    draft,
    revealCapturedEntry: (entry: RuntimeClientSnapshot["transcript"][number]) =>
      transcript.revealCapturedEntry(entry),
    source,
    get actions() {
      return {
        ...transcript.actions,
        ...composer.actions,
        "session.context.details": () => {
          if (!disposed) {
            contextDetailsOpen = true;
            source.invalidate();
          }
        },
        "session.context.close": () => {
          if (!disposed) {
            contextDetailsOpen = false;
            source.invalidate();
          }
        },
      };
    },
    submit,
    updateSnapshot(next: RuntimeClientSnapshot): void {
      if (disposed) return;
      observeAdmission?.(next);
      if (
        snapshot.projection.identity.runtimeId !== next.projection.identity.runtimeId ||
        snapshot.projection.identity.historyId !== next.projection.identity.historyId ||
        snapshot.projection.identity.sessionId !== next.projection.identity.sessionId ||
        snapshot.connection !== next.connection ||
        snapshot.profile.id !== next.profile.id ||
        !sameExecution(activeExecution(snapshot.projection), activeExecution(next.projection))
      ) {
        contextRevision++;
        contextDetailsOpen = false;
      }
      snapshot = next;
      transcript.updateSnapshot(next);
      sendError = false;
      composer.update();
      source.invalidate();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      unsubscribeDraftEdits();
      unsubscribeComposer();
      composer.dispose();
      unsubscribeTranscript();
      transcript.dispose();
      source.dispose();
      draft.dispose();
    },
  };
}

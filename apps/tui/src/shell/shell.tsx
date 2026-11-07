/** @jsxImportSource @sytui/react */

import { AppShell, Button, Card, Dialog, Panel, ScrollArea, Stack, Text } from "@sytui/react";
import type { UIActionContext, UIViewport } from "sytui";
import { createHash, randomUUID } from "node:crypto";
import { Fragment, type ReactElement } from "react";
import {
  TextInputController,
  cx,
  createScrollBarModel,
  type AgentStreamProps,
  type TextProps,
  type PanelProps,
} from "sytui/ui";
import type { EventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import type { PrivateSavedSidebarRead } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type { PrivateRuntimeSnapshot } from "../../../../packages/runtime/src/service/application.ts";
import { selectSidebarModules } from "./sidebar-layout.ts";
import { railPreferences, resolveWorkspaceRails } from "./workspace-rails.ts";
import { effectiveRailCollapsed, type WorkspaceRailsHost } from "./rails-host.ts";
import {
  SESSION_RAIL_COMMANDS,
  SESSIONS_RAIL_CHROME_ROWS,
  SessionsRail,
  sessionListRows,
} from "./sessions-rail.tsx";
import { CollapsedRailStrip, INSPECTOR_COMMANDS, InspectorRail } from "./inspector-rail.tsx";
import { deriveFileChanges } from "./file-changes.ts";
import { allocateNodeId } from "../presentation/node-id.ts";
import { SEGMENT_ROW_BUTTON } from "../presentation/one-row-button.ts";
import { StatusIcon } from "../presentation/status-icon.tsx";
import { createReactView, type EmbeddableView } from "../presentation/react-bridge.tsx";
import { OwnedAction, type ViewAction } from "../presentation/owned-actions.tsx";
import { useActionFreshness } from "../presentation/action-freshness.ts";
import type { MultilineComposerOptions } from "../composer/state.ts";
import { FULL_PALETTE } from "../presentation/full.tsx";
import {
  appearanceTextColor,
  displayAppearanceText,
  preparedMinimalPresentation,
  preparedFullPresentation,
  type PresentationPalette,
} from "../presentation/select.ts";

export type RuntimeTranscriptEntry = (
  | NonNullable<AgentStreamProps["entries"]>[number]
  | {
      readonly id: string;
      readonly kind: "assistant" | "tool";
      readonly status: "unknown";
      readonly title?: string;
      readonly content: string;
      readonly error?: string;
    }
  | {
      readonly id: string;
      readonly kind: "user";
      readonly status: "completed";
      readonly title?: string;
      readonly content: string;
    }
) & {
  readonly canonicalMessage?: true;
  readonly original?: {
    readonly submissionId: string;
    readonly effectId: string;
  };
};

export interface RuntimeClientSnapshot {
  readonly connection: "connected" | "disconnected";
  readonly profile: { readonly id: string; readonly label: string };
  readonly projection: EventProjection;
  readonly transcript: readonly RuntimeTranscriptEntry[];
  readonly selectionRevision?: string;
  readonly queue?: NonNullable<PrivateRuntimeSnapshot["queue"]>;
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

// The Inspector rail stacks Changes, Runtime context and Approvals; below this height the full
// runtime card would push the Approvals card off the bottom, so it shows its details button.
const RAIL_FULL_CONTEXT_ROWS = 32;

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

export type ComposerPreferences = Pick<MultilineComposerOptions, "height" | "submitKey">;

/** Composer card extras the app owns: the model dropdown, attachment chips and `+ Context`. */
export type ComposerFooter = Pick<
  ReturnType<MultilineComposerOptions["getState"]>,
  "model" | "attachments" | "context"
>;

/** What Minimal's status line shows beyond the snapshot; the app owns every value. */
export interface MinimalStatusLine {
  readonly model?: string;
  /** `context 18%`; absent while the ratio is unknown. */
  readonly context?: string;
  /** The Stop control: Escape binds the command, this is its clickable form. */
  readonly stop?: { readonly id: string; readonly disabled: boolean };
  /** Waiting decisions the user can open. */
  readonly approvals?: boolean;
  /** The original-outputs entry. */
  readonly originals?: EmbeddableView | null;
  /** The saved-usage opener; `commandId` is bound to the saved-usage generation. */
  readonly usage?: {
    readonly id: string;
    readonly label: string;
    readonly commandId: string;
    readonly disabled: boolean;
    /** Registered beside the button, so a command bound to a new generation is owned with it. */
    readonly action: ViewAction;
  } | null;
}

export function createRuntimeClientShell(
  initial: RuntimeClientSnapshot,
  sendFrame: RuntimeClientPeer,
  fullBranding = false,
  getPalette: () => PresentationPalette | undefined = () => undefined,
  presentation: "full" | "minimal" = "full",
  composerPreferences: ComposerPreferences = {},
  getSavedSidebar?: () => PrivateSavedSidebarRead | undefined,
  onUserAdmitted?: (admitted: RuntimeUserAdmission) => void,
  getSelectionRevision?: () => string | undefined,
  mutateQueue?: (
    action: "remove" | "resume" | "continue",
    row?: NonNullable<PrivateRuntimeSnapshot["queue"]>["rows"][number],
  ) => Promise<void>,
  interceptSubmission?: (text: string) => boolean,
  railsHost?: WorkspaceRailsHost,
  getComposerFooter?: () => ComposerFooter,
  getStatusLine?: () => MinimalStatusLine,
) {
  const minimalModules = presentation === "minimal" ? preparedMinimalPresentation() : undefined;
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
  const transcript = minimalModules
    ? minimalModules.createMinimalTranscriptNavigation(initial)
    : preparedFullPresentation().createTranscriptNavigation(initial);
  let contextRevision = 0;
  let sequence = 0;
  let sendError = false;
  let sending = false;
  let disposed = false;
  let contextDetailsOpen = false;
  let queueExpanded = false;
  let queueError = "";
  let queueScroll = createScrollBarModel({ contentSize: 0, viewportSize: 0 });
  const sessionGroupsCollapsed = new Set<string>();
  const railGroupsCollapsed = new Set<string>();
  let sessionsScroll = createScrollBarModel({
    contentSize: 0,
    viewportSize: 0,
  });
  const changeQueue = (
    action: "remove" | "resume" | "continue",
    row?: NonNullable<PrivateRuntimeSnapshot["queue"]>["rows"][number],
  ) => {
    if (disposed || !mutateQueue || snapshot.connection !== "connected") return;
    queueError = "";
    void mutateQueue(action, row).catch((error: unknown) => {
      if (disposed) return;
      queueError = error instanceof Error ? error.message : "Queue action failed";
      source.invalidate();
    });
  };
  const contextDetailsInvoker = allocateNodeId();
  let admissionObserved = false;
  let observeAdmission: ((next: RuntimeClientSnapshot) => void) | undefined;
  let pendingAdmission:
    | {
        readonly sequenceId: string;
        readonly frame: Uint8Array;
        readonly text: string;
      }
    | undefined;
  const composerFactory =
    minimalModules?.createMinimalComposer ?? preparedFullPresentation().createMultilineComposer;
  const composerId = allocateNodeId();
  const composer = composerFactory({
    controller: draft,
    editorId: composerId,
    height: composerPreferences.height ?? 3,
    ...(composerPreferences.submitKey === undefined
      ? {}
      : { submitKey: composerPreferences.submitKey }),
    submit: () => submit(),
    getState: () => {
      const selectedPalette = getPalette();
      const palette = selectedPalette ?? FULL_PALETTE;
      const execution = activeExecution(snapshot.projection);
      return {
        ...getComposerFooter?.(),
        disabled:
          sending ||
          pendingAdmission !== undefined ||
          snapshot.connection !== "connected" ||
          (snapshot.queue === undefined &&
            (execution === null || snapshot.profile.id !== execution.profileId)),
        status: sendError ? "error" : "idle",
        ...(fullBranding || selectedPalette !== undefined
          ? {
              submitColors: {
                background: palette.coral,
                border: palette.coral,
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

  function composerMessage(): string | undefined {
    const execution = activeExecution(snapshot.projection);
    return pendingAdmission !== undefined
      ? "Admission uncertain · reconcile"
      : sending && !admissionObserved
        ? "Sending message"
        : snapshot.connection === "disconnected"
          ? "Disconnected · draft kept"
          : execution === null
            ? "No active run"
            : snapshot.profile.id !== execution.profileId
              ? "Select the active run profile to send"
              : sendError
                ? "Send failed · draft kept"
                : undefined;
  }

  const minimal =
    minimalModules && "Component" in composer && "Component" in transcript
      ? minimalModules.createMinimalShell(
          () => {
            const selectedPalette = getPalette();
            const execution = activeExecution(snapshot.projection);
            const sidebarState = getSavedSidebar?.()?.state;
            return {
              snapshot,
              palette: selectedPalette ?? FULL_PALETTE,
              applyPalette: fullBranding || selectedPalette !== undefined,
              sidebarNotice:
                getSavedSidebar && sidebarState?.status !== "ready"
                  ? `Saved sidebar unavailable${sidebarState ? ` · ${sidebarState.reason}` : " · refresh required"}`
                  : undefined,
              composerMessage: composerMessage(),
              contextDetailsOpen,
              profileId: shortId(snapshot.profile.id),
              runId: execution ? shortId(execution.runId) : "none",
              generation: execution ? shortId(execution.generation) : "none",
              status: getStatusLine?.() ?? {},
              queueExpanded,
              queueError,
              queueMutable: mutateQueue !== undefined,
              resizeQueue: (contentRows: number, height: number) => {
                queueScroll = queueScroll.resize(contentRows, height);
                return queueScroll;
              },
            };
          },
          composer.Component,
          transcript.Component,
          contextDetailsInvoker,
        )
      : undefined;

  function FullShell({ viewport }: { readonly viewport: UIViewport }): ReactElement {
    if (!("source" in composer) || !("source" in transcript)) {
      throw new Error("Full shell requires its legacy composer and transcript views");
    }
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
          className: className === undefined ? "truncate" : `${className} truncate`,
        };
      }
      return {
        className: fallbackClassName === undefined ? "truncate" : `${fallbackClassName} truncate`,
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
    const { columns, rows } = viewport;
    const savedSidebar = getSavedSidebar?.();
    const sidebarState = savedSidebar?.state;
    const modules =
      !getSavedSidebar || sidebarState?.status === "ready"
        ? selectSidebarModules(
            sidebarState?.status === "ready" ? sidebarState.value?.modules : undefined,
          )
        : [];
    const runtimeModule = modules.find(
      ({ definition }) => definition.key === "core.runtime-context",
    );
    const savedRails = sidebarState?.status === "ready" ? sidebarState.value?.rails : undefined;
    const railOverride = railsHost?.railCollapsed?.();
    const preferences = railPreferences(savedRails);
    const rails = resolveWorkspaceRails(
      columns,
      rows,
      {
        left: {
          ...preferences.left,
          collapsed: effectiveRailCollapsed(savedRails, railOverride, "left"),
        },
        right: {
          ...preferences.right,
          collapsed: effectiveRailCollapsed(savedRails, railOverride, "right"),
        },
      },
      // Sessions and the Inspector own both rails in the Full workspace.
      { left: true, right: true },
      spacing === "comfortable",
    );
    const ascii = palette.textDisplay === "ascii";
    const sessionRows = railsHost?.sessions?.rows();
    const sessionListHeight = Math.max(1, rows - SESSIONS_RAIL_CHROME_ROWS - 5);
    sessionsScroll = sessionsScroll.resize(
      sessionRows === undefined ? 0 : sessionListRows(sessionRows, sessionGroupsCollapsed),
      sessionListHeight,
    );
    const fileChanges = deriveFileChanges(current.transcript);
    // Modules live in the Inspector; a collapsed or hidden Inspector hands them back to the content column.
    const moduleOnRail = (key: string) =>
      rails.right > 0 &&
      !rails.strip.right &&
      modules.some((module) => module.definition.key === key && module.effectiveVisible);
    const sidebarNotice =
      getSavedSidebar && sidebarState?.status !== "ready"
        ? `Saved sidebar unavailable${sidebarState ? ` · ${sidebarState.reason}` : " · refresh required"}`
        : undefined;
    const sidebarVisible = rails.left > 0 || rails.right > 0;
    const contentColumns = rails.content;
    const execution = activeExecution(current.projection);
    const pending = current.projection.waitingApprovals;
    const firstPending = pending[0];
    // `Card` brings its own gap and padding, so the compact variants name theirs.
    const infoPanelClass = sidebarVisible
      ? cx("col", "gap-0", "px-1", "py-0", "rounded-lg", "bg-surface", "border-border")
      : columns <= 40
        ? cx("col", "gap-0", "px-1", "py-0", "rounded-lg", "bg-surface", "border-border")
        : cx("col", "gap-0", "p-1", "rounded-lg", "bg-surface", "border-border", "shadow-md");
    const message = composerMessage();

    const displayedComposerMessage =
      message === undefined ? undefined : displayAppearanceText(message, palette.textDisplay);

    const detailsPanel = (
      <Card
        {...fullSurfaceStyle(palette.surface)}
        className={infoPanelClass}
        label="runtime context"
      >
        <Stack direction="column" gap={0}>
          <Text {...textProps(palette.muted, "fg-muted", "muted")} text="profile" />
          <Stack direction="row" gap={1} className="row items-center">
            <StatusIcon kind="profile" className="fg-accent" />
            <Text
              {...textProps(palette.indigo, "fg-accent bold", "accent", "bold")}
              text={current.profile.label}
            />
          </Stack>
          <Text
            {...textProps(palette.muted, "fg-muted", "muted")}
            text={shortId(current.profile.id)}
          />
        </Stack>
        <Stack direction="column" gap={0}>
          <Text {...textProps(palette.muted, "fg-muted", "muted")} text="active run" />
          <Text
            {...textProps(palette.mist, undefined, execution ? "default" : "muted")}
            text={execution ? shortId(execution.runId) : "none"}
          />
        </Stack>
        <Stack direction="column" gap={0}>
          <Text {...textProps(palette.muted, "fg-muted", "muted")} text="generation" />
          <Text
            {...textProps(palette.mist, undefined, execution ? "default" : "muted")}
            text={execution ? shortId(execution.generation) : "none"}
          />
        </Stack>
      </Card>
    );
    const detailsButton = (
      <Stack direction="row" gap={0} className="row w-full">
        <Button
          id={contextDetailsInvoker}
          label="Runtime context details"
          commandId="session.context.details"
          variant="ghost"
          className="border-0 rounded-md bg-raised fg-heading hover:fg-accent"
          {...SEGMENT_ROW_BUTTON}
        >
          Details
        </Button>
      </Stack>
    );
    const runtimePanel = (
      <Card
        {...fullSurfaceStyle(palette.surface)}
        className={infoPanelClass}
        label="runtime context"
      >
        <Text {...textProps(palette.mist, "bold", undefined, "bold")} text="Runtime context" />
        <Stack direction="row" gap={1} className="row items-center">
          <StatusIcon kind="profile" className="fg-accent" />
          <Text
            {...textProps(palette.indigo, "fg-accent bold", "accent", "bold")}
            text={current.profile.label}
          />
        </Stack>
        <Text
          {...textProps(palette.muted, "fg-muted", "muted")}
          text={execution ? "active run · Available" : "No active run"}
        />
        {detailsButton}
      </Card>
    );
    const contextModule = runtimeModule?.effectiveVisible ? (
      runtimeModule.preference.expanded && !contextDetailsOpen && rows >= RAIL_FULL_CONTEXT_ROWS ? (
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
        {detailsPanel}
        <Button label="Close runtime context details" commandId="session.context.close" />
      </Dialog>
    );
    const approvalsPanel = (
      <Card {...fullSurfaceStyle(palette.surface)} className={infoPanelClass} label="approvals">
        <Text {...textProps(palette.mist, "bold", undefined, "bold")} text="Approvals" />
        <Stack direction="row" gap={1} className="row items-center">
          <StatusIcon
            kind={pending.length === 0 ? "ok" : "warn"}
            className={pending.length === 0 ? "fg-muted" : "fg-accent"}
          />
          <Text
            {...textProps(
              pending.length === 0 ? palette.muted : palette.indigo,
              undefined,
              pending.length === 0 ? "muted" : "accent",
            )}
            text={pending.length === 0 ? "None pending" : `${pending.length} pending`}
          />
        </Stack>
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
      </Card>
    );
    const approvalModule = modules.find(({ definition }) => definition.key === "core.approvals");
    const railApprovals =
      approvalModule?.preference.expanded === false ? (
        <Panel label="approvals">
          <Text text={`${pending.length} pending · Info only`} />
        </Panel>
      ) : (
        approvalsPanel
      );

    const queueRows =
      current.queue?.rows.filter(
        (row) =>
          row.state === "queued" ||
          row.state === "running" ||
          row.state === "suspended" ||
          current.queue?.children?.some(
            (child) =>
              child.parent.submissionId === row.scope.submissionId &&
              child.parent.identity.sessionId === row.scope.identity.sessionId &&
              child.parent.identity.historyId === row.scope.identity.historyId &&
              child.parent.identity.runtimeId === row.scope.identity.runtimeId,
          ),
      ) ?? [];
    const queueShown =
      current.queue !== undefined &&
      (queueRows.length > 0 ||
        current.queue.paused ||
        Boolean(queueError) ||
        current.queue.mode === "single-controller");
    const queueHeight = queueShown
      ? Math.min(
          Math.max(rows <= 14 ? 1 : 3, Math.min(Math.floor(rows / 3), rows - 14)),
          4 + (columns >= 60 || queueExpanded ? queueRows.length * 3 : 0),
        )
      : 0;
    const queueLine = {
      layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 },
    };
    const queueContentRows =
      2 +
      (current.queue?.paused ? 1 : 0) +
      (columns < 60 ? 1 : 0) +
      (queueError ? 1 : 0) +
      (queueRows.some((row) => row.state === "running") ? 1 : 0) +
      (columns >= 60 || queueExpanded
        ? queueRows.reduce(
            (total, row) =>
              total +
              1 +
              (row.state === "queued" || row.state === "suspended" ? 1 : 0) +
              (row.state === "suspended" ? 1 : 0) +
              (current.queue?.children?.filter(
                (child) =>
                  child.parent.submissionId === row.scope.submissionId &&
                  child.parent.identity.sessionId === row.scope.identity.sessionId &&
                  child.parent.identity.historyId === row.scope.identity.historyId &&
                  child.parent.identity.runtimeId === row.scope.identity.runtimeId,
              ).length ?? 0),
            0,
          )
        : 0);
    queueScroll = queueScroll.resize(queueContentRows, queueHeight);
    const queuePanel =
      current.queue && queueShown ? (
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
              text={`Queue${current.queue.paused ? " PAUSED" : ""} · ${queueRows.length} items`}
            />
            <Text
              style={queueLine}
              text={`Global capacity: 1 provider turn${current.queue.mode === "single-controller" ? ` · single-controller: ${current.queue.controller}` : ""}`}
            />
            {current.queue.paused ? (
              <Button
                className="rounded-none"
                style={queueLine}
                label="Resume queue"
                commandId="queue.continue"
                disabled={!mutateQueue || current.connection !== "connected"}
              />
            ) : null}
            {columns < 60 ? (
              <Button
                className="rounded-none"
                style={queueLine}
                label={queueExpanded ? "Collapse queue" : "Expand queue"}
                commandId="queue.expand"
              />
            ) : null}
            {queueError ? <Text style={queueLine} text={queueError} /> : null}
            {queueRows.some((row) => row.state === "running") ? (
              <Button
                className="rounded-none"
                style={queueLine}
                label="Stop and continue queue"
                commandId="workspace.stop-continue-pointer"
                disabled={!mutateQueue || current.connection !== "connected"}
              />
            ) : null}
            {columns >= 60 || queueExpanded
              ? queueRows.map((row, index) => {
                  const key = createHash("sha256").update(JSON.stringify(row.scope)).digest("hex");
                  return (
                    <Stack key={key} direction="column" gap={0}>
                      <Text
                        style={queueLine}
                        text={`${index + 1}. ${row.state === "queued" && current.queue?.paused ? "paused" : row.state} · ${row.profileId} · ${row.text.replace(/\s+/gu, " ")}`}
                      />
                      {(current.queue?.children ?? [])
                        .filter(
                          (child) =>
                            child.parent.submissionId === row.scope.submissionId &&
                            child.parent.identity.sessionId === row.scope.identity.sessionId &&
                            child.parent.identity.historyId === row.scope.identity.historyId &&
                            child.parent.identity.runtimeId === row.scope.identity.runtimeId,
                        )
                        .map((child, childIndex) => (
                          <Text
                            key={childIndex}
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
                          disabled={!mutateQueue || current.connection !== "connected"}
                        />
                      ) : null}
                      {row.state === "suspended" ? (
                        <Button
                          className="rounded-none"
                          style={queueLine}
                          label={`Resume ${index + 1}`}
                          commandId={`queue.resume.${key}`}
                          disabled={!mutateQueue || current.connection !== "connected"}
                        />
                      ) : null}
                    </Stack>
                  );
                })
              : null}
          </ScrollArea>
        </Stack>
      ) : null;
    const compactContent = rows < 28 && (!sidebarVisible || !moduleOnRail("core.approvals"));
    const compactLineStyle = {
      layout: { height: { kind: "cells" as const, value: 1 } },
    };
    // Short terminals trade the redundant empty approvals summary for readable conversation space.
    const transcriptRows = compactContent
      ? Math.max(
          0,
          rows -
            1 -
            (rows <= 18 && pending.length === 0 ? 1 : 3) -
            (rows <= 18 ? 5 : 8) -
            queueHeight,
        )
      : Math.max(0, rows - (sidebarVisible ? 13 : 23) - queueHeight);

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
      >
        <Stack direction="row" className="row grow w-full h-full min-w-0 overflow-clip">
          {rails.left > 0 ? (
            rails.strip.left ? (
              <CollapsedRailStrip side="left" width={rails.left} ascii={ascii} />
            ) : (
              <SessionsRail
                width={rails.left}
                rows={sessionRows}
                collapsedGroups={sessionGroupsCollapsed}
                scroll={sessionsScroll}
                canCreate={railsHost?.sessions?.newSession !== undefined}
                ascii={ascii}
              />
            )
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
            style={{
              layout: { width: { kind: "fraction", weight: 1 }, minWidth: 0 },
            }}
            gap={compactContent ? 0 : gap}
          >
            {sidebarNotice ? <Text text={sidebarNotice} /> : null}
            {current.connection === "disconnected" ? (
              <Text
                {...textProps(palette.coral, "fg-danger", undefined)}
                text="Runtime disconnected"
              />
            ) : null}
            {compactContent ? (
              <Stack {...fullSurfaceStyle(palette.raised)} direction="column" gap={0}>
                {!moduleOnRail("core.runtime-context") ? detailsButton : null}
                {!moduleOnRail("core.approvals") && (rows > 18 || pending.length > 0) ? (
                  <Panel label="approvals">
                    <Text
                      className="truncate"
                      style={compactLineStyle}
                      text={displayAppearanceText(
                        pending.length === 0
                          ? "No pending approvals · Info only"
                          : `${pending.length} pending · ${firstPending?.approvalId ?? "unknown"} · run ${firstPending?.execution.runId ?? "unknown"}${pending.length > 1 ? ` · +${pending.length - 1} more` : ""} · Info only`,
                        palette.textDisplay,
                      )}
                    />
                  </Panel>
                ) : null}
              </Stack>
            ) : !moduleOnRail("core.runtime-context") || !moduleOnRail("core.approvals") ? (
              <Stack className={cx("col", "gap-1")} direction="column" gap={1}>
                {!moduleOnRail("core.runtime-context") ? detailsButton : null}
                {!moduleOnRail("core.approvals") && approvalModule?.effectiveVisible
                  ? approvalsPanel
                  : null}
              </Stack>
            ) : null}
            <Panel
              {...fullSurfaceStyle(palette.canvas)}
              className={cx(
                "col",
                compactContent ? undefined : "gap-1",
                compactContent ? undefined : "px-2",
                "bg-canvas",
                "grow",
                "overflow-clip",
              )}
              label="conversation"
            >
              {/* Markdown wraps at the resolved viewport, not its container: resolve it at the column width. */}
              <transcript.source.Component
                viewport={{
                  columns: compactContent ? contentColumns : Math.max(1, contentColumns - 4),
                  rows: Math.max(1, transcriptRows),
                }}
              />
            </Panel>
            {queuePanel}
            <Panel
              {...fullSurfaceStyle(palette.surface)}
              className={cx(
                "col",
                compactContent ? undefined : "gap-1",
                compactContent ? undefined : "border",
                "rounded-lg",
                "shrink-0",
                "bg-surface",
                "border-border",
                "shadow-lg",
              )}
              label="message composer"
            >
              <composer.source.Component viewport={viewport} />
              {displayedComposerMessage === undefined ? null : (
                <Text
                  {...textProps(palette.coral, undefined, "muted")}
                  text={displayedComposerMessage}
                />
              )}
            </Panel>
          </Stack>
          {rails.right > 0 ? (
            rails.strip.right ? (
              <CollapsedRailStrip side="right" width={rails.right} ascii={ascii} />
            ) : (
              <InspectorRail
                width={rails.right}
                changes={fileChanges}
                changesCollapsed={railGroupsCollapsed.has("changes")}
                ascii={ascii}
              >
                {modules
                  .filter((module) => module.effectiveVisible)
                  .map((module) => (
                    <Fragment key={module.definition.key}>
                      {module.definition.key === "core.runtime-context"
                        ? contextModule
                        : railApprovals}
                    </Fragment>
                  ))}
              </InspectorRail>
            )
          ) : null}
        </Stack>
        {detailsDialog}
      </AppShell>
    );
  }

  const Minimal = minimal;
  /** The commands this shell's controls carry; each is owned while the shell is mounted. */
  function shellActions(): Record<string, (context?: UIActionContext) => void | Promise<void>> {
    const sessions = railsHost?.sessions;
    const toggle = (set: Set<string>, name: string) => () => {
      if (!set.delete(name)) set.add(name);
      source.invalidate();
    };
    const railActions: Record<string, (context?: UIActionContext) => void> = {
      [SESSION_RAIL_COMMANDS.group("pinned")]: toggle(sessionGroupsCollapsed, "pinned"),
      [SESSION_RAIL_COMMANDS.group("recent")]: toggle(sessionGroupsCollapsed, "recent"),
      [INSPECTOR_COMMANDS.changes]: toggle(railGroupsCollapsed, "changes"),
      [SESSION_RAIL_COMMANDS.collapse]: () => railsHost?.setRailCollapsed("left", true),
      [INSPECTOR_COMMANDS.collapse]: () => railsHost?.setRailCollapsed("right", true),
      "rail.expand.left": () => railsHost?.setRailCollapsed("left", false),
      "rail.expand.right": () => railsHost?.setRailCollapsed("right", false),
      "rail.sessions.scroll": (context?: UIActionContext) => {
        if (!context) return;
        const key = context.key?.toLowerCase();
        sessionsScroll =
          key === "home"
            ? sessionsScroll.home()
            : key === "end"
              ? sessionsScroll.end()
              : key === "pageup"
                ? sessionsScroll.pageUp()
                : key === "pagedown"
                  ? sessionsScroll.pageDown()
                  : sessionsScroll.scrollBy(
                      context.pointer?.wheel?.direction === "up" ||
                        key === "arrowup" ||
                        key === "up"
                        ? -1
                        : 1,
                    );
        source.invalidate();
      },
    };
    if (sessions) {
      for (const row of sessions.rows() ?? [])
        railActions[SESSION_RAIL_COMMANDS.open(row.key)] = () => sessions.openSession(row.key);
      railActions[SESSION_RAIL_COMMANDS.search] = () => sessions.searchSessions();
      railActions[SESSION_RAIL_COMMANDS.customize] = () => sessions.customizeSidebar();
      if (sessions.newSession)
        railActions[SESSION_RAIL_COMMANDS.new] = () => sessions.newSession?.();
    }
    const queueActions: Record<string, () => void> = {};
    for (const row of snapshot.queue?.rows ?? []) {
      const key = createHash("sha256").update(JSON.stringify(row.scope)).digest("hex");
      if (row.state === "queued" || row.state === "suspended")
        queueActions[`queue.remove.${key}`] = () => changeQueue("remove", row);
      if (row.state === "suspended")
        queueActions[`queue.resume.${key}`] = () => changeQueue("resume", row);
    }
    return {
      ...transcript.actions,
      ...composer.actions,
      ...queueActions,
      "queue.scroll": (context?: UIActionContext) => {
        if (disposed || !context) return;
        const key = context.key?.toLowerCase();
        queueScroll =
          key === "home"
            ? queueScroll.home()
            : key === "end"
              ? queueScroll.end()
              : key === "pageup"
                ? queueScroll.pageUp()
                : key === "pagedown"
                  ? queueScroll.pageDown()
                  : queueScroll.scrollBy(
                      context.pointer?.wheel?.direction === "up" ||
                        key === "arrowup" ||
                        key === "up"
                        ? -1
                        : 1,
                    );
        source.invalidate();
      },
      ...railActions,
      "queue.continue": () => changeQueue("continue"),
      "queue.expand": () => {
        queueExpanded = !queueExpanded;
        source.invalidate();
      },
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
  }
  function ShellActions(): ReactElement {
    const { isFresh } = useActionFreshness();
    return (
      <>
        {Object.entries(shellActions()).map(([commandId, action]) => (
          <OwnedAction
            key={commandId}
            commandId={commandId}
            onAction={(context) => (isFresh() ? action(context) : undefined)}
          />
        ))}
      </>
    );
  }
  /** The shell, sized by its embedder or else by the host; it re-renders whenever the shell changes. */
  const source = createReactView({
    initialState: null,
    controllers: { draft },
    render: (_state, context) => (
      <>
        <ShellActions />
        {Minimal ? (
          <Minimal viewport={context.viewport} />
        ) : (
          <FullShell viewport={context.viewport} />
        )}
      </>
    ),
  });
  const unsubscribeTranscript =
    "subscribe" in transcript
      ? transcript.subscribe(() => source.invalidate())
      : transcript.source.subscribe(() => source.invalidate());
  const unsubscribeComposer =
    "subscribe" in composer
      ? composer.subscribe(() => source.invalidate())
      : composer.source.subscribe(() => source.invalidate());

  const submit = (): void => {
    if (disposed || sending || pendingAdmission !== undefined) return;
    const captured = snapshot;
    const execution = activeExecution(captured.projection);
    const text = draft.snapshot.value;
    const selectionRevision = getSelectionRevision?.() ?? captured.selectionRevision;
    if (
      captured.connection !== "connected" ||
      !selectionRevision ||
      (captured.queue === undefined &&
        (!execution || captured.profile.id !== execution.profileId)) ||
      text.trim().length === 0
    ) {
      return;
    }
    if (interceptSubmission?.(text)) return;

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
          submission.execution.profileId === captured.profile.id,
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
          snapshot.profile.id === captured.profile.id &&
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
    composerId,
    setOriginalOpener: transcript.setOriginalOpener,
    setCopy: transcript.setCopy,
    setHistoryLoader: transcript.setHistoryLoader,
    revealCapturedEntry: (entry: RuntimeClientSnapshot["transcript"][number]) =>
      transcript.revealCapturedEntry(entry),
    source,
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

/** @jsxImportSource @sytui/react */

import { createAppSource, type AppSource, type UIActionContext } from "sytui";
import { renderReactLayout } from "../presentation/react-compat.ts";
import { createActionBinding, cx, type ButtonProps } from "sytui/ui";
import {
  AppShell,
  Button,
  Panel,
  RichText,
  ScrollArea,
  Stack,
  StatusBar,
  Text,
} from "@sytui/react";
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application.ts";
import { allocateNodeId } from "../presentation/node-id.ts";
import { createConsentControls, type ConsentControlsOptions } from "./consent.tsx";
import { ApprovalHeader } from "./header.tsx";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";

export interface FileApprovalState {
  readonly approval: PrivateRuntimeApproval | null;
  readonly status: string;
  readonly pendingDecision: boolean;
}

const approvalScrollBinding = createActionBinding({
  commandId: "approval.scroll",
  title: "scroll approval details",
  keyboardRoutes: [
    { keys: ["ArrowUp"] },
    { keys: ["ArrowDown"] },
    { keys: ["ArrowLeft"] },
    { keys: ["ArrowRight"] },
  ],
  pointerRoutes: [{ gesture: "scroll", button: null }],
});

function approvalKey(approval: PrivateRuntimeApproval | null): string | null {
  if (!approval) return null;
  const { execution } = approval;
  return (
    JSON.stringify([
      approval.approvalId,
      approval.approvalBinding,
      execution.profileId,
      execution.runId,
      execution.generation,
      execution.configRevision,
    ]) ?? ""
  );
}

function approvalDisclosureKey(approval: PrivateRuntimeApproval | null): string | null {
  if (!approval) return null;
  return (
    JSON.stringify([
      approval.operation,
      approval.principal,
      approval.grantId,
      approval.path,
      approval.resourcePath,
      approval.expectedRevision,
      approval.replacementDigest,
      approval.replacement,
    ]) ?? ""
  );
}

function capturedApproval(approval: PrivateRuntimeApproval): PrivateRuntimeApproval {
  return Object.freeze({
    ...approval,
    execution: Object.freeze({ ...approval.execution }),
    ...(approval.principal ? { principal: Object.freeze({ ...approval.principal }) } : {}),
  });
}

function trustedInput(context: UIActionContext): boolean {
  return context.inputRoute === "keyboard" || context.inputRoute === "pointer";
}

/** Shows the runtime-bound file target and exact replacement before a user decision. */
export function createFileApprovalView(
  initial: FileApprovalState,
  actions: {
    readonly approve: (approval: PrivateRuntimeApproval) => void;
    readonly deny: (approval: PrivateRuntimeApproval) => void;
    readonly consent?: ConsentControlsOptions<PrivateRuntimeApproval>;
  },
) {
  let state = initial;
  let approvalGeneration = 1;
  let currentApprovalKey = approvalKey(initial.approval);
  let currentApprovalDisclosureKey = approvalDisclosureKey(initial.approval);
  let currentDecisionTarget = initial.approval ? capturedApproval(initial.approval) : null;
  let disposed = false;
  let decisionButtonIds: {
    readonly generation: number;
    readonly approve: string;
    readonly deny: string;
  } | null = null;
  const decisionNodes = new Map<
    string,
    {
      readonly kind: "approve" | "deny";
      readonly key: string;
      readonly generation: number;
      readonly target: PrivateRuntimeApproval;
    }
  >();
  let scrollColumn = 0;
  let scrollRow = 0;
  let scrollNodeId: string | null = null;
  let pendingScroll: {
    readonly nodeId: string;
    readonly columnDelta: number;
    readonly rowDelta: number;
  } | null = null;
  const consent = actions.consent ? createConsentControls(actions.consent) : null;
  // Decision buttons are re-keyed per approval generation so a stale press cannot decide.
  function ensureDecisionIds(): void {
    if (decisionButtonIds?.generation === approvalGeneration) return;
    decisionButtonIds = {
      generation: approvalGeneration,
      approve: allocateNodeId(),
      deny: allocateNodeId(),
    };
  }
  consent?.update(
    currentDecisionTarget,
    JSON.stringify([currentApprovalKey, currentApprovalDisclosureKey]),
    state.pendingDecision,
  );
  const appSource = createAppSource({
    initialState: 0,
    render: (_revision, context) => {
      const columns = context?.viewport.columns ?? 80;
      const rows = context?.viewport.rows ?? 24;
      const compact = rows < 20;
      const approval = currentDecisionTarget;
      const operation = approval?.operation ?? "edit";
      const operationLabel =
        operation === "create"
          ? "file creation"
          : operation === "replace"
            ? "file replacement"
            : operation === "read"
              ? "file read"
              : "file edit";
      const queuedScroll = pendingScroll;
      pendingScroll = null;
      const measuredScroll = scrollNodeId ? context?.measuredScrollFor?.(scrollNodeId) : undefined;
      const target = measuredScroll?.target;
      const placement = target
        ? measuredScroll.commit.geometry?.placements.find(
            (candidate) =>
              candidate.node === scrollNodeId &&
              candidate.node === target.node &&
              candidate.generation === target.generation &&
              candidate.nativeNode === target.nativeNode,
          )
        : undefined;
      if (placement) {
        const maxScrollColumn = Math.max(
          0,
          placement.scrollExtent.width - placement.contentRect.width,
        );
        const maxScrollRow = Math.max(
          0,
          placement.scrollExtent.height - placement.contentRect.height,
        );
        if (queuedScroll?.nodeId === scrollNodeId) {
          scrollColumn = Math.max(
            0,
            Math.min(maxScrollColumn, placement.scrollOffset.columns + queuedScroll.columnDelta),
          );
          scrollRow = Math.max(
            0,
            Math.min(maxScrollRow, placement.scrollOffset.rows + queuedScroll.rowDelta),
          );
        } else {
          scrollColumn = Math.min(scrollColumn, maxScrollColumn);
          scrollRow = Math.min(scrollRow, maxScrollRow);
        }
      } else {
        if (scrollNodeId !== null) {
          scrollColumn = 0;
          scrollRow = 0;
        }
      }
      const textColumns = Math.max(1, columns - 4);
      const decisionPending = state.pendingDecision;
      if (approval) ensureDecisionIds();
      const approveNodeId = approval ? decisionButtonIds?.approve : undefined;
      const denyNodeId = approval ? decisionButtonIds?.deny : undefined;
      decisionNodes.clear();
      if (currentDecisionTarget && currentApprovalKey && approveNodeId && denyNodeId) {
        decisionNodes.set(approveNodeId, {
          kind: "approve",
          key: currentApprovalKey,
          generation: approvalGeneration,
          target: currentDecisionTarget,
        });
        decisionNodes.set(denyNodeId, {
          kind: "deny",
          key: currentApprovalKey,
          generation: approvalGeneration,
          target: currentDecisionTarget,
        });
      }
      const header = <ApprovalHeader title="file approval" />;
      const footer = (
        <StatusBar
          columns={columns}
          label="approval status"
          items={[
            {
              id: "approval",
              label: operationLabel,
              value: approval ? (decisionPending ? "decision pending" : "awaiting you") : "none",
              tone: approval ? "accent" : "muted",
            },
          ]}
        />
      );
      const status = state.status ? (
        <RichText
          label="approval status message"
          columns={textColumns}
          wrap
          blocks={[
            {
              kind: "paragraph",
              runs: [{ text: state.status, tone: decisionPending ? "accent" : "muted" }],
            },
          ]}
        />
      ) : null;
      const details = (
        <ScrollArea
          id="approval-details"
          className={cx("col", "grow", "min-h-0", "min-w-0", "w-full")}
          label="approval details"
          offsetColumn={scrollColumn}
          offsetRow={scrollRow}
          scrollCommandId="approval.scroll"
          bindings={[approvalScrollBinding]}
          style={{
            layout: {
              width: { kind: "percent", basisPoints: 10000 },
              height: { kind: "fraction", weight: 1 },
              minWidth: 0,
              minHeight: 0,
            },
          }}
        >
          {compact ? header : null}
          <Text
            className="fg-accent bold"
            text={
              approval
                ? operation === "read"
                  ? "Review the requested file read"
                  : "Review the requested file change"
                : "No pending file approval"
            }
            tone={approval ? "accent" : "muted"}
          />
          {approval ? (
            <>
              <RichText
                label="approval detail instructions"
                columns={textColumns}
                wrap
                blocks={[
                  {
                    kind: "paragraph",
                    runs: [
                      {
                        text: "Use arrow keys or the mouse wheel to inspect all details.",
                        tone: "muted",
                      },
                    ],
                  },
                ]}
              />
              <RichText
                label="file target"
                columns={textColumns}
                wrap
                blocks={[{ kind: "paragraph", text: `File: ${approval.resourcePath}` }]}
              />
              <RichText
                label="workspace path"
                columns={textColumns}
                wrap
                blocks={[{ kind: "paragraph", text: `Workspace path: ${approval.path}` }]}
              />
              <RichText
                label="requested operation"
                columns={textColumns}
                wrap
                blocks={[{ kind: "paragraph", text: `Operation: ${operationLabel}` }]}
              />
              <RichText
                label="requesting principal"
                columns={textColumns}
                wrap
                blocks={[
                  {
                    kind: "paragraph",
                    text: approval.principal
                      ? `Principal: admitted model · ${approval.principal.provider} · ${approval.principal.model}`
                      : `Principal: admitted model request · run ${approval.execution.runId}`,
                  },
                ]}
              />
              <RichText
                label="profile identity"
                columns={textColumns}
                wrap
                blocks={[
                  {
                    kind: "paragraph",
                    runs: [{ text: `Profile: ${approval.execution.profileId}`, tone: "muted" }],
                  },
                ]}
              />
              <RichText
                label="run identity"
                columns={textColumns}
                wrap
                blocks={[
                  {
                    kind: "paragraph",
                    runs: [{ text: `Run: ${approval.execution.runId}`, tone: "muted" }],
                  },
                ]}
              />
              <RichText
                label="generation identity"
                columns={textColumns}
                wrap
                blocks={[
                  {
                    kind: "paragraph",
                    runs: [{ text: `Generation: ${approval.execution.generation}`, tone: "muted" }],
                  },
                ]}
              />
              <RichText
                label="configuration revision"
                columns={textColumns}
                wrap
                blocks={[
                  {
                    kind: "paragraph",
                    runs: [
                      {
                        text: `Configuration revision: ${approval.execution.configRevision}`,
                        tone: "muted",
                      },
                    ],
                  },
                ]}
              />
              <RichText
                label={operation === "create" ? "required target state" : "current file revision"}
                columns={textColumns}
                wrap
                blocks={[
                  {
                    kind: "paragraph",
                    runs: [
                      {
                        text:
                          operation === "create"
                            ? "Target state: file must not already exist"
                            : `Current file revision: ${approval.expectedRevision}`,
                        tone: "muted",
                      },
                    ],
                  },
                ]}
              />
              {operation === "read" ? null : (
                <>
                  <RichText
                    label="replacement digest"
                    columns={textColumns}
                    wrap
                    blocks={[
                      {
                        kind: "paragraph",
                        runs: [
                          {
                            text: `Replacement digest: ${approval.replacementDigest}`,
                            tone: "muted",
                          },
                        ],
                      },
                    ]}
                  />
                  <Text
                    className="fg-accent bold"
                    text={
                      operation === "create"
                        ? "Requested new file content"
                        : "Requested replacement"
                    }
                    tone="accent"
                  />
                  <Panel
                    className={cx("col", "p-1", "rounded-md", "bg-raised", "border-border")}
                    label="replacement content"
                  >
                    <RichText
                      columns={textColumns}
                      wrap
                      blocks={[{ kind: "paragraph", text: approval.replacement }]}
                    />
                  </Panel>
                </>
              )}
            </>
          ) : null}
          {consent?.render(textColumns, decisionPending) ?? null}
          {compact ? footer : null}
          {compact ? status : null}
        </ScrollArea>
      );
      const decisionProps: Pick<ButtonProps, "style"> = compact
        ? { style: { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } } }
        : {};
      const decisionOperationLabel =
        compact && `Approve ${operationLabel} Deny ${operationLabel}`.length > columns
          ? operationLabel.slice("file ".length)
          : operationLabel;
      const decisions =
        approval && !consent ? (
          <Stack className={cx("row", "gap-1")} direction="row" gap={1} {...decisionProps}>
            <Button
              {...(approveNodeId === undefined ? {} : { id: approveNodeId })}
              label={`Approve this ${operationLabel}`}
              commandId="approval.approve"
              disabled={decisionPending}
              variant="primary"
              {...ONE_ROW_BUTTON}
            >
              Approve {decisionOperationLabel}
            </Button>
            <Button
              {...(denyNodeId === undefined ? {} : { id: denyNodeId })}
              label={`Deny this ${operationLabel}`}
              commandId="approval.deny"
              disabled={decisionPending}
              variant="danger"
              {...ONE_ROW_BUTTON}
            >
              Deny {decisionOperationLabel}
            </Button>
          </Stack>
        ) : (
          (consent?.render(textColumns, decisionPending, "actions") ?? null)
        );
      if (compact) {
        return renderReactLayout(
          <Stack
            className={cx("col", "gap-0", "bg-canvas", "grow", "min-h-0", "min-w-0", "w-full")}
            direction="column"
            gap={0}
            style={{
              layout: {
                width: { kind: "percent", basisPoints: 10000 },
                height: { kind: "fraction", weight: 1 },
                minWidth: 0,
                minHeight: 0,
              },
            }}
            label="SyPi file approval"
            semantics={{ role: "application", name: "SyPi file approval" }}
          >
            {details}
            {decisions}
          </Stack>,
          {},
        );
      }
      return renderReactLayout(
        <AppShell
          className={cx("col", "gap-1", "bg-canvas", "grow", "min-h-0")}
          style={{ layout: { height: { kind: "fraction", weight: 1 }, minHeight: 0 } }}
          columns={columns}
          rows={rows}
          label="SyPi file approval"
          navbar={header}
          navbarLabel="approval header"
          contentLabel="approval review"
          statusBar={footer}
          statusBarLabel="approval status bar"
        >
          <Panel
            className={cx(
              "col",
              "gap-1",
              "p-1",
              "rounded-lg",
              "bg-surface",
              "border",
              "border-border",
              "shadow-md",
              "grow",
              "min-h-0",
            )}
            style={{ layout: { width: { kind: "percent", basisPoints: 10000 }, minWidth: 0 } }}
            label="requested file change"
          >
            {details}
            {decisions}
            {status}
          </Panel>
        </AppShell>,
        {},
      );
    },
  });
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    consent?.dispose();
    decisionNodes.clear();
    currentApprovalKey = null;
    currentApprovalDisclosureKey = null;
    currentDecisionTarget = null;
    appSource.dispose();
  }
  const source: AppSource<number> = {
    getSnapshot: () => appSource.getSnapshot(),
    subscribe: (listener) => appSource.subscribe(listener),
    render: (revision, context) => appSource.render(revision, context),
    dispose,
  };
  function scroll(context?: UIActionContext): void {
    if (disposed || !state.approval || context === undefined) return;
    scrollNodeId = context.nodeId;

    let columnDelta = 0;
    let rowDelta = 0;
    if (context.inputRoute === "keyboard") {
      columnDelta = context.key === "left" ? -1 : context.key === "right" ? 1 : 0;
      rowDelta = context.key === "up" ? -1 : context.key === "down" ? 1 : 0;
    } else if (context.gesture === "scroll") {
      columnDelta = context.pointer?.wheel?.deltaColumn ?? 0;
      rowDelta = context.pointer?.wheel?.deltaRow ?? context.pointer?.dy ?? 0;
    }

    if (columnDelta === 0 && rowDelta === 0) return;
    pendingScroll = { nodeId: context.nodeId, columnDelta, rowDelta };
    appSource.updateState((revision) => revision + 1);
  }

  function decide(kind: "approve" | "deny", context?: UIActionContext): void {
    if (disposed || !context || !trustedInput(context) || context.commandId !== `approval.${kind}`)
      return;
    const captured = decisionNodes.get(context.nodeId);
    if (
      !captured ||
      captured.kind !== kind ||
      currentApprovalKey === null ||
      captured.key !== currentApprovalKey ||
      captured.generation !== approvalGeneration ||
      approvalKey(state.approval) !== captured.key ||
      state.pendingDecision
    )
      return;
    actions[kind](captured.target);
  }

  return {
    source,
    /** The Deny button while a decision is pending: the safe place for focus. */
    decisionFocusNodeId(): string | null {
      if (disposed || !currentDecisionTarget) return null;
      if (consent) return consent.focusNodeId();
      ensureDecisionIds();
      return decisionButtonIds?.deny ?? null;
    },
    actions: {
      ...consent?.actions,
      "approval.approve": (context: UIActionContext) => decide("approve", context),
      "approval.deny": (context: UIActionContext) => decide("deny", context),
      "approval.scroll": scroll,
    },
    update(next: FileApprovalState): void {
      if (disposed) return;
      const nextApprovalKey = approvalKey(next.approval);
      const nextDisclosureKey = approvalDisclosureKey(next.approval);
      if (nextApprovalKey !== currentApprovalKey) {
        currentApprovalKey = nextApprovalKey;
        currentApprovalDisclosureKey = nextDisclosureKey;
        currentDecisionTarget = next.approval ? capturedApproval(next.approval) : null;
        approvalGeneration += 1;
        scrollColumn = 0;
        scrollRow = 0;
        scrollNodeId = null;
        pendingScroll = null;
      } else if (
        nextDisclosureKey !== currentApprovalDisclosureKey ||
        next.pendingDecision !== state.pendingDecision
      ) {
        const disclosureChanged = nextDisclosureKey !== currentApprovalDisclosureKey;
        currentApprovalDisclosureKey = nextDisclosureKey;
        if (disclosureChanged)
          currentDecisionTarget = next.approval ? capturedApproval(next.approval) : null;
        approvalGeneration += 1;
        if (disclosureChanged) {
          scrollColumn = 0;
          scrollRow = 0;
          scrollNodeId = null;
          pendingScroll = null;
        }
      }
      const reconciled = state.pendingDecision && !next.pendingDecision;
      state = next;
      consent?.update(
        currentDecisionTarget,
        JSON.stringify([currentApprovalKey, currentApprovalDisclosureKey]),
        next.pendingDecision,
        reconciled,
      );
      appSource.updateState((revision) => revision + 1);
    },
    dispose,
  };
}

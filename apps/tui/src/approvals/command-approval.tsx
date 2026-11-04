/** @jsxImportSource @sytui/react */

import { Fragment } from "react";
import type { UIActionContext } from "sytui";
import { createReactView } from "../presentation/react-bridge.tsx";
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
import type {
  CommandApprovalMode,
  CommandUserApprovalRequest,
} from "../../../../packages/runtime/src/commands/command-approval.ts";
import { allocateNodeId } from "../presentation/node-id.ts";
import { createConsentControls, type ConsentControlsOptions } from "./consent.tsx";
import { ApprovalHeader } from "./header.tsx";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";

export type CommandApprovalDecisionTarget = Readonly<{
  approvalId: string;
  callId: string;
  execution: CommandUserApprovalRequest["execution"];
  binding: string;
}>;

export interface CommandApprovalGrantView {
  readonly id: string;
  readonly executable: string;
  readonly directory: string;
  readonly requireUserApproval: boolean;
  readonly revoked: boolean;
}

export interface CommandApprovalViewState {
  readonly approval:
    | (CommandUserApprovalRequest & {
        readonly approvalId: string;
        readonly rationale: string;
      })
    | null;
  readonly settings: {
    readonly mode: CommandApprovalMode;
    readonly reviewer?: { readonly provider: string; readonly model: string };
    readonly grants: readonly CommandApprovalGrantView[];
  };
  readonly status: string;
  readonly pendingDecision: boolean;
  readonly stopStatus: string;
}

export interface CommandApprovalViewActions {
  approve(target: CommandApprovalDecisionTarget): void | Promise<void>;
  deny(target: CommandApprovalDecisionTarget): void | Promise<void>;
  selectMode(mode: CommandApprovalMode): void | Promise<void>;
  revokeGrant(id: string): void | Promise<void>;
  readonly consent?: ConsentControlsOptions<CommandApprovalDecisionTarget>;
}

export interface CommandApprovalViewUpdateOptions {
  /** Set only after a fresh trusted read confirms the exact pending decision and current grants. */
  readonly reconciled?: boolean;
}

const modeOptions: readonly {
  readonly mode: CommandApprovalMode;
  readonly label: string;
  readonly description: string;
}[] = [
  {
    mode: "always-ask",
    label: "Always ask (default)",
    description:
      "Unmatched commands require a person; explicit persistent consent is an exception. Hard/manual gates still win.",
  },
  {
    mode: "auto-approve",
    label: "Auto-approve",
    description: "A separately selected reviewer model checks the exact command and context.",
  },
  {
    mode: "approve-all",
    label: "Approve all (danger)",
    description: "Skips per-command human and model review; runtime hard gates still apply.",
  },
];

const callbackFailures = {
  decision:
    "The runtime did not confirm this command decision; refresh trusted state before retrying.",
  mode: "The runtime did not confirm this command mode change; refresh trusted settings before retrying.",
  grant:
    "The runtime did not confirm this grant revocation; refresh trusted state before retrying.",
} as const;

const approvalScrollBinding = createActionBinding({
  commandId: "command-approval.scroll",
  title: "scroll command approval details",
  keyboardRoutes: [
    { keys: ["ArrowUp"] },
    { keys: ["ArrowDown"] },
    { keys: ["ArrowLeft"] },
    { keys: ["ArrowRight"] },
    { keys: ["PageUp"] },
    { keys: ["PageDown"] },
    { keys: ["Home"] },
    { keys: ["End"] },
  ],
  pointerRoutes: [{ gesture: "scroll", button: null }],
});

type DisplayAction = {
  readonly executable: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly environment: readonly { readonly key: string; readonly value: string }[];
  readonly redacted: boolean;
  readonly truncated: boolean;
};

type PendingScroll =
  | {
      readonly kind: "delta";
      readonly nodeId: string;
      readonly columnDelta: number;
      readonly rowDelta: number;
    }
  | {
      readonly kind: "page-up" | "page-down" | "home" | "end";
      readonly nodeId: string;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isEnvironmentEntry(
  value: unknown,
): value is { readonly key: string; readonly value: string } {
  return isRecord(value) && typeof value["key"] === "string" && typeof value["value"] === "string";
}

function displayAction(value: Readonly<Record<string, unknown>>): DisplayAction | null {
  const executable = value["executable"];
  const argv = value["argv"];
  const cwd = value["cwd"];
  const environment = value["environment"];
  if (typeof executable !== "string" || typeof cwd !== "string") return null;
  if (!Array.isArray(argv)) return null;
  const safeArgv = argv.filter((argument): argument is string => typeof argument === "string");
  if (safeArgv.length !== argv.length || !Array.isArray(environment)) return null;
  const safeEnvironment = environment.filter(isEnvironmentEntry);
  if (safeEnvironment.length !== environment.length) return null;
  return {
    executable,
    argv: safeArgv,
    cwd,
    environment: safeEnvironment.map((entry) => ({ key: entry.key, value: entry.value })),
    redacted: value["redacted"] === true,
    truncated: value["truncated"] === true,
  };
}

function approvalKey(approval: CommandApprovalViewState["approval"]): string | null {
  if (!approval) return null;
  const { execution } = approval;
  return (
    JSON.stringify([
      approval.approvalId,
      approval.callId,
      execution.profileId,
      execution.runId,
      execution.generation,
      execution.configRevision,
      approval.bindings.decision,
    ]) ?? ""
  );
}

function approvalDisclosureKey(approval: CommandApprovalViewState["approval"]): string | null {
  if (!approval) return null;
  return (
    JSON.stringify([approval.mode, approval.reason, approval.action, approval.rationale]) ?? ""
  );
}

function grantKey(grant: CommandApprovalGrantView): string {
  return (
    JSON.stringify([
      grant.id,
      grant.executable,
      grant.directory,
      grant.requireUserApproval,
      grant.revoked,
    ]) ?? ""
  );
}

function sameGrant(grant: CommandApprovalGrantView, expected: CommandApprovalGrantView): boolean {
  return (
    grant.id === expected.id &&
    grant.executable === expected.executable &&
    grant.directory === expected.directory &&
    grant.requireUserApproval === expected.requireUserApproval &&
    grant.revoked === expected.revoked
  );
}

function trustedInput(context: UIActionContext): boolean {
  return context.inputRoute === "keyboard" || context.inputRoute === "pointer";
}

function capturedTarget(
  approval: NonNullable<CommandApprovalViewState["approval"]>,
): CommandApprovalDecisionTarget {
  return Object.freeze({
    approvalId: approval.approvalId,
    callId: approval.callId,
    execution: Object.freeze({ ...approval.execution }),
    binding: approval.bindings.decision,
  });
}

/** Presents runtime-sanitized command requests; every decision stays bound to its original request. */
export function createCommandApprovalView(
  initial: CommandApprovalViewState,
  actions: CommandApprovalViewActions,
) {
  let state = initial;
  let approvalGeneration = 1;
  let modeGeneration = 1;
  let grantGeneration = 1;
  let disposed = false;
  let currentApprovalKey = approvalKey(initial.approval);
  let currentApprovalDisclosureKey = approvalDisclosureKey(initial.approval);
  let currentDecisionTarget = initial.approval ? capturedTarget(initial.approval) : null;
  let submittedApprovalKey: string | null = null;
  let decisionAttemptGeneration = 0;
  let currentMode = initial.settings.mode;
  let modeAttemptGeneration = 0;
  let pendingModeChange: {
    readonly from: CommandApprovalMode;
    readonly to: CommandApprovalMode;
    readonly key: string;
  } | null = null;
  let currentGrantsKey = JSON.stringify(initial.settings.grants) ?? "";
  const detailsNodeId = allocateNodeId();
  let decisionButtonIds: {
    readonly generation: number;
    readonly approve: string;
    readonly deny: string;
  } | null = null;
  // Decision buttons are re-keyed per approval generation so a stale press cannot decide.
  function ensureDecisionIds(): void {
    if (decisionButtonIds?.generation === approvalGeneration) return;
    decisionButtonIds = {
      generation: approvalGeneration,
      approve: allocateNodeId(),
      deny: allocateNodeId(),
    };
  }
  const modeNodeIds = new Map<CommandApprovalMode, string>();
  let modeNodeIdsGeneration = 0;
  const grantNodeIds = new Map<string, string>();
  let grantNodeIdsGeneration = 0;
  let scrollColumn = 0;
  let scrollRow = 0;
  let scrollNodeId: string | null = null;
  let pendingScroll: PendingScroll | null = null;
  const decisionNodes = new Map<
    string,
    {
      readonly kind: "approve" | "deny";
      readonly key: string;
      readonly generation: number;
      readonly target: CommandApprovalDecisionTarget;
    }
  >();
  const modeNodes = new Map<string, CommandApprovalMode>();
  const grantNodes = new Map<
    string,
    { readonly grant: CommandApprovalGrantView; readonly key: string }
  >();
  const pendingGrantRevocations = new Set<string>();
  const grantAttemptGenerations = new Map<string, number>();
  let grantAttemptGeneration = 0;
  const callbackFailureMessages = new Map<string, string>();
  const consent = actions.consent ? createConsentControls(actions.consent) : null;
  consent?.update(
    currentDecisionTarget,
    JSON.stringify([currentApprovalKey, currentApprovalDisclosureKey]),
    state.pendingDecision,
  );

  const view = createReactView({
    initialState: 0,
    render: (_revision, context) => {
      const columns = context.viewport.columns;
      const rows = context.viewport.rows;
      const compact = rows <= 8;
      const approval = state.approval;
      const target = currentDecisionTarget;
      const selectedMode = modeOptions.find((option) => option.mode === state.settings.mode);
      const action = approval ? displayAction(approval.action) : null;
      const queuedScroll = pendingScroll;
      pendingScroll = null;
      const measuredNodeId = scrollNodeId ?? detailsNodeId;
      const measuredScroll = context.measuredScrollFor?.(measuredNodeId);
      const scrollTarget = measuredScroll?.target;
      const placement = scrollTarget
        ? measuredScroll.commit.geometry?.placements.find(
            (candidate) =>
              candidate.node === measuredNodeId &&
              candidate.node === scrollTarget.node &&
              candidate.generation === scrollTarget.generation &&
              candidate.nativeNode === scrollTarget.nativeNode,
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
          if (queuedScroll.kind === "delta") {
            scrollColumn = Math.max(
              0,
              Math.min(maxScrollColumn, placement.scrollOffset.columns + queuedScroll.columnDelta),
            );
            scrollRow = Math.max(
              0,
              Math.min(maxScrollRow, placement.scrollOffset.rows + queuedScroll.rowDelta),
            );
          } else if (placement.contentRect.height > 0) {
            const currentRow = Math.max(0, Math.min(maxScrollRow, placement.scrollOffset.rows));
            const pageStride = Math.max(1, placement.contentRect.height - 2);
            scrollColumn = Math.min(scrollColumn, maxScrollColumn);
            scrollRow =
              queuedScroll.kind === "page-up"
                ? Math.max(0, currentRow - pageStride)
                : queuedScroll.kind === "page-down"
                  ? Math.min(maxScrollRow, currentRow + pageStride)
                  : queuedScroll.kind === "home"
                    ? 0
                    : maxScrollRow;
          }
        } else {
          scrollColumn = Math.min(scrollColumn, maxScrollColumn);
          scrollRow = Math.min(scrollRow, maxScrollRow);
        }
      } else {
        // Keep the current position; no action can be applied without a matching measurement.
      }

      const textColumns = Math.max(1, columns - 4);
      const locallySubmitted =
        currentApprovalKey !== null && submittedApprovalKey === currentApprovalKey;
      const decisionPending = state.pendingDecision || locallySubmitted;
      const firstCallbackFailure = [...callbackFailureMessages.values()][0];
      const pendingGrantCount = pendingGrantRevocations.size;
      const statusMessage =
        firstCallbackFailure ??
        (locallySubmitted
          ? "Decision submitted; waiting for runtime status."
          : pendingModeChange
            ? "Command mode change submitted; waiting for trusted settings."
            : pendingGrantCount > 0
              ? "Grant revocation submitted; waiting for trusted runtime status."
              : state.status ||
                (state.pendingDecision ? "A decision is pending with the runtime." : ""));
      const statusTone = firstCallbackFailure
        ? "danger"
        : decisionPending || pendingModeChange || pendingGrantCount > 0
          ? "accent"
          : "muted";
      if (approval) ensureDecisionIds();
      const approveNodeId = approval ? decisionButtonIds?.approve : undefined;
      const denyNodeId = approval ? decisionButtonIds?.deny : undefined;
      decisionNodes.clear();
      if (target && currentApprovalKey && approveNodeId && denyNodeId) {
        decisionNodes.set(approveNodeId, {
          kind: "approve",
          key: currentApprovalKey,
          generation: approvalGeneration,
          target,
        });
        decisionNodes.set(denyNodeId, {
          kind: "deny",
          key: currentApprovalKey,
          generation: approvalGeneration,
          target,
        });
      }

      modeNodes.clear();
      if (modeNodeIdsGeneration !== modeGeneration) {
        modeNodeIds.clear();
        modeNodeIdsGeneration = modeGeneration;
      }
      const modeActions = modeOptions.map((option) => {
        let nodeId = modeNodeIds.get(option.mode);
        if (nodeId === undefined) {
          nodeId = allocateNodeId();
          modeNodeIds.set(option.mode, nodeId);
        }
        modeNodes.set(nodeId, option.mode);
        return { option, nodeId };
      });

      grantNodes.clear();
      if (grantNodeIdsGeneration !== grantGeneration) {
        grantNodeIds.clear();
        grantNodeIdsGeneration = grantGeneration;
      }
      const grantActions = state.settings.grants.map((grant, index) => {
        const key = grantKey(grant);
        const cacheKey = `${index}:${key}`;
        let nodeId = grantNodeIds.get(cacheKey);
        if (nodeId === undefined) {
          nodeId = allocateNodeId();
          grantNodeIds.set(cacheKey, nodeId);
        }
        grantNodes.set(nodeId, { grant, key });
        return { grant, nodeId, key };
      });

      const dangerWarning =
        state.settings.mode === "approve-all" ? (
          <RichText
            label="approve all danger warning"
            columns={textColumns}
            wrap
            blocks={[
              {
                kind: "paragraph",
                runs: [
                  { text: "DANGER: ", tone: "danger" },
                  {
                    text: "This skips per-command human and model review only. Runtime hard denials, current authority and revocation, action binding, resource limits, and sandbox policy still apply.",
                    tone: "danger",
                  },
                ],
              },
            ]}
          />
        ) : null;
      const status = statusMessage ? (
        <RichText
          label="command approval status message"
          columns={textColumns}
          wrap
          blocks={[
            {
              kind: "paragraph",
              runs: [{ text: statusMessage, tone: statusTone }],
            },
          ]}
        />
      ) : null;
      const compactStatus = compact ? (
        <RichText
          label="compact command approval status"
          columns={textColumns}
          wrap
          blocks={[
            {
              kind: "paragraph",
              runs: [
                { text: "Mode: ", tone: "accent" },
                { text: selectedMode?.label ?? "unavailable" },
                { text: " · Decision: ", tone: "accent" },
                { text: approval ? (decisionPending ? "pending" : "awaiting you") : "none" },
                { text: " · Stop: ", tone: "accent" },
                { text: state.stopStatus || "not reported" },
              ],
            },
          ]}
        />
      ) : null;
      const details = (
        <ScrollArea
          followEnd={false}
          id={detailsNodeId}
          className={cx("col", "grow", "min-h-0", "min-w-0", "w-full")}
          style={{
            layout: {
              width: { kind: "percent", basisPoints: 10000 },
              height: { kind: "fraction", weight: 1 },
              minWidth: 0,
              minHeight: 0,
            },
          }}
          label="command approval details"
          offsetColumn={scrollColumn}
          offsetRow={scrollRow}
          scrollCommandId="command-approval.scroll"
          bindings={[approvalScrollBinding]}
        >
          {compact ? dangerWarning : null}
          <Text
            className="fg-accent bold"
            text={approval ? "Review this exact command request" : "No pending command approval"}
            tone={approval ? "accent" : "muted"}
          />
          <Text className="fg-accent bold" text="Command execution mode" tone="accent" />
          <Stack className={cx("col", "gap-1", "min-w-0")} direction="column" gap={1}>
            {modeActions.map(({ option, nodeId }) => (
              <Fragment key={nodeId}>
                <Button
                  id={nodeId}
                  label={`Select ${option.label} mode`}
                  commandId={`command-approval.mode.${option.mode}`}
                  disabled={pendingModeChange !== null}
                  variant={option.mode === state.settings.mode ? "primary" : "secondary"}
                  {...ONE_ROW_BUTTON}
                >
                  {`${option.mode === state.settings.mode ? "Selected: " : ""}${option.label}`}
                </Button>
              </Fragment>
            ))}
          </Stack>
          <RichText
            label="selected command mode explanation"
            columns={textColumns}
            wrap
            blocks={[
              {
                kind: "paragraph",
                runs: [
                  {
                    text:
                      selectedMode?.description ?? "The configured command mode is unavailable.",
                    tone: "muted",
                  },
                ],
              },
            ]}
          />
          <RichText
            label="selected command reviewer"
            columns={textColumns}
            wrap
            blocks={[
              {
                kind: "paragraph",
                text: state.settings.reviewer
                  ? `Selected independent reviewer: ${state.settings.reviewer.provider} · ${state.settings.reviewer.model}`
                  : "Selected independent reviewer: none",
              },
            ]}
          />
          {approval ? (
            <>
              <RichText
                label="admitted command mode"
                columns={textColumns}
                wrap
                blocks={[
                  {
                    kind: "paragraph",
                    text: `Mode at admission: ${modeOptions.find((option) => option.mode === approval.mode)?.label ?? "unavailable"} · Approval reason: ${approval.reason}`,
                  },
                ]}
              />
              {action ? (
                <>
                  <RichText
                    label="requested executable"
                    columns={textColumns}
                    wrap
                    blocks={[{ kind: "paragraph", text: `Executable: ${action.executable}` }]}
                  />
                  <RichText
                    label="requested command arguments"
                    columns={textColumns}
                    wrap
                    blocks={[{ kind: "paragraph", text: `Argv: ${JSON.stringify(action.argv)}` }]}
                  />
                  <RichText
                    label="requested working directory"
                    columns={textColumns}
                    wrap
                    blocks={[{ kind: "paragraph", text: `Working directory: ${action.cwd}` }]}
                  />
                  <RichText
                    label="requested environment"
                    columns={textColumns}
                    wrap
                    blocks={[
                      {
                        kind: "paragraph",
                        text:
                          action.environment.length === 0
                            ? "Environment: none"
                            : `Environment: ${JSON.stringify(action.environment)}`,
                      },
                    ]}
                  />
                  {action.redacted ? (
                    <RichText
                      label="command redaction notice"
                      columns={textColumns}
                      wrap
                      blocks={[
                        {
                          kind: "paragraph",
                          runs: [
                            {
                              text: "Sensitive command values were redacted by the runtime.",
                              tone: "muted",
                            },
                          ],
                        },
                      ]}
                    />
                  ) : null}
                  {action.truncated ? (
                    <RichText
                      label="command truncation notice"
                      columns={textColumns}
                      wrap
                      blocks={[
                        {
                          kind: "paragraph",
                          runs: [
                            {
                              text: "Command details were truncated by the runtime; review is incomplete.",
                              tone: "danger",
                            },
                          ],
                        },
                      ]}
                    />
                  ) : null}
                </>
              ) : (
                <Text
                  className="fg-danger"
                  text="Runtime command details are unavailable."
                  tone="danger"
                />
              )}
              <RichText
                label="untrusted command rationale"
                columns={textColumns}
                wrap
                blocks={[
                  {
                    kind: "paragraph",
                    runs: [
                      { text: "Untrusted rationale: ", tone: "accent" },
                      { text: approval.rationale, tone: "muted" },
                    ],
                  },
                ]}
              />
              <RichText
                label="profile identity"
                columns={textColumns}
                wrap
                blocks={[{ kind: "paragraph", text: `Profile: ${approval.execution.profileId}` }]}
              />
              <RichText
                label="run identity"
                columns={textColumns}
                wrap
                blocks={[{ kind: "paragraph", text: `Run: ${approval.execution.runId}` }]}
              />
              <RichText
                label="generation identity"
                columns={textColumns}
                wrap
                blocks={[
                  { kind: "paragraph", text: `Generation: ${approval.execution.generation}` },
                ]}
              />
              <RichText
                label="configuration revision"
                columns={textColumns}
                wrap
                blocks={[
                  {
                    kind: "paragraph",
                    text: `Configuration: ${approval.execution.configRevision}`,
                  },
                ]}
              />
              <RichText
                label="command approval binding disclosure"
                columns={textColumns}
                wrap
                blocks={[
                  {
                    kind: "paragraph",
                    text: `Call: ${approval.callId} · Action binding: ${approval.bindings.action} · Context binding: ${approval.bindings.context} · Policy binding: ${approval.bindings.policy} · Decision binding: ${approval.bindings.decision}`,
                  },
                ]}
              />
            </>
          ) : null}
          {consent?.render(textColumns, decisionPending) ?? null}
          <Stack className={cx("col", "gap-1", "min-w-0")} direction="column" gap={1}>
            <Text className="fg-accent bold" text="Command grants" tone="accent" />
            {grantActions.length === 0 ? (
              <Text className="fg-muted" text="No command grants reported." tone="muted" />
            ) : (
              grantActions.map(({ grant, nodeId, key }) => (
                <Fragment key={nodeId}>
                  <Panel
                    className={cx(
                      "col",
                      "gap-1",
                      "p-1",
                      "rounded-md",
                      "bg-raised",
                      "border-border",
                    )}
                    label={`command grant ${grant.id}`}
                  >
                    <RichText
                      label={`command grant ${grant.id} details`}
                      columns={textColumns}
                      wrap
                      blocks={[
                        {
                          kind: "paragraph",
                          text: `Grant: ${grant.id} · Executable: ${grant.executable} · Directory: ${grant.directory} · User approval required: ${grant.requireUserApproval ? "yes" : "no"} · Status: ${grant.revoked ? "revoked" : "not revoked (reported)"}`,
                        },
                      ]}
                    />
                    <Button
                      id={nodeId}
                      label={
                        grant.revoked ? `Grant ${grant.id} is revoked` : `Revoke grant ${grant.id}`
                      }
                      commandId="command-approval.grant.revoke"
                      disabled={grant.revoked || pendingGrantRevocations.has(key)}
                      variant={grant.revoked ? "ghost" : "danger"}
                      {...ONE_ROW_BUTTON}
                    >
                      {grant.revoked
                        ? `Revoked ${grant.id}`
                        : pendingGrantRevocations.has(key)
                          ? `Revoking ${grant.id}`
                          : `Revoke ${grant.id}`}
                    </Button>
                  </Panel>
                </Fragment>
              ))
            )}
          </Stack>
          {state.stopStatus ? (
            <RichText
              label="runtime stop status"
              columns={textColumns}
              wrap
              blocks={[{ kind: "paragraph", text: `Runtime Stop status: ${state.stopStatus}` }]}
            />
          ) : null}
          {compact ? status : null}
          {compactStatus}
        </ScrollArea>
      );
      const decisionProps: Pick<ButtonProps, "style"> = compact
        ? { style: { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } } }
        : {};
      const decisions =
        approval && approveNodeId && denyNodeId && !consent ? (
          <Stack
            className={cx("row", "gap-1", "min-w-0")}
            direction="row"
            gap={1}
            {...decisionProps}
          >
            <Button
              id={approveNodeId}
              label="Approve this exact command"
              commandId="command-approval.approve"
              disabled={decisionPending || !action || action.truncated}
              variant="primary"
              {...ONE_ROW_BUTTON}
            >
              Approve command
            </Button>
            <Button
              id={denyNodeId}
              label="Deny this exact command"
              commandId="command-approval.deny"
              disabled={decisionPending}
              variant="danger"
              {...ONE_ROW_BUTTON}
            >
              Deny command
            </Button>
          </Stack>
        ) : (
          (consent?.render(textColumns, decisionPending, "actions") ?? null)
        );
      // The view fills the viewport it was given, whoever gives it: a definite height lets its
      // scroll region shrink to the room it has, which a fraction under a fixed parent does not.
      if (compact) {
        return (
          <Stack
            className={cx("col", "gap-0", "bg-canvas", "grow", "min-h-0", "min-w-0", "w-full")}
            direction="column"
            gap={0}
            style={{
              layout: {
                width: { kind: "percent", basisPoints: 10000 },
                height: { kind: "cells", value: rows },
                minWidth: 0,
                minHeight: 0,
              },
            }}
            label="SyPi command approval"
            semantics={{ role: "application", name: "SyPi command approval" }}
          >
            {details}
            {decisions}
          </Stack>
        );
      }
      return (
        <AppShell
          className={cx("col", "gap-1", "bg-canvas", "grow", "min-h-0")}
          style={{ layout: { height: { kind: "cells", value: rows }, minHeight: 0 } }}
          columns={columns}
          rows={rows}
          label="SyPi command approval"
          navbar={<ApprovalHeader title="command approval" />}
          navbarLabel="command approval header"
          contentLabel="command approval review"
          statusBar={
            <StatusBar
              columns={columns}
              label="command approval status"
              items={[
                {
                  id: "mode",
                  label: "Mode",
                  value: selectedMode?.label ?? "unavailable",
                  tone: state.settings.mode === "approve-all" ? "danger" : "accent",
                },
                {
                  id: "approval",
                  label: "Decision",
                  value: approval ? (decisionPending ? "pending" : "awaiting you") : "none",
                  tone: approval ? "accent" : "muted",
                },
                {
                  id: "stop",
                  label: "Stop",
                  value: state.stopStatus || "not reported",
                  tone: "muted",
                },
              ]}
            />
          }
          statusBarLabel="command approval status bar"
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
            label="command approval settings and decision"
          >
            {dangerWarning}
            {details}
            {decisions}
            {status}
          </Panel>
        </AppShell>
      );
    },
  });

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    consent?.dispose();
    decisionNodes.clear();
    modeNodes.clear();
    modeNodeIds.clear();
    grantNodes.clear();
    grantNodeIds.clear();
    decisionButtonIds = null;
    pendingGrantRevocations.clear();
    grantAttemptGenerations.clear();
    callbackFailureMessages.clear();
    currentApprovalKey = null;
    currentApprovalDisclosureKey = null;
    currentDecisionTarget = null;
    submittedApprovalKey = null;
    decisionAttemptGeneration += 1;
    pendingModeChange = null;
    modeAttemptGeneration += 1;
    pendingScroll = null;
    scrollNodeId = null;
    state = {
      approval: null,
      settings: { mode: "always-ask", grants: [] },
      status: "",
      pendingDecision: false,
      stopStatus: "",
    };
    view.dispose();
  }

  const source = { ...view, dispose };

  function scroll(context: UIActionContext): void {
    if (
      disposed ||
      !trustedInput(context) ||
      context.commandId !== "command-approval.scroll" ||
      context.nodeId !== detailsNodeId
    ) {
      return;
    }
    scrollNodeId = context.nodeId;
    let columnDelta = 0;
    let rowDelta = 0;
    if (context.inputRoute === "keyboard") {
      const key = context.key?.toLowerCase().replaceAll("-", "");
      if (key === "pageup" || key === "pagedown" || key === "home" || key === "end") {
        pendingScroll = {
          nodeId: context.nodeId,
          kind: key === "pageup" ? "page-up" : key === "pagedown" ? "page-down" : key,
        };
        view.updateState((revision) => revision + 1);
        return;
      }
      columnDelta = key === "left" ? -1 : key === "right" ? 1 : 0;
      rowDelta = key === "up" ? -1 : key === "down" ? 1 : 0;
    } else if (context.gesture === "scroll") {
      columnDelta = context.pointer?.wheel?.deltaColumn ?? 0;
      rowDelta = context.pointer?.wheel?.deltaRow ?? context.pointer?.dy ?? 0;
    }
    if (columnDelta === 0 && rowDelta === 0) return;
    pendingScroll = { nodeId: context.nodeId, kind: "delta", columnDelta, rowDelta };
    view.updateState((revision) => revision + 1);
  }

  async function decide(kind: "approve" | "deny", context: UIActionContext): Promise<void> {
    if (disposed || !trustedInput(context)) return;
    const captured = decisionNodes.get(context.nodeId);
    const currentAction = state.approval ? displayAction(state.approval.action) : null;
    if (
      !captured ||
      captured.kind !== kind ||
      context.commandId !== `command-approval.${kind}` ||
      currentApprovalKey === null ||
      captured.key !== currentApprovalKey ||
      captured.generation !== approvalGeneration ||
      approvalKey(state.approval) !== captured.key ||
      state.pendingDecision ||
      submittedApprovalKey === captured.key ||
      (kind === "approve" && (!currentAction || currentAction.truncated))
    ) {
      return;
    }
    submittedApprovalKey = captured.key;
    const attemptGeneration = ++decisionAttemptGeneration;
    const failureKey = `decision:${captured.key}`;
    callbackFailureMessages.delete(failureKey);
    view.updateState((revision) => revision + 1);
    try {
      await actions[kind](captured.target);
    } catch {
      if (
        !disposed &&
        currentApprovalKey === captured.key &&
        submittedApprovalKey === captured.key &&
        decisionAttemptGeneration === attemptGeneration
      ) {
        callbackFailureMessages.set(failureKey, callbackFailures.decision);
        view.updateState((revision) => revision + 1);
      }
    }
  }

  async function selectMode(mode: CommandApprovalMode, context: UIActionContext): Promise<void> {
    if (
      disposed ||
      !trustedInput(context) ||
      modeNodes.get(context.nodeId) !== mode ||
      context.commandId !== `command-approval.mode.${mode}` ||
      state.settings.mode === mode ||
      pendingModeChange !== null
    ) {
      return;
    }
    const from = state.settings.mode;
    const key = JSON.stringify([from, mode]) ?? "";
    pendingModeChange = { from, to: mode, key };
    const attemptGeneration = ++modeAttemptGeneration;
    const failureKey = `mode:${key}`;
    callbackFailureMessages.delete(failureKey);
    view.updateState((revision) => revision + 1);
    try {
      await actions.selectMode(mode);
    } catch {
      if (
        !disposed &&
        pendingModeChange?.key === key &&
        state.settings.mode === from &&
        modeAttemptGeneration === attemptGeneration
      ) {
        callbackFailureMessages.set(failureKey, callbackFailures.mode);
        view.updateState((revision) => revision + 1);
      }
    }
  }

  async function revokeGrant(context: UIActionContext): Promise<void> {
    if (
      disposed ||
      !trustedInput(context) ||
      context.commandId !== "command-approval.grant.revoke"
    ) {
      return;
    }
    const captured = grantNodes.get(context.nodeId);
    if (!captured || captured.grant.revoked || pendingGrantRevocations.has(captured.key)) return;
    const current = state.settings.grants.find((grant) => grant.id === captured.grant.id);
    if (
      !current ||
      current.revoked ||
      !sameGrant(current, captured.grant) ||
      grantKey(current) !== captured.key
    ) {
      return;
    }
    pendingGrantRevocations.add(captured.key);
    const attemptGeneration = ++grantAttemptGeneration;
    grantAttemptGenerations.set(captured.key, attemptGeneration);
    const failureKey = `grant:${captured.key}`;
    callbackFailureMessages.delete(failureKey);
    view.updateState((revision) => revision + 1);
    try {
      await actions.revokeGrant(captured.grant.id);
    } catch {
      const stillCurrent = state.settings.grants.find((grant) => grant.id === captured.grant.id);
      if (
        !disposed &&
        pendingGrantRevocations.has(captured.key) &&
        grantAttemptGenerations.get(captured.key) === attemptGeneration &&
        stillCurrent !== undefined &&
        !stillCurrent.revoked &&
        grantKey(stillCurrent) === captured.key
      ) {
        callbackFailureMessages.set(failureKey, callbackFailures.grant);
        view.updateState((revision) => revision + 1);
      }
    }
  }

  return {
    source,
    /** The Deny button while a decision is pending: the safe place for focus. */
    decisionFocusNodeId(): string | null {
      if (disposed || !state.approval) return null;
      if (consent) return consent.focusNodeId();
      ensureDecisionIds();
      return decisionButtonIds?.deny ?? null;
    },
    actions: {
      ...consent?.actions,
      "command-approval.approve": (context: UIActionContext) => decide("approve", context),
      "command-approval.deny": (context: UIActionContext) => decide("deny", context),
      "command-approval.scroll": scroll,
      "command-approval.mode.always-ask": (context: UIActionContext) =>
        selectMode("always-ask", context),
      "command-approval.mode.auto-approve": (context: UIActionContext) =>
        selectMode("auto-approve", context),
      "command-approval.mode.approve-all": (context: UIActionContext) =>
        selectMode("approve-all", context),
      "command-approval.grant.revoke": revokeGrant,
    },
    update(next: CommandApprovalViewState, options: CommandApprovalViewUpdateOptions = {}): void {
      if (disposed) return;
      const reconciled = options.reconciled === true;
      const nextApprovalKey = approvalKey(next.approval);
      const nextDisclosureKey = approvalDisclosureKey(next.approval);
      if (nextApprovalKey !== currentApprovalKey) {
        if (currentApprovalKey !== null) {
          callbackFailureMessages.delete(`decision:${currentApprovalKey}`);
        }
        currentApprovalKey = nextApprovalKey;
        currentApprovalDisclosureKey = nextDisclosureKey;
        currentDecisionTarget = next.approval ? capturedTarget(next.approval) : null;
        approvalGeneration += 1;
        submittedApprovalKey = null;
        decisionAttemptGeneration += 1;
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
        approvalGeneration += 1;
        if (disclosureChanged) {
          scrollColumn = 0;
          scrollRow = 0;
          scrollNodeId = null;
          pendingScroll = null;
        }
      }
      if (reconciled && nextApprovalKey !== null) {
        if (submittedApprovalKey === nextApprovalKey) {
          submittedApprovalKey = null;
          callbackFailureMessages.delete(`decision:${nextApprovalKey}`);
        }
        decisionAttemptGeneration += 1;
        approvalGeneration += 1;
      }

      if (next.settings.mode !== currentMode) {
        currentMode = next.settings.mode;
        modeGeneration += 1;
      }
      if (pendingModeChange) {
        const { from, to, key } = pendingModeChange;
        if (next.settings.mode === to || next.settings.mode !== from || reconciled) {
          pendingModeChange = null;
          modeAttemptGeneration += 1;
          callbackFailureMessages.delete(`mode:${key}`);
          modeGeneration += 1;
        }
      }
      if (reconciled) modeGeneration += 1;

      const nextGrantKeys = new Set(next.settings.grants.map(grantKey));
      for (const key of pendingGrantRevocations) {
        if (!nextGrantKeys.has(key)) {
          pendingGrantRevocations.delete(key);
          grantAttemptGenerations.delete(key);
          callbackFailureMessages.delete(`grant:${key}`);
        } else if (reconciled) {
          pendingGrantRevocations.delete(key);
          grantAttemptGenerations.delete(key);
          callbackFailureMessages.delete(`grant:${key}`);
          grantGeneration += 1;
        }
      }
      const nextGrantsKey = JSON.stringify(next.settings.grants) ?? "";
      if (nextGrantsKey !== currentGrantsKey) {
        currentGrantsKey = nextGrantsKey;
        grantGeneration += 1;
      }
      state = next;
      consent?.update(
        currentDecisionTarget,
        JSON.stringify([currentApprovalKey, currentApprovalDisclosureKey]),
        next.pendingDecision,
        reconciled,
      );
      view.updateState((revision) => revision + 1);
    },
    dispose,
  };
}

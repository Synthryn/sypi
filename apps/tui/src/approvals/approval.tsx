/** @jsxImportSource sytui */

import { createAppSource, type AppSource } from "sytui";
import { AppShell, Button, Panel, Stack, StatusBar, Text, cx } from "sytui/ui";
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application.ts";

export interface FileApprovalState {
  readonly approval: PrivateRuntimeApproval | null;
  readonly status: string;
  readonly pendingDecision: boolean;
}

/** Shows the runtime-bound file target and exact replacement before a user decision. */
export function createFileApprovalView(
  initial: FileApprovalState,
  actions: { readonly approve: () => void; readonly deny: () => void },
) {
  let state = initial;
  const appSource = createAppSource({
    initialState: 0,
    render: (_revision, context) => {
      const columns = context?.viewport.columns ?? 80;
      const rows = context?.viewport.rows ?? 24;
      const approval = state.approval;
      const compact = columns <= 40 || rows <= 20;
      return (
        <AppShell
          className={cx("col", "gap-1", "bg-canvas")}
          columns={columns}
          rows={rows}
          label="SyPi file approval"
          navbar={
            <Stack className={cx("row", "gap-1", "bg-raised")} direction="row" gap={1}>
              <Text className="fg-accent bold" text="SyPi" tone="accent" />
              <Text className="fg-muted" text="file approval" tone="muted" />
            </Stack>
          }
          navbarLabel="approval header"
          contentLabel="approval review"
          statusBar={
            <StatusBar
              columns={columns}
              label="approval status"
              items={[
                {
                  id: "approval",
                  label: "file edit",
                  value: approval
                    ? state.pendingDecision
                      ? "decision pending"
                      : "awaiting you"
                    : "none",
                  tone: approval ? "accent" : "muted",
                },
              ]}
            />
          }
          statusBarLabel="approval status bar"
        >
          <Panel
            className={cx(
              "col",
              compact ? undefined : "gap-1",
              "p-1",
              "bg-surface",
              "border-border",
              "grow",
            )}
            label="requested file change"
          >
            <Text
              className="fg-accent bold"
              text={approval ? "Review the requested file change" : "No pending file approval"}
              tone={approval ? "accent" : "muted"}
            />
            {approval ? (
              <>
                <Text text={`File: ${approval.resourcePath}`} />
                <Text text={`Workspace path: ${approval.path}`} />
                <Text
                  className="fg-muted"
                  text={`Profile: ${approval.execution.profileId}`}
                  tone="muted"
                />
                <Text className="fg-muted" text={`Run: ${approval.execution.runId}`} tone="muted" />
                <Text
                  className="fg-muted"
                  text={`Generation: ${approval.execution.generation}`}
                  tone="muted"
                />
                <Text
                  className="fg-muted"
                  text={`Current file revision: ${approval.expectedRevision}`}
                  tone="muted"
                />
                <Text
                  className="fg-muted"
                  text={`Replacement digest: ${approval.replacementDigest}`}
                  tone="muted"
                />
                <Text className="fg-accent bold" text="Requested replacement" tone="accent" />
                <Panel
                  className={cx("col", "p-1", "bg-raised", "border-border", "grow")}
                  label="replacement content"
                >
                  <Text text={approval.replacement} />
                </Panel>
                <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                  <Button
                    label="Approve this file edit"
                    commandId="approval.approve"
                    disabled={state.pendingDecision}
                    className="bg-accent fg-text"
                  >
                    Approve edit
                  </Button>
                  <Button
                    label="Deny this file edit"
                    commandId="approval.deny"
                    disabled={state.pendingDecision}
                    className="bg-raised"
                  >
                    Deny
                  </Button>
                </Stack>
              </>
            ) : null}
            {state.status ? (
              <Text text={state.status} tone={state.pendingDecision ? "accent" : "muted"} />
            ) : null}
          </Panel>
        </AppShell>
      );
    },
  });
  const source: AppSource<number> = {
    getSnapshot: () => appSource.getSnapshot(),
    subscribe: (listener) => appSource.subscribe(listener),
    render: (revision, context) => appSource.render(revision, context),
    dispose: () => appSource.dispose(),
  };
  return {
    source,
    actions: { "approval.approve": actions.approve, "approval.deny": actions.deny },
    update(next: FileApprovalState): void {
      state = next;
      appSource.updateState((revision) => revision + 1);
    },
    dispose(): void {
      source.dispose();
    },
  };
}

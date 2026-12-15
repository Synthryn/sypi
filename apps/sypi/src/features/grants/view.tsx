import { ConfirmDialog } from "../confirm-dialog.tsx";
import { useEffect, type ReactElement } from "react";
import type { GrantRecord } from "../../runtime/grants.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Loading,
  Notice,
  Row,
  testIdKey,
} from "../../ui/index.ts";
import { SheetPage } from "../sheet-page.tsx";
import { describeName, describeScope, describeSelector, describeSource } from "./describe.ts";
import type { Grants } from "./model.ts";
import type { ToolSwitches } from "./tool-switches.ts";
import { ToolsCard } from "./tools-card.tsx";
import { UnattendedCard } from "./unattended.tsx";

/** One permission entry: what it allows, where, its status and source; revoke while it is in effect. */
export function GrantCard({
  grant,
  onRevoke,
}: {
  readonly grant: GrantRecord;
  readonly onRevoke?: (grant: GrantRecord) => void;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.grants;
  const ascii = config.appearance.ascii;
  const active = grant.status === "active";
  // Permission ids differ per home: the rows are named by what they allow and where.
  const key = testIdKey(
    `${describeSelector(grant.selector, labels)} ${describeScope(grant, labels)}`,
  );
  const sep = ascii ? " - " : " \u00b7 ";
  const sourceText = ascii
    ? describeSource(grant, labels).replaceAll("\u00b7", "-")
    : describeSource(grant, labels);
  return (
    <Card compact>
      <Row wrap gap={1}>
        <span data-testid={`grants-row-${key}`} className="text-ink break-words flex-1 min-w-0">
          {describeSelector(grant.selector, labels)}
        </span>
        <Badge tone={active ? "success" : "muted"}>
          {active ? labels.activeLabel : labels.revokedLabel}
        </Badge>
      </Row>
      <span className="text-subtle break-words">
        {`${describeScope(grant, labels)}${sep}${sourceText}`}
      </span>
      {active && onRevoke !== undefined && (
        <Row wrap gap={1}>
          <Button
            testId={`grants-revoke-${key}`}
            size="compact"
            variant="destructive"
            refocus
            label={fill(labels.revokeLabel, { name: describeName(grant.selector), id: grant.id })}
            onPress={() => onRevoke(grant)}
          />
        </Row>
      )}
    </Card>
  );
}

/** The permissions in effect for a profile, newest listing from the runtime, with revoke. */
export function GrantsManager({
  grants,
  tools,
  onClose,
}: {
  readonly grants: Grants;
  readonly tools: ToolSwitches;
  readonly onClose?: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.grants;
  const ascii = config.appearance.ascii;
  const state = useStore(grants.state, (s) => s);
  useEffect(() => {
    void grants.refresh();
  }, [grants]);
  const all = state.view?.grants ?? [];
  const activeCount = all.filter((grant) => grant.status === "active").length;
  const shown = labels.showRevoked ? all : all.filter((grant) => grant.status === "active");
  const listed = shown.slice(0, labels.listLimit);
  const loading = state.status === "loading" && state.view === undefined;
  const failed = state.status === "failed" && state.view === undefined;
  const empty = shown.length === 0 && state.status === "ready";
  return (
    <div
      className={`flex flex-col ${theme.spacing[config.density].gap} py-1 ${theme.typography.body}`}
    >
      <Row wrap gap={1}>
        {onClose === undefined && (
          <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
            {labels.title}
          </span>
        )}
        <div className="flex-1" />
        {/* Words, not an icon alone: keeps the button clear without hover tooltips. */}
        <Button
          icon="refresh"
          variant="quiet"
          size="compact"
          iconOnly={false}
          label={labels.refreshLabel}
          onPress={() => void grants.refresh()}
        />
      </Row>
      {state.profileId !== undefined && (
        <span className="text-subtle break-words">
          {fill(labels.profileLine, { profile: state.profileName ?? state.profileId })}
        </span>
      )}
      {failed && state.error !== undefined && (
        <ErrorState
          title={labels.title}
          detail={state.error}
          retryLabel={labels.refreshLabel}
          onRetry={() => void grants.refresh()}
        />
      )}
      {!failed && state.error !== undefined && <Notice tone="danger">{state.error}</Notice>}
      {state.notice !== undefined && <Notice tone="success">{state.notice}</Notice>}
      {state.view?.legacySources
        .filter((legacy) => legacy.status === "configured")
        .map((legacy) => (
          <Notice key={legacy.sourceId} tone="warning">
            {fill(labels.legacyLine, {
              executable: legacy.executable,
              directory: legacy.directory === "." ? labels.legacyWorkspace : legacy.directory,
            })}
          </Notice>
        ))}
      {labels.allowForgetAll && (
        <Row wrap gap={1}>
          <Button
            testId="grants-forget-all"
            size="compact"
            variant="destructive"
            iconOnly={false}
            refocus
            // Nothing in force: nothing to forget, so the button stays disabled instead of doing nothing.
            disabled={activeCount === 0}
            label={labels.forgetAllLabel}
            onPress={grants.requestForget}
          />
        </Row>
      )}
      {loading && (
        <Loading label={ascii ? "Loading permissions..." : "Loading permissions\u2026"} />
      )}
      {empty && <EmptyState icon="shield" title={labels.emptyLabel} hint={labels.emptyHint} />}
      {listed.map((grant) => (
        <GrantCard key={grant.id} grant={grant} onRevoke={(row) => void grants.revoke(row)} />
      ))}
      {shown.length > listed.length && (
        <span className="text-subtle">
          {fill(labels.moreLabel, { count: shown.length - listed.length })}
        </span>
      )}
      <ToolsCard tools={tools} />
      <UnattendedCard grants={grants} />
      <ConfirmDialog
        isOpen={state.forgetting}
        title={labels.forgetAllLabel}
        message={fill(labels.forgetAllQuestion, { count: activeCount })}
        confirm={labels.forgetConfirmLabel}
        cancel={labels.forgetKeepLabel}
        tone="danger"
        width={64}
        testId="grants-forget-dialog"
        onConfirm={() => void grants.confirmForget()}
        onClose={grants.cancelForget}
      />
    </div>
  );
}

export function GrantsSheet({
  grants,
  tools,
}: {
  readonly grants: Grants;
  readonly tools: ToolSwitches;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.grants;
  const open = useStore(grants.state, (s) => s.open);
  if (!open) return null;
  return (
    <SheetPage
      label="Permissions"
      title={labels.title}
      closeLabel={labels.closeLabel}
      onClose={grants.close}
    >
      <GrantsManager grants={grants} tools={tools} onClose={grants.close} />
    </SheetPage>
  );
}

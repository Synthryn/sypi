import { useEffect, type ReactElement } from "react";
import type { GrantRecord } from "../../runtime/grants.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Card, Row } from "../extensions/kit.tsx";
import { describeName, describeScope, describeSelector, describeSource } from "./describe.ts";
import { UnattendedCard } from "./unattended.tsx";
import { ToolsCard } from "./tools-card.tsx";
import type { ToolSwitches } from "./tool-switches.ts";
import { SheetPage } from "../sheet-page.tsx";
import { Chip } from "../../ui/surfaces.tsx";
import { EmptyState } from "../ui.tsx";
import { Button } from "../../ui/button.tsx";
import type { Grants } from "./model.ts";
import { testIdKey } from "../../ui/test-id.ts";
import { fill } from "../../text/template.ts";

/** One grant: what it allows, where, its status and source; revoke while it is in effect. */
export function GrantCard({
  grant,
  onRevoke,
}: {
  readonly grant: GrantRecord;
  readonly onRevoke?: (grant: GrantRecord) => void;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.grants;
  const active = grant.status === "active";
  // Grant ids differ per home: the rows are named by what they allow and where.
  const key = testIdKey(
    `${describeSelector(grant.selector, labels)} ${describeScope(grant, labels)}`,
  );
  return (
    <Card>
      <Row>
        <span data-testid={`grants-row-${key}`} className="text-ink break-words flex-1">
          {describeSelector(grant.selector, labels)}
        </span>
        <Chip
          tone={active ? "success" : "neutral"}
          text={active ? labels.activeLabel : labels.revokedLabel}
        />
      </Row>
      <span className="text-subtle break-words">
        {describeScope(grant, labels)} {"\u00b7"} {describeSource(grant, labels)}
      </span>
      {active && onRevoke !== undefined && (
        <Row>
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

/** The grants in effect for a profile, newest listing from the runtime, with revoke. */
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
  const state = useStore(grants.state, (s) => s);
  useEffect(() => {
    void grants.refresh();
  }, [grants]);
  const all = state.view?.grants ?? [];
  const shown = labels.showRevoked ? all : all.filter((grant) => grant.status === "active");
  const listed = shown.slice(0, labels.listLimit);
  const empty = shown.length === 0 && state.status === "ready";
  return (
    <div
      className={`flex flex-col ${theme.spacing[config.density].gap} py-1 ${theme.typography.body}`}
    >
      <Row>
        {onClose === undefined && (
          <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
            {labels.title}
          </span>
        )}
        <div className="flex-1" />
        {/* Words, not an icon alone: an icon button opens a tooltip on focus that swallows Esc, so the sheet would not close from the keyboard. */}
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
      {state.error !== undefined && <span className="text-danger break-words">{state.error}</span>}
      {state.notice !== undefined && <span className="text-success">{state.notice}</span>}
      {state.view?.legacySources
        .filter((legacy) => legacy.status === "configured")
        .map((legacy) => (
          <span key={legacy.sourceId} className="text-warning break-words">
            {fill(labels.legacyLine, {
              executable: legacy.executable,
              directory: legacy.directory === "." ? labels.legacyWorkspace : legacy.directory,
            })}
          </span>
        ))}
      {labels.allowForgetAll && (
        <Row>
          {state.forgetting ? (
            <>
              <span className="text-danger break-words flex-1">
                {fill(labels.forgetAllQuestion, {
                  count: all.filter((grant) => grant.status === "active").length,
                })}
              </span>
              <Button
                testId="grants-forget-confirm"
                size="compact"
                variant="destructive"
                refocus
                label={labels.forgetConfirmLabel}
                onPress={() => void grants.confirmForget()}
              />
              <Button
                testId="grants-forget-keep"
                size="compact"
                refocus
                label={labels.forgetKeepLabel}
                onPress={grants.cancelForget}
              />
            </>
          ) : (
            <Button
              testId="grants-forget-all"
              size="compact"
              variant="destructive"
              iconOnly={false}
              refocus
              // Nothing in force: nothing to forget, so the button says so instead of doing nothing.
              disabled={!all.some((grant) => grant.status === "active")}
              label={labels.forgetAllLabel}
              onPress={grants.requestForget}
            />
          )}
        </Row>
      )}
      {empty && <EmptyState title={labels.emptyLabel} text={labels.emptyHint} />}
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

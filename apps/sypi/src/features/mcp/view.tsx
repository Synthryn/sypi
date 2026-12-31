import { ConfirmDialog } from "../confirm-dialog.tsx";
import { useEffect, useState, type ReactElement } from "react";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import type { McpConfig } from "../../config/domains/mcp.ts";
import type { McpServerView } from "../../runtime/mcp.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { GrantButton } from "../../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../../ui/grant-text.tsx";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Loading,
  Notice,
  Row,
  StatusDot,
  type Tone,
} from "../../ui/index.ts";
import { SheetPage } from "../sheet-page.tsx";
import type { McpContext } from "./context.ts";
import { Carried, Extras } from "./fields-view.tsx";
import { McpServerForm } from "./form-view.tsx";
import { launchLine } from "./launch.ts";
import type { Mcp } from "./model.ts";
import { SignInButtons, SignInPanel, SignInStatus } from "./oauth-view.tsx";
import { ProjectFileList } from "./project-file-view.tsx";
import { SectionHeader } from "../../ui/surfaces.tsx";

const statusText = (server: McpServerView, labels: McpConfig): string =>
  !server.enabled
    ? labels.offLabel
    : {
        connected: labels.connectedLabel,
        connecting: labels.connectingLabel,
        disconnected: labels.disconnectedLabel,
        unavailable: labels.unavailableLabel,
      }[server.status];

const statusTone = (server: McpServerView): Tone =>
  !server.enabled
    ? "muted"
    : (
        {
          connected: "success",
          connecting: "info",
          disconnected: "muted",
          unavailable: "danger",
        } as const
      )[server.status];

function Server({
  mcp,
  server,
  testing,
  onBrowse,
}: {
  readonly mcp: Mcp;
  readonly server: McpServerView;
  readonly testing: boolean;
  /** Opens the server's resources and prompts; absent without MCP context. */
  readonly onBrowse: (() => void) | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.mcp;
  const { transport, enabled } = server;
  const [expanded, setExpanded] = useState(false);
  // A running test answers inside the details, so they stay open for it.
  const open = expanded || testing;
  // One that is off can be turned on from here, so all that it starts or reaches is on the card.
  const whole = open || !enabled;
  const { name, scope, envSet, headersSet, hasSecret } = server;
  const gate = useGrantGate(
    JSON.stringify([enabled, name, scope, transport, envSet, headersSet, hasSecret]),
  );
  const tone = statusTone(server);
  return (
    <Card compact>
      <GrantText gate={gate}>
        <Row wrap gap={1}>
          <StatusDot tone={tone} pulse={enabled && server.status === "connecting"} />
          <span className={`text-ink break-words ${theme.typography.strong}`}>
            {showForApproval(name)}
          </span>
          <Badge tone={tone}>{statusText(server, labels)}</Badge>
          <Badge tone="muted">{fill(labels.scopeLabel, { scope })}</Badge>
          {hasSecret && <Badge tone="muted">{labels.tokenSet}</Badge>}
          <SignInStatus server={server} />
          {transport.kind === "stdio" && (transport.env ?? []).length > 0 && (
            <Badge tone="muted">
              {fill(labels.envCount, { count: (transport.env ?? []).length })}
            </Badge>
          )}
        </Row>
        <span className={`text-subtle ${whole ? "break-words" : "truncate"}`}>
          {transport.kind === "stdio"
            ? launchLine(transport.command, transport.argv)
            : showForApproval(transport.url)}
        </span>
        {whole && <Carried server={server} />}
      </GrantText>
      <Row wrap gap={1}>
        <GrantButton
          testId={`mcp-toggle-${server.id}`}
          size="compact"
          variant="secondary"
          rest={!enabled && gate.rest}
          label={enabled ? labels.disableLabel : labels.enableLabel}
          onPress={() =>
            enabled
              ? void mcp.setEnabled(server.id, false)
              : gate.allow(() => void mcp.setEnabled(server.id, true))
          }
        />
        <Button
          testId={`mcp-details-${server.id}`}
          size="compact"
          variant="secondary"
          label={open ? labels.hideDetailsLabel : labels.detailsLabel}
          onPress={() => setExpanded(!open)}
        />
        <SignInButtons mcp={mcp} server={server} />
      </Row>
      <SignInPanel mcp={mcp} server={server} />
      {open && <Details mcp={mcp} server={server} testing={testing} onBrowse={onBrowse} />}
    </Card>
  );
}

function Details({
  mcp,
  server,
  testing,
  onBrowse,
}: {
  readonly mcp: Mcp;
  readonly server: McpServerView;
  readonly testing: boolean;
  readonly onBrowse: (() => void) | undefined;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.mcp;
  const shown = server.tools.slice(0, labels.maxTools);
  const more = server.tools.length - shown.length;
  return (
    <>
      <Extras server={server} />
      {testing ? (
        <Loading label={labels.testing} />
      ) : shown.length === 0 ? (
        <span className="text-subtle">{labels.noToolsLabel}</span>
      ) : (
        <div className="flex flex-col">
          <SectionHeader title={fill(labels.toolsLabel, { count: server.tools.length })} />
          <span className="text-ink break-words">
            {shown.join(", ") + (more > 0 ? `, ${fill(labels.moreTools, { count: more })}` : "")}
          </span>
        </div>
      )}
      <Row wrap gap={1}>
        <Button
          testId={`mcp-test-${server.id}`}
          size="compact"
          variant="secondary"
          label={labels.testLabel}
          onPress={() => void mcp.test(server.id)}
        />
        {onBrowse !== undefined && server.enabled && (
          <Button
            testId={`mcp-browse-${server.id}`}
            size="compact"
            variant="secondary"
            label={config.mcpContext.browseLabel}
            onPress={onBrowse}
          />
        )}
        <Button
          testId={`mcp-edit-${server.id}`}
          size="compact"
          variant="secondary"
          label={labels.editLabel}
          onPress={() => mcp.startEdit(server.id)}
        />
        <Button
          testId={`mcp-remove-${server.id}`}
          size="compact"
          variant="destructive"
          label={labels.removeLabel}
          onPress={() => void mcp.remove(server.id)}
        />
      </Row>
    </>
  );
}

export function McpManager({
  mcp,
  context,
  onClose,
}: {
  readonly mcp: Mcp;
  readonly context?: McpContext | undefined;
  readonly onClose?: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.mcp;
  const ascii = config.appearance.ascii;
  const state = useStore(mcp.state, (s) => s);
  useEffect(() => {
    // The workspace file is asked for once the listing answered: the runtime may attach meanwhile.
    void mcp.refresh().then(() => mcp.projectFile?.load());
  }, [mcp]);
  // The empty state carries the add button itself. It stays while the form is open, so the
  // focused button is not removed from under the keyboard.
  const none = state.servers.length === 0;
  const empty = none && state.status === "ready";
  const failed = none && state.status === "failed";
  const loading = none && state.status === "loading";
  const confirmingServer =
    state.confirming === undefined
      ? undefined
      : state.servers.find((server) => server.id === state.confirming);
  return (
    <div
      className={`flex flex-col ${theme.spacing[config.density].gap} ${onClose === undefined ? "" : "px-2"}`}
    >
      <Row wrap gap={1}>
        {onClose === undefined && (
          <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
            {labels.title}
          </span>
        )}
        <div className="flex-1" />
        {!none && (
          <Button
            testId="mcp-add"
            autoFocus
            size="compact"
            variant="primary"
            label={labels.addLabel}
            onPress={mcp.startAdd}
          />
        )}
      </Row>
      {failed && state.error !== undefined && (
        <ErrorState title={labels.title} detail={state.error} onRetry={() => void mcp.refresh()} />
      )}
      {!failed && state.error !== undefined && <Notice tone="danger">{state.error}</Notice>}
      {state.form !== undefined && (
        <McpServerForm
          mcp={mcp}
          form={state.form}
          server={state.servers.find((server) => server.id === state.form?.id)}
        />
      )}
      {loading && (
        <Loading label={ascii ? "Loading MCP servers..." : "Loading MCP servers\u2026"} />
      )}
      {empty && (
        <EmptyState
          icon="plug"
          title={labels.emptyLabel}
          hint={labels.emptyHint}
          action={
            <Button
              testId="mcp-add"
              size="compact"
              variant="primary"
              label={labels.addLabel}
              onPress={mcp.startAdd}
            />
          }
        />
      )}
      {state.servers.map((server) => (
        <Server
          key={server.id}
          mcp={mcp}
          server={server}
          testing={state.testing === server.id}
          onBrowse={context === undefined ? undefined : () => context.open(server.id)}
        />
      ))}
      {mcp.projectFile !== undefined && <ProjectFileList projectFile={mcp.projectFile} />}
      {confirmingServer !== undefined && (
        <ConfirmDialog
          isOpen
          title={labels.removeLabel}
          message={fill(labels.removeQuestion, { name: confirmingServer.name })}
          confirm={labels.removeYes}
          cancel={labels.cancelLabel}
          tone="danger"
          testId={`mcp-remove-dialog-${confirmingServer.id}`}
          onConfirm={() => void mcp.remove(confirmingServer.id)}
          onClose={mcp.cancelRemove}
        />
      )}
    </div>
  );
}

export function McpSheet({
  mcp,
  context,
}: {
  readonly mcp: Mcp;
  readonly context?: McpContext | undefined;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.mcp;
  const open = useStore(mcp.state, (s) => s.open);
  if (!open) return null;
  return (
    <SheetPage
      label="MCP servers"
      title={labels.title}
      closeLabel={labels.closeLabel}
      onClose={mcp.close}
    >
      <McpManager mcp={mcp} context={context} onClose={mcp.close} />
    </SheetPage>
  );
}

import { useEffect, useState, type ReactElement } from "react";
import type { McpConfig } from "../../config/domains/mcp.ts";
import { offeredTools, type McpServerView } from "../../runtime/mcp.ts";
import { graphemes } from "../../text/graphemes.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Card, Field, Heading, Row } from "../extensions/kit.tsx";
import type { McpContext } from "./context.ts";
import { joinArgs, type Mcp, type McpForm } from "./model.ts";
import { SheetPage } from "../sheet-page.tsx";
import { EmptyState } from "../ui.tsx";
import { Extras, Headers, Limits } from "./fields-view.tsx";
import { ProjectFileList } from "./project-file-view.tsx";
import { SignInButtons, SignInPanel, SignInStatus } from "./oauth-view.tsx";
import { fill } from "../../text/template.ts";
import { Chip, type Tone } from "../../ui/surfaces.tsx";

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
    ? "neutral"
    : (
        {
          connected: "success",
          connecting: "info",
          disconnected: "neutral",
          unavailable: "danger",
        } as const
      )[server.status];

/** The variables a command server starts with: names shown, values only ever as masks. */
function Env({
  mcp,
  form,
  stored,
}: {
  readonly mcp: Mcp;
  readonly form: McpForm;
  readonly stored: readonly string[];
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.mcp;
  return (
    <div className="flex flex-col">
      <Heading>{labels.envHeading}</Heading>
      {form.env.map((entry) => (
        <Row key={entry.name}>
          <span className="text-ink">{entry.name}</span>
          <span className="text-subtle">
            {entry.value !== undefined
              ? labels.maskGlyph.repeat(graphemes(entry.value).length)
              : stored.includes(entry.name)
                ? labels.envKeep
                : labels.envEmpty}
          </span>
          <Btn label={labels.envRemoveLabel} onClick={() => mcp.removeEnv(entry.name)} />
        </Row>
      ))}
      <Row>
        <Field
          placeholder={labels.envNamePlaceholder}
          value={form.envName}
          onChange={(envName) => mcp.patchForm({ envName })}
        />
        <Field
          placeholder={labels.envValuePlaceholder}
          value={labels.maskGlyph.repeat(graphemes(form.envValue).length)}
          onChange={mcp.editEnvValue}
        />
        <Btn label={labels.envAddLabel} onClick={mcp.addEnv} />
      </Row>
    </div>
  );
}

function Form({
  mcp,
  form,
  server,
}: {
  readonly mcp: Mcp;
  readonly form: McpForm;
  /** The server being edited, for its stored values and tools. */
  readonly server: McpServerView | undefined;
}): ReactElement {
  const stored = server?.envSet ?? [];
  const { config } = useEnvironment();
  const labels = config.mcp;
  return (
    <Card>
      <Field
        autoFocus
        placeholder={labels.namePlaceholder}
        value={form.name}
        onChange={(name) => mcp.patchForm({ name })}
      />
      {form.mode === "new" && (
        <Field
          placeholder={labels.idPlaceholder}
          value={form.id}
          onChange={(id) => mcp.patchForm({ id })}
        />
      )}
      <Row>
        <Btn
          accent={form.kind === "stdio"}
          label={labels.stdioLabel}
          onClick={() => mcp.patchForm({ kind: "stdio" })}
        />
        <Btn
          accent={form.kind === "remote"}
          label={labels.remoteLabel}
          onClick={() => mcp.patchForm({ kind: "remote" })}
        />
      </Row>
      {form.kind === "stdio" ? (
        <>
          <Field
            placeholder={labels.commandPlaceholder}
            value={form.command}
            onChange={(command) => mcp.patchForm({ command })}
          />
          <Field
            placeholder={labels.argsPlaceholder}
            value={form.args}
            onChange={(args) => mcp.patchForm({ args })}
          />
          <Env mcp={mcp} form={form} stored={stored} />
        </>
      ) : (
        <>
          <Field
            placeholder={labels.urlPlaceholder}
            value={form.url}
            onChange={(url) => mcp.patchForm({ url })}
          />
          <Row>
            <Field
              placeholder={form.hasSecret ? labels.tokenKeep : labels.tokenPlaceholder}
              value={labels.maskGlyph.repeat(graphemes(form.secret ?? "").length)}
              onChange={mcp.editSecret}
            />
            {form.hasSecret && <Btn label={labels.removeTokenLabel} onClick={mcp.removeSecret} />}
          </Row>
          <Headers mcp={mcp} form={form} stored={server?.headersSet ?? []} />
        </>
      )}
      <Limits mcp={mcp} form={form} tools={server === undefined ? [] : offeredTools(server)} />
      <div className="mt-row-1">
        <Row>
          <Btn accent label={labels.saveLabel} onClick={() => void mcp.save()} />
          <Btn label={labels.cancelLabel} onClick={mcp.cancelForm} />
        </Row>
      </div>
    </Card>
  );
}

function Server({
  mcp,
  server,
  confirming,
  testing,
  onBrowse,
}: {
  readonly mcp: Mcp;
  readonly server: McpServerView;
  readonly confirming: boolean;
  readonly testing: boolean;
  /** Opens the server's resources and prompts; absent without MCP context. */
  readonly onBrowse: (() => void) | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.mcp;
  const { transport } = server;
  const [expanded, setExpanded] = useState(false);
  // A running test or a pending removal answers inside the details, so they stay open for it.
  const open = expanded || testing || confirming;
  return (
    <Card>
      <Row>
        <span className={`text-ink ${theme.typography.strong}`}>{server.name}</span>
        <Chip text={statusText(server, labels)} tone={statusTone(server)} />
        <Chip text={fill(labels.scopeLabel, { scope: server.scope })} />
        {server.hasSecret && <Chip text={labels.tokenSet} />}
        <SignInStatus server={server} />
        {transport.kind === "stdio" && (transport.env ?? []).length > 0 && (
          <Chip text={fill(labels.envCount, { count: (transport.env ?? []).length })} />
        )}
      </Row>
      <span className={`text-subtle ${open ? "break-words" : "truncate"}`}>
        {transport.kind === "stdio"
          ? `${transport.command} ${joinArgs(transport.argv)}`.trim()
          : transport.url}
      </span>
      <Row>
        <Btn
          testId={`mcp-toggle-${server.id}`}
          label={server.enabled ? labels.disableLabel : labels.enableLabel}
          onClick={() => void mcp.setEnabled(server.id, !server.enabled)}
        />
        <Btn
          testId={`mcp-details-${server.id}`}
          label={open ? labels.hideDetailsLabel : labels.detailsLabel}
          onClick={() => setExpanded(!open)}
        />
        <SignInButtons mcp={mcp} server={server} />
      </Row>
      <SignInPanel mcp={mcp} server={server} />
      {open && (
        <Details
          mcp={mcp}
          server={server}
          confirming={confirming}
          testing={testing}
          onBrowse={onBrowse}
        />
      )}
    </Card>
  );
}

/** What a server card opens to: its variables, sign-in, tools, and the actions that change it. */
function Details({
  mcp,
  server,
  confirming,
  testing,
  onBrowse,
}: {
  readonly mcp: Mcp;
  readonly server: McpServerView;
  readonly confirming: boolean;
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
        <span className="text-subtle">{labels.testing}</span>
      ) : shown.length === 0 ? (
        <span className="text-subtle">{labels.noToolsLabel}</span>
      ) : (
        <div className="flex flex-col">
          <Heading>{fill(labels.toolsLabel, { count: server.tools.length })}</Heading>
          <span className="text-ink break-words">
            {shown.join(", ") + (more > 0 ? `, ${fill(labels.moreTools, { count: more })}` : "")}
          </span>
        </div>
      )}
      {confirming ? (
        <Row>
          <span className="text-warning">{fill(labels.removeQuestion, { name: server.name })}</span>
          <Btn
            accent
            testId={`mcp-remove-yes-${server.id}`}
            label={labels.removeYes}
            onClick={() => void mcp.remove(server.id)}
          />
          <Btn
            testId={`mcp-remove-cancel-${server.id}`}
            label={labels.cancelLabel}
            onClick={mcp.cancelRemove}
          />
        </Row>
      ) : (
        <Row>
          <Btn
            testId={`mcp-test-${server.id}`}
            label={labels.testLabel}
            onClick={() => void mcp.test(server.id)}
          />
          {onBrowse !== undefined && server.enabled && (
            <Btn
              testId={`mcp-browse-${server.id}`}
              label={config.mcpContext.browseLabel}
              onClick={onBrowse}
            />
          )}
          <Btn
            testId={`mcp-edit-${server.id}`}
            label={labels.editLabel}
            onClick={() => mcp.startEdit(server.id)}
          />
          <Btn
            testId={`mcp-remove-${server.id}`}
            label={labels.removeLabel}
            onClick={() => void mcp.remove(server.id)}
          />
        </Row>
      )}
    </>
  );
}

/** The MCP server list with its add/edit form, tools and test-connect. */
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
  const state = useStore(mcp.state, (s) => s);
  useEffect(() => {
    // The workspace file is asked for once the listing answered: the runtime may attach meanwhile.
    void mcp.refresh().then(() => mcp.projectFile?.load());
  }, [mcp]);
  // The empty card carries the add button itself. It stays while the form is open, so the
  // focused button is not removed from under the keyboard.
  const none = state.servers.length === 0;
  const empty = none && state.status === "ready";
  return (
    <div
      className={`flex flex-col ${theme.spacing[config.density].gap} ${onClose === undefined ? "" : "px-2"}`}
    >
      <Row>
        {onClose === undefined && (
          <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
            {labels.title}
          </span>
        )}
        <div className="flex-1" />
        {!none && <Btn testId="mcp-add" autoFocus label={labels.addLabel} onClick={mcp.startAdd} />}
      </Row>
      {state.error !== undefined && <span className="text-danger">{state.error}</span>}
      {state.form !== undefined && (
        <Form
          mcp={mcp}
          form={state.form}
          server={state.servers.find((server) => server.id === state.form?.id)}
        />
      )}
      {empty && (
        <EmptyState
          title={labels.emptyLabel}
          text={labels.emptyHint}
          action={{ label: labels.addLabel, run: mcp.startAdd, testId: "mcp-add" }}
        />
      )}
      {state.servers.map((server) => (
        <Server
          key={server.id}
          mcp={mcp}
          server={server}
          confirming={state.confirming === server.id}
          testing={state.testing === server.id}
          onBrowse={context === undefined ? undefined : () => context.open(server.id)}
        />
      ))}
      {mcp.projectFile !== undefined && <ProjectFileList projectFile={mcp.projectFile} />}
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

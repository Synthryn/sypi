/** @jsxImportSource @sytui/react */
import {
  createAppSource,
  createControllerSource,
  type UIActionContext,
  type UIElement,
  type SytuiControllerSource,
} from "sytui";
import { Button, Input, List, RichText, SecretInput, Stack, Text } from "@sytui/react";
import { Dialog, ListController, TextInputController, dispatchControllerAction } from "sytui/ui";
import { legacyReactSlot, renderReactLayout } from "../presentation/react-compat.ts";
import { collectSceneNodeIds } from "@sytui/jsx";
import { allocateNodeId } from "../presentation/node-id.ts";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  MCP_SERVER_PROTOCOL_VERSIONS,
  type EffectiveMcpSettings,
  type McpServerProtocolVersion,
  type McpSettingsScope,
} from "../../../../packages/runtime/src/mcp/settings.ts";
import { DEFAULT_MCP_PROTOCOL_VERSION } from "../../../../packages/runtime/src/mcp/current-lifecycle.ts";
import type { McpConnectionStatus } from "../../../../packages/runtime/src/mcp/connection-runtime.ts";
import {
  createMcpContextView,
  supportsMcpContextPeer,
  type McpContextPeer,
  type McpContextView,
  type McpContextHistory,
} from "./context-view.tsx";
import {
  credentialAction,
  mcpConnectionFailure,
  mcpCredentialFailure,
  supportsBearerToken,
} from "./credential-controls.ts";
import { replaceBearerTokenController } from "./bearer-token-input.ts";

export interface McpEditorIdentity {
  readonly profileId: string;
  readonly sessionId: string;
  readonly generation: number;
  readonly open: boolean;
  readonly connected: boolean;
}
const scopeOrder = ["global", "project", "profile"] as const;
type Peer = Pick<RemoteProfilePeer, "getMcpSettings" | "setMcpSettings" | "clearMcpSettings">;
type Action = (action?: UIActionContext) => void | Promise<void>;

export interface McpSettingsEditor {
  readonly source: SytuiControllerSource<null>;
  readonly actions: Readonly<Record<string, Action>>;
  getActionOrigins(): readonly Readonly<{ commandId: string; nodeId: string }>[];
  invokePromptCommand(
    serverId: string,
    command: string,
    argumentsValue: Readonly<Record<string, string>>,
  ): Promise<void>;
  reopen(): void;
  invalidate(): void;
  dispose(): void;
}

function same(left: McpEditorIdentity, right: McpEditorIdentity): boolean {
  return (
    left.profileId === right.profileId &&
    left.sessionId === right.sessionId &&
    left.generation === right.generation &&
    left.open === right.open &&
    left.connected === right.connected
  );
}

export function createMcpSettingsEditor(options: {
  readonly peer: Peer;
  readonly credentials?: Pick<
    RemoteProfilePeer,
    "getMcpCredentialStatus" | "setMcpBearerToken" | "clearMcpCredential"
  >;
  readonly connections?: Pick<
    RemoteProfilePeer,
    "listMcpConnections" | "connectMcpServer" | "disconnectMcpServer" | "refreshMcpTools"
  >;
  readonly contexts?: Partial<McpContextPeer>;
  readonly getContextHistory?: () => McpContextHistory;
  readonly getIdentity: () => McpEditorIdentity;
  readonly onClose: () => void;
  readonly invokerId: string;
  readonly renderTaskControls?: (columns: number) => UIElement;
  readonly onPromptInput?: (text: string) => void;
}): McpSettingsEditor {
  let captured = { ...options.getIdentity() };
  let settings: EffectiveMcpSettings | undefined;
  let connectionStates: readonly McpConnectionStatus[] = [];
  let scope: McpSettingsScope = "project";
  let enabled = false;
  let protocolVersion: McpServerProtocolVersion | undefined;
  let busy = false;
  let disposed = false;
  let closed = false;
  let sequence = 0;
  let openEpoch = 0;
  let status = "Refresh to read preferences";
  let contextView: McpContextView | undefined;
  let unsubscribeContext: (() => void) | undefined;
  let contextGeneration = 0;
  let contextHistory: McpContextHistory | undefined;
  const serverId = new TextInputController({ maxLength: 128 });
  const promptCommands = new TextInputController({ maxLength: 8192 });
  promptCommands.setValue("{}");
  let bearerToken = replaceBearerTokenController();
  let bearerTokenGeneration = 0;
  let credentialStored: boolean | undefined;
  let credentialSequence = 0;
  const listId = allocateNodeId();
  const controlIds = {
    dialog: allocateNodeId(),
    close: allocateNodeId(),
    refresh: allocateNodeId(),
    previous: allocateNodeId(),
    next: allocateNodeId(),
    enable: allocateNodeId(),
    disable: allocateNodeId(),
    save: allocateNodeId(),
    clear: allocateNodeId(),
    connect: allocateNodeId(),
    disconnect: allocateNodeId(),
    refreshTools: allocateNodeId(),
    contexts: allocateNodeId(),
    protocol: allocateNodeId(),
    saveToken: allocateNodeId(),
    removeToken: allocateNodeId(),
  };
  const scopeIds = {
    global: allocateNodeId(),
    project: allocateNodeId(),
    profile: allocateNodeId(),
  };
  let actionOrigins: readonly Readonly<{ commandId: string; nodeId: string }>[] = [];
  const selection = new ListController({
    items: [],
    activeId: null,
    selectedId: null,
    controlled: true,
  });
  const actions: Record<string, Action> = {};
  const controlStyle = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };
  function closeContext(): void {
    contextGeneration++;
    unsubscribeContext?.();
    unsubscribeContext = undefined;
    const previous = contextView;
    contextView = undefined;
    previous?.dispose();
    if (!disposed) app.invalidate();
  }
  function openContext(): void {
    const peer = options.contexts;
    const id = serverId.snapshot.value;
    if (
      !available() ||
      busy ||
      contextView ||
      !settings?.servers[id] ||
      !supportsMcpContextPeer(peer) ||
      connectionStates.find((value) => value.serverId === id)?.status !== "connected"
    )
      return;
    const generation = contextGeneration;
    const view = createMcpContextView({
      peer,
      serverId: id,
      invokerId: controlIds.contexts,
      history: options.getContextHistory?.() ?? (contextHistory ??= new Map()),
      getIdentity: () => ({
        ...options.getIdentity(),
        open:
          !closed && !disposed && options.getIdentity().open && generation === contextGeneration,
        connected: available() && serverId.snapshot.value === id,
      }),
      onClose: () => {
        if (contextView === view) closeContext();
      },
      ...(options.renderTaskControls ? { renderTaskControls: options.renderTaskControls } : {}),
      ...(options.onPromptInput ? { onPromptInput: options.onPromptInput } : {}),
    });
    contextView = view;
    unsubscribeContext = view.source.subscribe(() => app.invalidate());
    app.invalidate();
  }
  for (const command of [
    "consent",
    "refresh",
    "previous",
    "next",
    "retrieve",
    "cancel",
    "stored",
    "chunk-next",
    "chunk-back",
    "details-back",
    "details-next",
    "consent-reload",
    "close",
    ...Array.from({ length: 32 }, (_, index) => `row.${index}`),
  ]) {
    const commandId = `mcpContext.${command}`;
    actions[commandId] = (action) => contextView?.actions[commandId]?.(action);
  }
  function rows() {
    return Object.entries(settings?.servers ?? {}).map(([id, value]) => {
      const serverState = connectionStates.find((entry) => entry.serverId === id);
      const state =
        serverState?.commandOutcome === "unknown"
          ? "disconnected · server command effects unknown"
          : (serverState?.status ?? "disconnected");
      const excluded = serverState?.excludedTools.length ?? 0;
      return {
        id,
        label: `${id}: ${value.definition.enabled ? "enabled" : "disabled"} · ${value.source}${options.connections ? ` · ${state}${excluded ? ` · ${excluded} unsupported tools` : ""}` : ""}`,
      };
    });
  }
  function updateRows(): void {
    const items = rows();
    const selectedId = items.some(({ id }) => id === serverId.snapshot.value)
      ? serverId.snapshot.value
      : null;
    selection.setItemsAndState(items, {
      activeId: selectedId ?? items[0]?.id ?? null,
      selectedIds: selectedId === null ? [] : [selectedId],
      selectionAnchorId: null,
    });
  }
  function replaceSettings(next: EffectiveMcpSettings | undefined): void {
    for (const id of Object.keys(settings?.servers ?? {}))
      Reflect.deleteProperty(actions, `mcp.server.${id}`);
    clearToken();
    settings = next;
    protocolVersion = undefined;
    enabled = settings?.servers[serverId.snapshot.value]?.definition.enabled ?? false;
    promptCommands.setValue(
      JSON.stringify(settings?.servers[serverId.snapshot.value]?.definition.promptCommands ?? {}),
    );
    updateRows();
  }
  function clearToken(): void {
    credentialSequence++;
    credentialStored = undefined;
    discardToken();
  }
  function discardToken(): void {
    unsubscribeBearerToken();
    bearerToken = replaceBearerTokenController(bearerToken);
    bearerTokenGeneration++;
    unsubscribeBearerToken = bearerToken.subscribe(() => app.invalidate());
  }
  async function readCredentialStatus(): Promise<void> {
    const controls = options.credentials;
    const selected = settings?.servers[serverId.snapshot.value];
    if (!controls || !available() || !supportsBearerToken(selected?.definition.transport)) return;
    const identity = captured;
    const id = serverId.snapshot.value;
    const request = ++credentialSequence;
    try {
      const stored = await controls.getMcpCredentialStatus(identity.profileId, id);
      if (request === credentialSequence && available() && same(identity, captured)) {
        credentialStored = stored;
        app.invalidate();
      }
    } catch {
      if (request === credentialSequence && available() && same(identity, captured)) {
        credentialStored = undefined;
        app.invalidate();
      }
    }
  }
  function reconcile(): void {
    if (disposed || closed) return;
    const next = options.getIdentity();
    if (!same(captured, next)) {
      closeContext();
      captured = { ...next };
      openEpoch++;
      sequence++;
      replaceSettings(undefined);
      connectionStates = [];
      busy = false;
      serverId.setValue("");
      enabled = false;
      status = "Refresh to read preferences";
      bindActions();
    }
  }
  function available(): boolean {
    return !disposed && !closed && captured.open && captured.connected;
  }
  function current(identity: McpEditorIdentity, token: number): boolean {
    reconcile();
    return available() && token === sequence && same(identity, captured);
  }
  function captureActionOrigins(root: UIElement): void {
    const origins: Readonly<{ commandId: string; nodeId: string }>[] = [];
    function visit(node: UIElement): void {
      const bindings = node.props["bindings"];
      if (node.props["id"] !== undefined && Array.isArray(bindings)) {
        const authoredBindings: readonly unknown[] = bindings;
        for (const binding of authoredBindings) {
          if (
            binding !== null &&
            typeof binding === "object" &&
            "commandId" in binding &&
            typeof binding.commandId === "string" &&
            Object.hasOwn(actions, binding.commandId) &&
            !("disabled" in binding && binding.disabled === true)
          ) {
            for (const nodeId of collectSceneNodeIds({ ...node, children: [] }))
              origins.push(Object.freeze({ commandId: binding.commandId, nodeId }));
          }
        }
      }
      for (const child of node.children) visit(child);
    }
    visit(root);
    actionOrigins = Object.freeze(origins);
  }
  const app = createAppSource({
    initialState: null,
    render: (_state, context) => {
      reconcile();
      if (contextView) {
        const root = contextView.source.render(contextView.source.getSnapshot(), context);
        captureActionOrigins(root);
        return root;
      }
      const selected = settings?.servers[serverId.snapshot.value];
      const canSave =
        available() &&
        !busy &&
        settings !== undefined &&
        selected !== undefined &&
        scopeOrder.indexOf(scope) >= scopeOrder.indexOf(selected.source);
      const canClear = canSave && selected?.source === scope;
      const columns = context?.viewport.columns ?? 80;
      const compact = columns <= 80 || (context?.viewport.rows ?? 24) <= 24;
      const visibleSettings = settings;
      const visibleServerId = serverId.snapshot.value;
      const visibleProtocol = protocolVersion;
      const visibleScope = scope;
      const selectedProtocol =
        protocolVersion ??
        selected?.definition.transport.protocolVersion ??
        DEFAULT_MCP_PROTOCOL_VERSION;
      actions["mcp.protocol"] = bindAction(() => {
        if (
          !canSave ||
          !available() ||
          busy ||
          settings !== visibleSettings ||
          serverId.snapshot.value !== visibleServerId ||
          protocolVersion !== visibleProtocol ||
          scope !== visibleScope
        )
          return;
        const index = MCP_SERVER_PROTOCOL_VERSIONS.indexOf(selectedProtocol);
        protocolVersion =
          MCP_SERVER_PROTOCOL_VERSIONS[(index + 1) % MCP_SERVER_PROTOCOL_VERSIONS.length];
        app.invalidate();
      });
      const items = rows().map((item) => {
        const commandId = `mcp.server.${item.id}`;
        actions[commandId] = bindAction((action) => {
          if (!action || !available() || busy || settings !== visibleSettings) return;
          const result = dispatchControllerAction(selection, action, {
            commandId: "selection.select",
          });
          if (!result.ok || result.value.snapshot.selectedId !== item.id) return;
          serverId.setValue(item.id);
        });
        return { ...item, commandId, disabled: !available() || busy };
      });
      // SYTUI-3131: the native Dialog retains invoker focus after React attaches its inputs.
      const rendered = Dialog({
        id: controlIds.dialog,
        open: !closed && captured.open,
        label: "MCP preferences",
        title: "MCP preferences",
        columns,
        style: { layout: { padding: 0, gap: 0 } },
        partStyles: { close: { style: controlStyle } },
        invokerId: options.invokerId,
        dismissible: true,
        closeCommandId: "mcp.close",
        closeLabel: "Close",
        closeId: controlIds.close,
        children: renderReactLayout(
          <Stack direction="column" gap={0}>
            {legacyReactSlot(options.renderTaskControls?.(columns))}
            <Text>Enablement is a preference, not permission or a connection.</Text>
            <Text>
              {options.connections
                ? "Connect explicitly uses existing command review; each tool call still needs consent."
                : "Transport/authentication and hidden-layer editing unavailable."}
            </Text>
            {options.connections && (
              <Text>
                Existing tools servers · selected protocol · HTTPS, anonymous loopback HTTP or
                legacy stdio.
              </Text>
            )}
            {options.connections && (
              <Stack direction="row" gap={1}>
                <Button
                  id={controlIds.connect}
                  label="Connect"
                  commandId="mcp.connect"
                  disabled={!available() || busy || selected?.definition.enabled !== true}
                  style={controlStyle}
                >
                  Connect
                </Button>
                <Button
                  id={controlIds.disconnect}
                  label="Disconnect"
                  commandId="mcp.disconnect"
                  disabled={!available() || !selected}
                  style={controlStyle}
                >
                  Disconnect
                </Button>
                <Button
                  id={controlIds.refreshTools}
                  label="Refresh tools"
                  commandId="mcp.refresh-tools"
                  disabled={!available() || busy || selected?.definition.enabled !== true}
                  style={controlStyle}
                >
                  Refresh tools
                </Button>
                <Button
                  id={controlIds.contexts}
                  label="Browse contexts"
                  commandId="mcp.contexts"
                  disabled={
                    !available() ||
                    busy ||
                    !selected ||
                    !supportsMcpContextPeer(options.contexts) ||
                    connectionStates.find((entry) => entry.serverId === visibleServerId)?.status !==
                      "connected"
                  }
                  style={controlStyle}
                >
                  Browse contexts
                </Button>
              </Stack>
            )}
            <Stack direction="row" gap={1}>
              <Button
                id={controlIds.refresh}
                label="Refresh"
                commandId="mcp.refresh"
                disabled={!available() || busy}
                style={{ layout: { ...controlStyle.layout, width: { kind: "cells", value: 9 } } }}
              >
                Refresh
              </Button>
              <RichText
                columns={Math.max(1, columns - 10)}
                wrap
                gap={0}
                blocks={[
                  {
                    kind: "paragraph",
                    text: !captured.connected
                      ? "Unavailable · disconnected"
                      : busy
                        ? "Loading preferences"
                        : status,
                  },
                ]}
              />
            </Stack>
            <List
              id={listId}
              controller={selection}
              label="Effective servers"
              maxVisibleItems={compact ? 2 : 4}
              items={items}
              emptyLabel="No effective servers loaded"
              partStyles={{
                root: { style: { layout: { padding: 0 } } },
                item: { style: { layout: { padding: 0 } } },
              }}
            />
            <Stack direction="row">
              <Button
                id={controlIds.previous}
                label="Previous server"
                commandId="selection.previous"
                disabled={!available() || busy || items.length === 0}
                style={controlStyle}
              >
                Previous server
              </Button>
              <Button
                id={controlIds.next}
                label="Next server"
                commandId="selection.next"
                disabled={!available() || busy || items.length === 0}
                style={controlStyle}
              >
                Next server
              </Button>
            </Stack>
            <Stack direction="row" gap={1}>
              <Text
                text="Existing server ID:"
                style={{ layout: { width: { kind: "cells", value: 19 } } }}
              />
              {
                <Input
                  label="Existing server ID"
                  controller={serverId}
                  disabled={!available() || busy}
                  style={controlStyle}
                />
              }
            </Stack>
            <Input
              label="Prompt commands JSON (profile only)"
              controller={promptCommands}
              disabled={!available() || busy || scope !== "profile"}
              style={controlStyle}
            />
            {options.credentials && supportsBearerToken(selected?.definition.transport) && (
              <Stack direction="column" gap={0}>
                <Text>{`Token origin: ${selected?.definition.transport.kind === "remote" ? new URL(selected.definition.transport.url).origin : ""}`}</Text>
                <Text>
                  {credentialStored === undefined
                    ? "Token status unavailable · Refresh to read"
                    : credentialStored
                      ? "token stored"
                      : "no token"}
                </Text>
                <SecretInput
                  key={bearerTokenGeneration}
                  label="HTTPS bearer token"
                  controller={bearerToken}
                  disabled={!available() || busy}
                  columns={columns}
                  style={controlStyle}
                />
                <Stack direction="row" gap={1}>
                  <Button
                    id={controlIds.saveToken}
                    label="Save token"
                    commandId="mcp.token.save"
                    disabled={!available() || busy || bearerToken.snapshot.value.length === 0}
                    style={controlStyle}
                  >
                    Save token
                  </Button>
                  <Button
                    id={controlIds.removeToken}
                    label="Remove token"
                    commandId="mcp.token.remove"
                    disabled={!available() || busy}
                    style={controlStyle}
                  >
                    Remove token
                  </Button>
                </Stack>
              </Stack>
            )}
            <RichText
              columns={columns}
              wrap
              gap={0}
              blocks={[
                {
                  kind: "paragraph",
                  text: selected
                    ? `Effective ${serverId.snapshot.value}: ${selected.definition.enabled ? "enabled" : "disabled"} · source ${selected.source}`
                    : "Select an existing server",
                },
              ]}
            />
            {selected ? (
              <Text
                text={
                  scopeOrder.indexOf(scope) < scopeOrder.indexOf(selected.source)
                    ? "Save/clear unavailable · scope is below the effective source"
                    : selected.source !== scope
                      ? "Save creates this scope's override; Clear is unavailable."
                      : "Clear override restores inheritance."
                }
              />
            ) : null}
            <Text>{`Write scope: ${scope} · draft: ${enabled ? "enabled" : "disabled"} · revision: ${settings?.revision ?? "unread"}`}</Text>
            <Stack direction="row">
              {scopeOrder.map((value) => (
                <Button
                  key={value}
                  id={scopeIds[value]}
                  label={`Scope ${value}`}
                  commandId={`mcp.scope.${value}`}
                  disabled={!available() || busy}
                  style={controlStyle}
                >
                  {`Scope ${value}`}
                </Button>
              ))}
              <Button
                id={controlIds.protocol}
                label={`Protocol: ${selectedProtocol}`}
                commandId="mcp.protocol"
                disabled={!canSave}
                style={controlStyle}
              >
                {`Protocol: ${selectedProtocol}`}
              </Button>
            </Stack>
            <Stack direction="row">
              <Button
                id={controlIds.enable}
                label="Enable preference"
                commandId="mcp.enable"
                disabled={!available() || busy}
                style={controlStyle}
              >
                Enable preference
              </Button>
              <Button
                id={controlIds.disable}
                label="Disable preference"
                commandId="mcp.disable"
                disabled={!available() || busy}
                style={controlStyle}
              >
                Disable preference
              </Button>
              <Button
                id={controlIds.save}
                label="Save"
                commandId="mcp.save"
                disabled={!canSave}
                style={controlStyle}
              >
                Save
              </Button>
              <Button
                id={controlIds.clear}
                label="Clear override"
                commandId="mcp.clear"
                disabled={!canClear}
                style={controlStyle}
              >
                Clear override
              </Button>
            </Stack>
          </Stack>,
          {},
        ),
      });
      captureActionOrigins(rendered);
      return rendered;
    },
  });
  const source = createControllerSource({
    source: app,
    controllers: { serverId, selection, promptCommands },
  });
  let unsubscribeBearerToken = bearerToken.subscribe(() => app.invalidate());
  const unsubscribe = serverId.subscribe(() => {
    clearToken();
    void readCredentialStatus();
    if (contextView) closeContext();
    protocolVersion = undefined;
    enabled = settings?.servers[serverId.snapshot.value]?.definition.enabled ?? false;
    promptCommands.setValue(
      JSON.stringify(settings?.servers[serverId.snapshot.value]?.definition.promptCommands ?? {}),
    );
    updateRows();
    app.invalidate();
  });
  async function run(operation: "refresh" | "save" | "clear"): Promise<void> {
    reconcile();
    if (!available() || busy || contextView) return;
    const previous = settings;
    const id = serverId.snapshot.value;
    const selected = previous?.servers[id];
    const definition = selected?.definition;
    if (operation !== "refresh" && (!previous || !definition)) return;
    if (operation === "clear" && selected?.source !== scope) return;
    if (
      operation === "save" &&
      selected &&
      scopeOrder.indexOf(scope) < scopeOrder.indexOf(selected.source)
    )
      return;
    const identity = captured;
    const token = ++sequence;
    const targetScope = scope;
    const targetEnabled = enabled;
    const targetProtocol = protocolVersion;
    let mappedCommands: Readonly<Record<string, string>> | undefined;
    if (operation === "save" && targetScope === "profile") {
      try {
        const value: unknown = JSON.parse(promptCommands.snapshot.value);
        if (
          !value ||
          typeof value !== "object" ||
          Array.isArray(value) ||
          Object.values(value).some((prompt) => typeof prompt !== "string")
        )
          throw new Error("invalid commands");
        mappedCommands = value as Readonly<Record<string, string>>;
      } catch {
        status = "Prompt commands require a JSON object of command names to prompt names";
        app.invalidate();
        return;
      }
    }
    busy = true;
    app.invalidate();
    try {
      if (operation !== "refresh" && previous && definition) {
        const result =
          operation === "save"
            ? await options.peer.setMcpSettings(
                identity.profileId,
                targetScope,
                previous.revision,
                {
                  ...definition,
                  enabled: targetEnabled,
                  ...(mappedCommands === undefined ? {} : { promptCommands: mappedCommands }),
                  ...(targetProtocol === undefined
                    ? {}
                    : {
                        transport: { ...definition.transport, protocolVersion: targetProtocol },
                      }),
                },
              )
            : await options.peer.clearMcpSettings(
                identity.profileId,
                targetScope,
                previous.revision,
                id,
              );
        if (!current(identity, token)) return;
        replaceSettings(undefined);
        if (result.status === "conflict") {
          status = "Revision conflict · Refresh before saving again";
          return;
        }
      }
      // A mutation requires a fresh readback; its revision alone is not a settings snapshot.
      if (!current(identity, token)) return;
      const result = await options.peer.getMcpSettings(identity.profileId);
      if (!current(identity, token)) return;
      replaceSettings(result);
      await readCredentialStatus();
      if (!current(identity, token)) return;
      if (options.connections) {
        const states = await options.connections.listMcpConnections(identity.profileId);
        if (!current(identity, token)) return;
        connectionStates = states;
        updateRows();
      }
      status =
        operation === "refresh"
          ? "Preferences loaded"
          : operation === "save"
            ? "Preference saved · no activation or grant"
            : "Override cleared · inheritance restored";
    } catch {
      if (current(identity, token)) {
        replaceSettings(undefined);
        status =
          operation === "refresh"
            ? "Read failed · Refresh to retry"
            : "Change outcome unknown · Refresh to reconcile";
      }
    } finally {
      if (current(identity, token)) {
        busy = false;
        app.invalidate();
      }
    }
  }
  async function connection(operation: "connect" | "disconnect" | "refresh-tools"): Promise<void> {
    if (contextView) return;
    reconcile();
    const controls = options.connections;
    const id = serverId.snapshot.value;
    const selected = settings?.servers[id];
    if (
      !controls ||
      !available() ||
      !selected ||
      (operation !== "disconnect" && (busy || !selected.definition.enabled))
    )
      return;
    const identity = captured;
    const token = ++sequence;
    busy = true;
    status =
      operation === "connect"
        ? "Connecting · review any command approval"
        : operation === "refresh-tools"
          ? "Refreshing tool metadata"
          : "Disconnecting · waiting for owned cleanup";
    app.invalidate();
    try {
      const states =
        operation === "connect"
          ? await controls.connectMcpServer(identity.profileId, id)
          : operation === "refresh-tools"
            ? await controls.refreshMcpTools(identity.profileId, id)
            : await controls.disconnectMcpServer(identity.profileId, id);
      if (!current(identity, token)) return;
      connectionStates = states;
      updateRows();
      status =
        operation === "connect"
          ? "Connected · tool consent is still separate"
          : operation === "refresh-tools"
            ? "Tool metadata refreshed · older bindings are not redirected"
            : "Disconnected";
    } catch (error) {
      if (current(identity, token)) status = mcpConnectionFailure(error);
    } finally {
      if (current(identity, token)) {
        busy = false;
        app.invalidate();
      }
    }
  }
  async function saveCredential(remove: boolean): Promise<void> {
    reconcile();
    const controls = options.credentials;
    if (!controls || !available() || busy || contextView) return;
    const id = serverId.snapshot.value;
    const transport = settings?.servers[id]?.definition.transport;
    const operation = credentialAction(transport, bearerToken.snapshot.value.length > 0, remove);
    if (operation === "none" || transport?.kind !== "remote") return;
    const identity = captured;
    const token = ++sequence;
    busy = true;
    try {
      const request =
        operation === "set"
          ? controls.setMcpBearerToken(
              identity.profileId,
              id,
              bearerToken.snapshot.value,
              new URL(transport.url).origin,
            )
          : controls.clearMcpCredential(identity.profileId, id);
      clearToken();
      app.invalidate();
      await request;
      if (!current(identity, token)) return;
      await readCredentialStatus();
      if (!current(identity, token)) return;
      status = "Credential saved · Connect explicitly; no activation or grant";
    } catch (error) {
      if (current(identity, token)) status = mcpCredentialFailure(error);
    } finally {
      if (current(identity, token)) discardToken();
      if (current(identity, token)) {
        busy = false;
        app.invalidate();
      }
    }
  }
  function bindAction(action: Action): Action {
    const identity = captured;
    const epoch = openEpoch;
    return (context) => {
      reconcile();
      if (disposed || closed || !captured.open || epoch !== openEpoch || !same(identity, captured))
        return;
      return action(context);
    };
  }
  function bindActions(): void {
    actions["mcp.token.save"] = bindAction(() => saveCredential(false));
    actions["mcp.token.remove"] = bindAction(() => saveCredential(true));
    actions["mcp.contexts"] = bindAction(openContext);
    actions["mcp.refresh-tools"] = bindAction(() => connection("refresh-tools"));
    actions["mcp.connect"] = bindAction(() => connection("connect"));
    actions["mcp.disconnect"] = bindAction(() => connection("disconnect"));
    actions["mcp.refresh"] = bindAction(() => run("refresh"));
    actions["mcp.save"] = bindAction(() => run("save"));
    actions["mcp.clear"] = bindAction(() => run("clear"));
    actions["mcp.close"] = bindAction(() => {
      closeContext();
      closed = true;
      sequence++;
      replaceSettings(undefined);
      app.invalidate();
      options.onClose();
    });
    actions["mcp.enable"] = bindAction(() => {
      if (available() && !busy) {
        enabled = true;
        app.invalidate();
      }
    });
    actions["mcp.disable"] = bindAction(() => {
      if (available() && !busy) {
        enabled = false;
        app.invalidate();
      }
    });
    for (const commandId of [
      "selection.previous",
      "selection.next",
      "selection.first",
      "selection.last",
    ])
      actions[commandId] = bindAction((action) => {
        if (contextView) return contextView.actions[commandId]?.(action);
        if (!action || !available() || busy) return;
        const result = selection.dispatch({ kind: "command", commandId });
        if (!result.ok) return;
        const id = result.value.snapshot.activeId;
        if (id !== null && settings?.servers[id]) serverId.setValue(id);
      });
    for (const value of scopeOrder)
      actions[`mcp.scope.${value}`] = bindAction(() => {
        if (available() && !busy) {
          scope = value;
          app.invalidate();
        }
      });
  }
  bindActions();
  function reopen(): void {
    if (disposed) return;
    closeContext();
    const next = options.getIdentity();
    if (!next.open || !next.connected) return;
    if (!same(captured, next)) {
      serverId.setValue("");
      enabled = false;
    }
    captured = { ...next };
    openEpoch++;
    sequence++;
    closed = false;
    busy = false;
    replaceSettings(undefined);
    connectionStates = [];
    status = "Refresh to read preferences";
    bindActions();
    app.invalidate();
  }
  return {
    source,
    actions,
    getActionOrigins: () => actionOrigins,
    reopen,
    async invokePromptCommand(id, command, argumentsValue) {
      await run("refresh");
      if (!available() || busy) return;
      serverId.setValue(id);
      openContext();
      if (!contextView) {
        status = "Prompt command unavailable · Connect the enabled server explicitly";
        app.invalidate();
        return;
      }
      await contextView.invokePromptCommand(command, argumentsValue);
    },
    invalidate: () => {
      if (disposed || closed) return;
      reconcile();
      app.invalidate();
    },
    dispose: () => {
      if (disposed) return;
      closeContext();
      disposed = true;
      sequence++;
      unsubscribe();
      unsubscribeBearerToken();
      source.dispose();
      serverId.dispose();
      promptCommands.dispose();
      selection.dispose();
      bearerToken.dispose();
    },
  };
}

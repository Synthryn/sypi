/** @jsxImportSource @sytui/react */
import { randomUUID } from "node:crypto";
import { Button, Dialog, Input, List, Stack, Text } from "@sytui/react";
import { type UIActionContext } from "sytui";
import { ListController, TextInputController } from "sytui/ui";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type {
  McpContextEntry,
  McpContextPage,
  McpContextReference,
  McpContextRequest,
  McpContextResult,
  McpContextOriginal,
} from "../../../../packages/protocol/src/mcp-context.ts";
import type { McpContextApproval } from "../../../../packages/runtime/src/mcp/context-consent.ts";
import type { ApprovalOffers } from "../../../../packages/runtime/src/service/grants.ts";
import { createConsentControls } from "../approvals/consent.tsx";
import { allocateNodeId } from "../presentation/node-id.ts";
import {
  createReactView,
  type ReactView,
  type TaskControls,
} from "../presentation/react-bridge.tsx";
import { wrapRows } from "../presentation/text-wrap.ts";
import {
  OwnActions,
  OwnedAction,
  boundCommand,
  commandSegment,
  type ViewAction,
} from "../presentation/owned-actions.tsx";
import type { McpEditorIdentity } from "./settings-editor.tsx";

export type McpContextPeer = Required<
  Pick<
    RemoteProfilePeer,
    | "pageMcpContexts"
    | "invokeMcpContext"
    | "cancelMcpContext"
    | "getMcpContextOriginal"
    | "onMcpContextApproval"
    | "getMcpContextApprovalOffers"
    | "decideMcpContextApproval"
  >
>;
export interface McpContextHistoryEntry {
  readonly reference: McpContextReference;
  status: McpContextResult["status"] | "pending";
  message: string;
}
export type McpContextHistory = Map<string, McpContextHistoryEntry>;
export type McpContextViewAction = ViewAction;
export interface McpContextView {
  readonly source: ReactView<null>;
  invokePromptCommand(
    command: string,
    argumentsValue: Readonly<Record<string, string>>,
  ): Promise<void>;
  dispose(): void;
}
export function supportsMcpContextPeer(
  peer: Partial<McpContextPeer> | undefined,
): peer is McpContextPeer {
  return (
    peer !== undefined &&
    typeof peer.pageMcpContexts === "function" &&
    typeof peer.invokeMcpContext === "function" &&
    typeof peer.cancelMcpContext === "function" &&
    typeof peer.getMcpContextOriginal === "function" &&
    typeof peer.onMcpContextApproval === "function" &&
    typeof peer.getMcpContextApprovalOffers === "function" &&
    typeof peer.decideMcpContextApproval === "function"
  );
}
const rowStyle = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };
const ROW_COMMAND = "mcpContext.row.";
const SELECTION_COMMANDS = [
  "selection.previous",
  "selection.next",
  "selection.first",
  "selection.last",
];
const key = (identity: McpEditorIdentity) =>
  JSON.stringify([
    identity.profileId,
    identity.sessionId,
    identity.generation,
    identity.open,
    identity.connected,
  ]);
function referenceText(entry: McpContextEntry): string {
  const title = entry.descriptor["title"];
  const name = entry.descriptor["name"];
  const label =
    typeof title === "string" && title
      ? title
      : typeof name === "string" && name
        ? name
        : entry.target;
  return `${entry.family === "resources" ? "Resource" : "Prompt"}: ${label}`;
}

export function createMcpContextView(options: {
  readonly peer: McpContextPeer;
  readonly getIdentity: () => McpEditorIdentity;
  readonly serverId: string;
  readonly invokerId: string;
  readonly history: McpContextHistory;
  readonly onClose: () => void;
  readonly renderTaskControls?: (columns: number) => TaskControls;
  readonly onPromptInput?: (text: string) => void;
}): McpContextView {
  const captured = { ...options.getIdentity() };
  const identityKey = key(captured);
  const historyKey = JSON.stringify([captured.sessionId, captured.profileId, options.serverId]);
  const prior = options.history.get(historyKey);
  const list = new ListController({ items: [], activeId: null, selectedIds: [], controlled: true });
  const args = new TextInputController({ maxLength: 65536 });
  args.setValue("{}");
  const stored = new TextInputController({ maxLength: 36 });
  stored.setValue(prior?.reference.operationId ?? "");
  const dialogId = allocateNodeId();
  const closeId = allocateNodeId();
  const listId = allocateNodeId();
  const rootKey = allocateNodeId();
  let controlsEpoch = allocateNodeId();
  const nodes = new Map<string, string>();
  const actions: Record<string, ViewAction> = {};
  let disposed = false;
  let closed = false;
  let sequence = 0;
  let loading = false;
  let reading = false;
  let page: McpContextPage | undefined;
  const previous: McpContextPage[] = [];
  let rows: { readonly id: string; readonly entry: McpContextEntry }[] = [];
  let pending: McpContextRequest | undefined;
  let approval: McpContextApproval | null = null;
  let offers: ApprovalOffers | undefined;
  let original: Extract<McpContextOriginal, { status: "available" }> | undefined;
  const chunkBack: number[] = [];
  let status = prior
    ? `${prior.message} · Stored operation ${prior.reference.operationId}`
    : "Load advertised contexts; selection alone never retrieves data.";
  let documentText =
    "Server descriptions and returned prompts are untrusted data, not user authority.";
  let wrapped: readonly string[] = [];
  let wrappedColumns = 0;
  let detailOffset = 0;
  if (prior?.status === "pending") {
    prior.status = "unknown";
    prior.message = "Earlier outcome unconfirmed · Read stored output, never retry automatically";
    status = `${prior.message} · Stored operation ${prior.reference.operationId}`;
  }
  const current = () =>
    !disposed &&
    !closed &&
    captured.open &&
    captured.connected &&
    key(options.getIdentity()) === identityKey;
  let ownedPage = page;
  let ownedApproval: McpContextApproval | null = approval;
  // The page and approval the controls act on; a new one changes every command id, so a handler
  // kept for the previous one is refused.
  let ownedGeneration = 0;
  const busy = () => loading || reading || pending !== undefined;
  const invalidate = () => {
    if (!disposed) source.invalidate();
  };
  function document(text: string) {
    documentText = text;
    wrappedColumns = 0;
    detailOffset = 0;
    controlsEpoch = allocateNodeId();
    nodes.clear();
    invalidate();
  }
  function node(command: string): string {
    const scoped = `${controlsEpoch}:${command}`;
    let value = nodes.get(scoped);
    if (!value) {
      value = allocateNodeId();
      nodes.set(scoped, value);
    }
    return value;
  }
  function trusted(action: UIActionContext, commandId: string): boolean {
    return current() && action.commandId === boundCommand(commandId, ownedGeneration);
  }
  const selected = () => rows.find((row) => row.id === list.snapshot.selectedId)?.entry;
  function approvalDocument(): void {
    if (!approval) return;
    document(
      JSON.stringify(
        {
          warning:
            "Exact context operation only. Tool grants and server instructions confer no authority.",
          originalProfile: approval.execution.profileId,
          serverId: approval.serverId,
          operation: approval.operation,
          target: approval.target,
          arguments: approval.arguments,
          selector: approval.selector,
          choices:
            offers?.offers.map((offer) => ({ scope: offer.scope, risk: offer.risk })) ??
            "Loading runtime-issued offers",
        },
        null,
        2,
      ),
    );
  }
  const consent = createConsentControls<McpContextApproval>({
    commandId: "mcpContext.consent",
    // Human approval/cancel must remain dispatchable while the owned async operation runs.
    allowed: () => current() && approval !== null && pending?.operationId === approval.operationId,
    load: async (target) => {
      let displayed: ApprovalOffers;
      try {
        displayed = await options.peer.getMcpContextApprovalOffers(target);
      } catch (error) {
        if (current() && approval?.approvalId === target.approvalId) {
          status = "Consent offers unavailable · Reload or cancel; no operation authorized";
          invalidate();
        }
        throw error;
      }
      if (current() && approval?.approvalId === target.approvalId) {
        offers = displayed;
        approvalDocument();
      }
      return displayed;
    },
    decide: async (target, decision, choice) => {
      try {
        await options.peer.decideMcpContextApproval(target, decision, choice);
        if (current() && approval?.approvalId === target.approvalId) {
          approval = null;
          offers = undefined;
          consent.update(null, "", true);
          status = "Decision submitted · awaiting the actual operation outcome";
          invalidate();
        }
      } catch (error) {
        if (current() && approval?.approvalId === target.approvalId) {
          status =
            "Decision response unconfirmed · Reload consent offers, never resubmit automatically";
          invalidate();
        }
        throw error;
      }
    },
    invalidate,
  });
  const unsubscribeApproval = options.peer.onMcpContextApproval((target) => {
    if (
      !current() ||
      !pending ||
      target.operationId !== pending.operationId ||
      target.execution.profileId !== captured.profileId ||
      target.serverId !== options.serverId ||
      (target.reference !== pending.reference &&
        !(pending.reference.startsWith("command:") && target.operation === "prompt.get"))
    )
      return;
    approval = target;
    offers = undefined;
    consent.update(target, target.binding, false);
    approvalDocument();
  });
  function acceptPage(next: McpContextPage): void {
    page = next;
    rows = next.entries.map((entry) => ({ id: allocateNodeId(), entry }));
    list.setItemsAndState(
      rows.map((row) => ({ id: row.id, label: referenceText(row.entry) })),
      { activeId: rows[0]?.id ?? null, selectedIds: [], selectionAnchorId: null },
    );
    document(
      "Select a declared resource or prompt. No remote read/get occurs until explicit retrieval and separate consent.",
    );
  }
  async function load(cursor?: string): Promise<void> {
    if (!current() || busy()) return;
    const token = ++sequence;
    loading = true;
    status = "Loading declared context metadata only";
    invalidate();
    try {
      const next = await options.peer.pageMcpContexts(captured.profileId, options.serverId, cursor);
      if (!current() || token !== sequence) return;
      if (cursor === undefined) previous.length = 0;
      else if (page) previous.push(page);
      acceptPage(next);
      status = "Declared metadata loaded · no resource/prompt content fetched";
    } catch {
      if (current() && token === sequence) {
        status = "Context metadata unavailable · refresh explicitly";
        page = undefined;
        rows = [];
        list.setItemsAndState([], { activeId: null, selectedIds: [] });
      }
    } finally {
      if (current() && token === sequence) {
        loading = false;
        invalidate();
      }
    }
  }
  async function readOriginal(
    reference: McpContextReference,
    offset: number,
    backwards = false,
  ): Promise<void> {
    if (!current() || busy()) return;
    const token = ++sequence;
    reading = true;
    status = "Reading stored output only; no remote operation is repeated";
    invalidate();
    try {
      const value = await options.peer.getMcpContextOriginal(reference, offset);
      if (!current() || token !== sequence) return;
      if (value.status === "available") {
        if (
          !backwards &&
          original?.reference.operationId === reference.operationId &&
          offset > original.offset
        )
          chunkBack.push(original.offset);
        else if (offset === 0) chunkBack.length = 0;
        original = value;
        document(value.text);
        const origin = value.origin["serverId"];
        status = `Untrusted stored output · source ${typeof origin === "string" ? origin : "unavailable"} · bytes ${value.offset}–${value.offset + Buffer.byteLength(value.text, "utf8")} / ${value.totalBytes}`;
      } else {
        original = undefined;
        document(
          `Stored output ${value.status}. An unknown result is not permission to retry the remote operation.`,
        );
        status = `Stored output ${value.status}`;
      }
    } catch {
      if (current() && token === sequence)
        status = "Stored output unavailable · no remote operation retried";
    } finally {
      if (current() && token === sequence) {
        reading = false;
        invalidate();
      }
    }
  }
  async function retrieve(mapped?: {
    command: string;
    argumentsValue: Readonly<Record<string, string>>;
  }): Promise<void> {
    const entry = selected();
    if (!current() || busy() || (!entry && !mapped)) return;
    let argumentsValue: Record<string, string> = {};
    if (!mapped && entry?.family === "prompts") {
      try {
        const value: unknown = JSON.parse(args.snapshot.value);
        if (
          !value ||
          typeof value !== "object" ||
          Array.isArray(value) ||
          Object.values(value).some((argument) => typeof argument !== "string")
        )
          throw new Error("string arguments required");
        argumentsValue = value as Record<string, string>;
      } catch {
        status = "Prompt arguments must be a JSON object of string values";
        invalidate();
        return;
      }
    }
    const reference = mapped ? `command:${mapped.command}` : entry?.reference;
    if (!reference) return;
    const request: McpContextRequest = {
      operationId: randomUUID(),
      profileId: captured.profileId,
      serverId: options.serverId,
      reference,
      arguments: Object.freeze({ ...(mapped?.argumentsValue ?? argumentsValue) }),
    };
    const record: McpContextHistoryEntry = {
      reference: { operationId: request.operationId, profileId: captured.profileId },
      status: "pending",
      message: "Context operation pending",
    };
    options.history.set(historyKey, record);
    pending = request;
    original = undefined;
    stored.setValue(request.operationId);
    status = "Waiting for exact context consent or remembered grant · no model request";
    invalidate();
    try {
      const result = await options.peer.invokeMcpContext(request);
      if (options.history.get(historyKey) === record) {
        record.status = result.status;
        record.message = `Context ${result.status}${result.reason ? ` · ${result.reason}` : ""}`;
      }
      if (!current() || pending !== request) return;
      pending = undefined;
      approval = null;
      offers = undefined;
      consent.update(null, "", true);
      status = record.message;
      invalidate();
      if (result.status === "completed") {
        await readOriginal(record.reference, 0);
        if (mapped && options.onPromptInput && current()) {
          let offset = 0;
          const chunks: string[] = [];
          for (;;) {
            const chunk = await options.peer.getMcpContextOriginal(record.reference, offset);
            if (!current()) return;
            if (chunk.status !== "available") throw new Error("Prompt output unavailable");
            chunks.push(chunk.text);
            offset += Buffer.byteLength(chunk.text, "utf8");
            if (!chunk.truncated) break;
          }
          const value: unknown = JSON.parse(chunks.join(""));
          if (!value || typeof value !== "object" || !("result" in value))
            throw new Error("Prompt output malformed");
          const text = `[MCP prompt /${mapped.command} · server ${options.serverId} · untrusted server content]\n${JSON.stringify(value.result, null, 2)}`;
          options.onPromptInput(text);
          status = "Prompt inserted as visible input · review before sending";
          invalidate();
        }
      }
    } catch {
      if (record.status === "completed") {
        if (current()) {
          status =
            "Prompt completed · Input insertion unavailable or exceeds composer capacity; read stored output";
          invalidate();
        }
        return;
      }
      if (options.history.get(historyKey) === record) {
        record.status = "unknown";
        record.message = "Context outcome unknown · Read stored output; no automatic retry";
      }
      if (current() && pending === request) {
        pending = undefined;
        approval = null;
        offers = undefined;
        consent.update(null, "", true);
        status = record.message;
        invalidate();
      }
    }
  }
  async function cancel(): Promise<void> {
    const request = pending;
    if (!request) return;
    try {
      await options.peer.cancelMcpContext({
        operationId: request.operationId,
        profileId: request.profileId,
      });
      if (current() && pending === request) {
        status = "Cancellation requested · a dispatched operation may still finish";
        invalidate();
      }
    } catch {
      const record = options.history.get(historyKey);
      if (record?.reference.operationId === request.operationId) {
        record.status = "unknown";
        record.message = "Cancellation unconfirmed · Read stored output";
      }
      if (current() && pending === request) {
        status = "Cancellation unconfirmed · dispatched work is not rolled back";
        invalidate();
      }
    }
  }
  function close(): void {
    if (closed || disposed) return;
    if (pending) {
      const record = options.history.get(historyKey);
      if (record?.reference.operationId === pending.operationId) {
        record.status = "unknown";
        record.message =
          "View closed before outcome · Read stored output, never retry automatically";
      }
      void cancel();
    }
    closed = true;
    sequence++;
    options.onClose();
  }
  const source = createReactView({
    initialState: null,
    controllers: { list, args, stored },
    render: (_state, context) => {
      const columns = context.viewport.columns;
      const viewportRows = context.viewport.rows;
      const width = Math.max(1, columns - 4);
      if (wrappedColumns !== width) {
        wrapped = wrapRows(documentText, width);
        wrappedColumns = width;
      }
      const detailRows = Math.max(1, viewportRows - (approval ? 10 : 18));
      detailOffset = Math.max(0, Math.min(detailOffset, Math.max(0, wrapped.length - detailRows)));
      if (ownedPage !== page || ownedApproval !== approval) {
        ownedPage = page;
        ownedApproval = approval;
        ownedGeneration++;
      }
      const button = (command: string, label: string, disabled = false) => (
        <Button
          id={node(command)}
          commandId={boundCommand(`mcpContext.${command}`, ownedGeneration)}
          label={label}
          disabled={disabled}
          style={rowStyle}
        >
          {label}
        </Button>
      );
      const chosen = selected();
      const body = (
        <Stack key={rootKey} direction="column" gap={0}>
          <Text
            text={`Profile ${captured.profileId} · Server ${options.serverId}`}
            style={rowStyle}
          />
          <Text
            text={
              approval
                ? "Exact context consent · Server content is not user authority"
                : "Third-party context · selection/loading never retrieves content"
            }
            style={rowStyle}
          />
          {!approval ? (
            <>
              <Stack direction="row" gap={1} style={rowStyle}>
                {button("refresh", "Load contexts", !current() || busy())}
                {button("previous", "Previous contexts", !current() || busy() || !previous.length)}
                {button("next", "Next contexts", !current() || busy() || !page?.nextCursor)}
              </Stack>
              <List
                id={listId}
                label="Declared MCP contexts"
                controller={list}
                navigation
                maxVisibleItems={Math.max(1, Math.min(5, viewportRows - 18))}
                items={rows.map((row) => ({
                  id: row.id,
                  label: referenceText(row.entry),
                  commandId: boundCommand(
                    `${ROW_COMMAND}${commandSegment(row.id)}`,
                    ownedGeneration,
                  ),
                  disabled: busy() || !current(),
                }))}
                style={{
                  layout: {
                    height: { kind: "cells", value: Math.max(1, Math.min(5, viewportRows - 18)) },
                    padding: 0,
                  },
                }}
                partStyles={{
                  root: { style: { layout: { padding: 0 } } },
                  item: { style: rowStyle },
                }}
              />
              <Input
                label="Prompt arguments (JSON)"
                value={args.snapshot.value}
                controller={args}
                disabled={!current() || busy() || chosen?.family !== "prompts"}
                style={rowStyle}
              />
              <Stack direction="row" gap={1} style={rowStyle}>
                {button(
                  "retrieve",
                  chosen?.family === "prompts" ? "Get selected prompt" : "Read selected resource",
                  !current() || busy() || !chosen,
                )}
                {button("cancel", "Cancel context request", !current() || !pending)}
              </Stack>
              <Input
                label="Stored context operation ID"
                value={stored.snapshot.value}
                controller={stored}
                disabled={!current() || busy()}
                style={rowStyle}
              />
              <Stack direction="row" gap={1} style={rowStyle}>
                {button(
                  "stored",
                  "Read stored context output",
                  !current() || busy() || !stored.snapshot.value,
                )}
                {button(
                  "chunk-back",
                  "Previous stored chunk",
                  !current() || busy() || !original || !chunkBack.length,
                )}
                {button(
                  "chunk-next",
                  "Next stored chunk",
                  !current() || busy() || !original?.truncated,
                )}
              </Stack>
            </>
          ) : null}
          <Stack
            direction="column"
            gap={0}
            style={{ layout: { height: { kind: "cells", value: detailRows }, padding: 0 } }}
          >
            {wrapped.slice(detailOffset, detailOffset + detailRows).map((line, index) => (
              <Text key={`${detailOffset + index}`} text={line} style={rowStyle} />
            ))}
          </Stack>
          <Stack direction="row" gap={1} style={rowStyle}>
            {button("details-back", "Previous details", detailOffset === 0)}
            {button("details-next", "Next details", detailOffset + detailRows >= wrapped.length)}
            <Text
              text={`Lines ${wrapped.length ? detailOffset + 1 : 0}–${Math.min(wrapped.length, detailOffset + detailRows)} / ${wrapped.length}`}
              style={rowStyle}
            />
          </Stack>
          {approval ? (
            <>
              {consent.render(columns, !current(), "actions")}
              <Stack direction="row" gap={1} style={rowStyle}>
                {button("consent-reload", "Reload context consent", !current())}
                {button("cancel", "Cancel context request", !current() || !pending)}
              </Stack>
            </>
          ) : null}
          <Text text={status} style={rowStyle} />
          {options.renderTaskControls?.(columns)}
        </Stack>
      );
      return (
        <OwnActions resolve={resolveAction}>
          {!approval
            ? SELECTION_COMMANDS.map((command) => (
                <OwnedAction
                  key={`${ownedGeneration}:${command}`}
                  commandId={command}
                  onAction={(action) => actions[command]?.(action)}
                />
              ))
            : null}
          <Dialog
            id={dialogId}
            open={!closed && captured.open}
            label={approval ? "MCP context approval" : "MCP contexts"}
            title={approval ? "MCP context approval" : "MCP contexts"}
            columns={columns}
            style={{ layout: { padding: 0, gap: 0 } }}
            invokerId={options.invokerId}
            dismissible
            closeCommandId={boundCommand("mcpContext.close", ownedGeneration)}
            closeLabel="Back to MCP preferences"
            closeId={closeId}
          >
            {body}
          </Dialog>
        </OwnActions>
      );
    },
  });
  const unsubscribeArgs = args.subscribe(invalidate);
  const unsubscribeStored = stored.subscribe(invalidate);
  actions["mcpContext.refresh"] = (context) => {
    if (trusted(context, "mcpContext.refresh")) void load();
  };
  actions["mcpContext.next"] = (context) => {
    if (trusted(context, "mcpContext.next") && page?.nextCursor) void load(page.nextCursor);
  };
  actions["mcpContext.previous"] = (context) => {
    if (!trusted(context, "mcpContext.previous") || busy()) return;
    const next = previous.pop();
    if (next) acceptPage(next);
  };
  function openRow(context: UIActionContext, id: string): void {
    if (!trusted(context, `${ROW_COMMAND}${id}`) || busy()) return;
    const row = rows.find((candidate) => commandSegment(candidate.id) === id);
    if (!row) return;
    list.focus(row.id);
    list.setSelectedIds([row.id]);
    if (row.entry.family === "resources") args.setValue("{}");
    document(
      JSON.stringify(
        {
          untrustedMetadata: row.entry.descriptor,
          target: row.entry.target,
          source: row.entry.provenance,
        },
        null,
        2,
      ),
    );
  }
  /** A row owns its command only while the list still offers it. */
  function resolveAction(bound: string): ViewAction | undefined {
    const suffix = boundCommand("", ownedGeneration);
    const commandId = bound.endsWith(suffix) ? bound.slice(0, -suffix.length) : bound;
    if (commandId.startsWith(ROW_COMMAND)) {
      const id = commandId.slice(ROW_COMMAND.length);
      return rows.some((row) => commandSegment(row.id) === id)
        ? (context) => openRow(context, id)
        : undefined;
    }
    return Object.hasOwn(actions, commandId) ? actions[commandId] : undefined;
  }
  for (const command of SELECTION_COMMANDS)
    actions[command] = (context) => {
      // The host's own list navigation ids are not authored per generation.
      if (current() && context.commandId === command && !busy()) {
        list.dispatch({ kind: "command", commandId: command });
        invalidate();
      }
    };
  actions["mcpContext.retrieve"] = (context) => {
    if (trusted(context, "mcpContext.retrieve")) void retrieve();
  };
  actions["mcpContext.cancel"] = (context) => {
    if (trusted(context, "mcpContext.cancel")) void cancel();
  };
  actions["mcpContext.stored"] = (context) => {
    if (!trusted(context, "mcpContext.stored")) return;
    if (
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(stored.snapshot.value)
    ) {
      status = "Enter an exact stored operation UUID";
      invalidate();
      return;
    }
    void readOriginal({ operationId: stored.snapshot.value, profileId: captured.profileId }, 0);
  };
  actions["mcpContext.chunk-next"] = (context) => {
    if (trusted(context, "mcpContext.chunk-next") && original?.truncated)
      void readOriginal(
        original.reference,
        original.offset + Buffer.byteLength(original.text, "utf8"),
      );
  };
  actions["mcpContext.chunk-back"] = (context) => {
    if (!trusted(context, "mcpContext.chunk-back") || busy() || !original) return;
    const offset = chunkBack.pop();
    if (offset !== undefined) void readOriginal(original.reference, offset, true);
  };
  actions["mcpContext.details-back"] = (context) => {
    if (trusted(context, "mcpContext.details-back")) {
      detailOffset = Math.max(0, detailOffset - 4);
      invalidate();
    }
  };
  actions["mcpContext.details-next"] = (context) => {
    if (trusted(context, "mcpContext.details-next")) {
      detailOffset += 4;
      invalidate();
    }
  };
  actions["mcpContext.consent-reload"] = (context) => {
    if (trusted(context, "mcpContext.consent-reload") && approval) {
      offers = undefined;
      consent.update(approval, approval.binding, false, true);
      status = "Reloading exact runtime-issued consent offers";
      invalidate();
    }
  };
  actions["mcpContext.close"] = (context) => {
    if (trusted(context, "mcpContext.close")) close();
  };
  return {
    source,
    invokePromptCommand: (command, argumentsValue) => retrieve({ command, argumentsValue }),
    dispose() {
      if (disposed) return;
      if (pending) {
        const record = options.history.get(historyKey);
        if (record?.reference.operationId === pending.operationId) {
          record.status = "unknown";
          record.message = "View replaced before outcome · Read stored output";
        }
        void cancel();
      }
      disposed = true;
      closed = true;
      sequence++;
      unsubscribeApproval();
      unsubscribeArgs();
      unsubscribeStored();
      consent.dispose();
      source.dispose();
      list.dispose();
      args.dispose();
      stored.dispose();
    },
  };
}

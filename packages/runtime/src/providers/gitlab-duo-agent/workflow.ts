import { isRecord } from "../../../../protocol/src/value-guards.ts";

/** Rendered-goal byte budget: past SOFT a failure is read as overflow, at HARD nothing is sent. */
export const GOAL_SOFT_BYTES = 1_048_576;
export const GOAL_HARD_BYTES = 2_000_000;

const CLIENT_TYPE = "node-websocket";
const LANGUAGE_SERVER = "8.104.0";
const AGENT = "sypi_agent";
const PROMPT = "sypi_inline_prompt";
const CAPABILITIES = [
  "incremental_streaming",
  "read_file_chunked",
  "shell_command",
  "command_timeout",
  "tool_call_approval",
] as const;
/** Without `on_agent_reasoning` the service never tags commentary as reasoning. */
const UI_LOG_EVENTS = [
  "on_agent_reasoning",
  "on_agent_final_answer",
  "on_tool_execution_success",
  "on_tool_execution_failed",
] as const;

/** Worded so the host's overflow classifier recognises it and the session compacts. */
export function goalOverflowMessage(bytes: number): string {
  return `prompt is too long: ${bytes} bytes exceeds the GitLab Duo Agent goal byte budget (soft ${GOAL_SOFT_BYTES}, hard ${GOAL_HARD_BYTES})`;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly originalToolName: string;
  readonly serverName: string;
  readonly description: string;
  readonly inputSchema: string;
  readonly isApproved: true;
}

/** Chat tool definitions as the MCP tool list the workflow's `startRequest` carries. */
export function mcpTools(tools: readonly unknown[]): McpToolDefinition[] {
  const out: McpToolDefinition[] = [];
  for (const tool of tools) {
    const fn = isRecord(tool) && isRecord(tool["function"]) ? tool["function"] : undefined;
    if (fn === undefined || typeof fn["name"] !== "string") continue;
    out.push({
      name: fn["name"],
      originalToolName: fn["name"],
      serverName: "sypi",
      description: typeof fn["description"] === "string" ? fn["description"] : "",
      inputSchema: JSON.stringify(
        isRecord(fn["parameters"]) ? fn["parameters"] : { type: "object", properties: {} },
      ),
      isApproved: true,
    });
  }
  return out;
}

export function apiUrl(instance: string, path: string): string {
  return `https://${instance}${path}`;
}

export function socketUrl(
  base: { readonly instance: string; readonly service?: string },
  scope: { readonly namespaceId: string; readonly model: string },
): string {
  const url = new URL(
    base.service === undefined
      ? apiUrl(base.instance, "/api/v4/ai/duo_workflows/ws")
      : base.service,
  );
  url.protocol = "wss:";
  url.searchParams.set("root_namespace_id", scope.namespaceId);
  if (base.service === undefined) url.searchParams.set("namespace_id", scope.namespaceId);
  if (scope.model !== "") url.searchParams.set("user_selected_model_identifier", scope.model);
  url.searchParams.set("workflow_definition", "ambient");
  return url.toString();
}

export function socketHeaders(
  token: string,
  instance: string,
  namespaceId: string,
  extra: Readonly<Record<string, string>>,
): Record<string, string> {
  return {
    ...extra,
    authorization: `Bearer ${token}`,
    "x-gitlab-client-type": CLIENT_TYPE,
    "x-gitlab-language-server-version": LANGUAGE_SERVER,
    "user-agent": `unknown/unknown unknown/unknown gitlab-language-server/${LANGUAGE_SERVER}`,
    origin: `https://${instance}`,
    "x-gitlab-namespace-id": namespaceId,
    "x-gitlab-root-namespace-id": namespaceId,
  };
}

export const directAccessBody = (namespaceId: string) => ({
  workflow_definition: "ambient",
  root_namespace_id: `gid://gitlab/Group/${namespaceId}`,
});

export const createBody = (namespaceId: string) => ({
  workflow_definition: "ambient",
  environment: "ide",
  allow_agent_to_request_user: false,
  agent_privileges: [6],
  pre_approved_agent_privileges: [6],
  requires_duo_cli_enabled: false,
  namespace_id: namespaceId,
  goal: "",
});

/** Only the three flags the inline MCP flow needs; every other namespace setting is left alone. */
export const settingsBody = () => ({
  experiment_features_enabled: true,
  ai_settings_attributes: { duo_agent_platform_enabled: true, duo_workflow_mcp_enabled: true },
});

export const stopBody = () => ({ status_event: "stop" });

export interface DirectAccess {
  readonly token: string;
  /** Set when the service host, not the GitLab instance, takes the socket. */
  readonly service?: string;
  readonly headers: Readonly<Record<string, string>>;
}

const nonEmpty = (value: unknown) =>
  typeof value === "string" && value !== "" ? value : undefined;

export function parseDirectAccess(json: unknown): DirectAccess | undefined {
  if (!isRecord(json)) return undefined;
  const rails = isRecord(json["gitlab_rails"]) ? json["gitlab_rails"] : undefined;
  const dws = isRecord(json["duo_workflow_service"]) ? json["duo_workflow_service"] : undefined;
  const token =
    nonEmpty(rails?.["token"]) ??
    nonEmpty(dws?.["token"]) ??
    nonEmpty(json["duo_workflow_access_token"]) ??
    nonEmpty(json["workflow_token"]) ??
    nonEmpty(json["token"]) ??
    nonEmpty(json["access_token"]) ??
    nonEmpty(json["jwt"]);
  if (token === undefined) return undefined;
  const service = nonEmpty(dws?.["base_url"]);
  if (nonEmpty(rails?.["token"]) !== undefined || service === undefined)
    return { token, headers: {} };
  // The credential is about to follow the response's address: only a TLS host qualifies.
  if (!/^https:\/\/[^/\s]+/u.test(service)) return undefined;
  const headers: Record<string, string> = {};
  if (isRecord(dws?.["headers"]))
    for (const [name, value] of Object.entries(dws["headers"]))
      if (typeof value === "string") headers[name] = value;
  return { token, service, headers };
}

interface ChatPart {
  readonly type?: unknown;
  readonly text?: unknown;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as ChatPart[])
    .map((part) => (part.type === "text" && typeof part.text === "string" ? part.text : ""))
    .join("");
}

export interface RenderedConversation {
  readonly system: string;
  readonly goal: string;
}

/** Splits the chat messages into the flow's system prompt and the flattened goal. */
export function renderConversation(messages: readonly unknown[]): RenderedConversation {
  const system: string[] = [];
  const turns: { role: string; body: string }[] = [];
  for (const message of messages) {
    if (!isRecord(message) || typeof message["role"] !== "string") continue;
    const role = message["role"];
    const text = textOf(message["content"]);
    if (role === "system" || role === "developer") {
      system.push(text);
      continue;
    }
    const parts = text === "" ? [] : [text];
    if (role === "assistant" && Array.isArray(message["tool_calls"]))
      for (const call of message["tool_calls"]) {
        const fn = isRecord(call) && isRecord(call["function"]) ? call["function"] : undefined;
        if (fn !== undefined && typeof fn["name"] === "string")
          parts.push(
            `<ran ${fn["name"]}>${typeof fn["arguments"] === "string" ? fn["arguments"] : "{}"}</ran>`,
          );
      }
    if (role === "tool") {
      const id = typeof message["tool_call_id"] === "string" ? message["tool_call_id"] : "";
      parts.unshift(`[result of ${id}]`);
    }
    turns.push({ role, body: parts.join("\n") });
  }
  const goal =
    turns.length === 1 && turns[0]?.role === "user"
      ? turns[0].body
      : turns.map((turn) => `<|im_start|>${turn.role}\n${turn.body}<|im_end|>`).join("\n");
  return { system: system.join("\n\n"), goal };
}

const TAG_WS = String.raw`[\s\x1c-\x1f\x85]`;
const DANGEROUS_TAGS = ["goal", "system", "truncated_tool_output", "truncation_notice"] as const;
const TAG_PATTERNS = DANGEROUS_TAGS.map((tag) => {
  const name = tag.replace(/s/gu, "[sſ]").replace(/i/gu, "[iıİ]");
  return {
    tag,
    plain: new RegExp(String.raw`<${TAG_WS}*(\/?)${TAG_WS}*${name}${TAG_WS}*>`, "giu"),
    escaped: new RegExp(
      String.raw`\\{1,2}u003c${TAG_WS}*(\/?)${TAG_WS}*${name}${TAG_WS}*\\{1,2}u003e`,
      "giu",
    ),
  };
});

/**
 * The workflow service closes the socket (4400) on an inline flow whose prompt its own sanitizers
 * would change, so the same rewrites are applied first, to a fixed point.
 */
export function sanitizeFlowPrompt(prompt: string): string {
  let text = prompt.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu,
    "\uFFFD",
  );
  for (let pass = 0; pass < text.length + 2; pass++) {
    let next = text
      .replace(/\uDB40[\uDC00-\uDC7F\uDD00-\uDDEF]/gu, "")
      .replace(/\\udb40\\ud[c-f][0-9a-f]{2}/giu, "")
      .replace(/<!--[\s\S]*?-->/gu, "")
      .replace(/\\+u003c!--|<!--/giu, "&lt;!--")
      .replace(/\[(\/\/|comment)\]:/giu, "[$1]\u200b:");
    for (const { tag, plain, escaped } of TAG_PATTERNS) {
      next = next.replace(plain, (_match: string, slash: string) => `&lt;${slash}${tag}&gt;`);
      next = next.replace(escaped, (_match: string, slash: string) => `&lt;${slash}${tag}&gt;`);
    }
    if (next === text) return text;
    text = next;
  }
  throw new Error("GitLab Duo flow prompt sanitization did not converge");
}

export function flowConfig(systemPrompt: string) {
  return {
    version: "v1",
    environment: "ambient",
    flow: { entry_point: AGENT },
    components: [
      {
        name: AGENT,
        type: "AgentComponent",
        prompt_id: PROMPT,
        toolset: [],
        inputs: [{ from: "context:goal", as: "goal" }],
        ui_log_events: [...UI_LOG_EVENTS],
      },
    ],
    routers: [{ from: AGENT, to: "end" }],
    prompts: [
      {
        name: PROMPT,
        prompt_id: PROMPT,
        unit_primitives: ["duo_agent_platform"],
        prompt_template: {
          system: sanitizeFlowPrompt(systemPrompt),
          user: "{{goal}}",
          placeholder: "history",
        },
      },
    ],
  };
}

export interface StartInput {
  readonly workflowId: string;
  readonly namespaceId: string;
  readonly model: string;
  readonly conversation: RenderedConversation;
  readonly tools: readonly McpToolDefinition[];
}

export function startRequest(input: StartInput): StartRequest {
  return {
    workflowID: input.workflowId,
    clientVersion: "1.0",
    workflowDefinition: "ambient",
    goal: input.conversation.goal,
    workflowMetadata: JSON.stringify({
      environment: "ide",
      client_type: CLIENT_TYPE,
      namespaceId: input.namespaceId,
      rootNamespaceId: input.namespaceId,
      selectedModelIdentifier: input.model,
    }),
    additional_context: [],
    clientCapabilities: CAPABILITIES,
    mcpTools: input.tools,
    preapproved_tools: input.tools.map((tool) => tool.name),
    flowConfigSchemaVersion: "v1",
    flowConfig: flowConfig(input.conversation.system),
  };
}

export type StartRequest = Record<string, unknown>;

/** The start the service expects after a plan or tool-approval pause: no goal, an empty approval. */
export const approvalRequest = (start: StartRequest): StartRequest => ({
  ...start,
  goal: "",
  additional_context: [],
  approval: { approval: {} },
});

export const actionResponse = (requestID: string, text: string, error: boolean) => ({
  actionResponse: { requestID, plainTextResponse: error ? { error: text } : { response: text } },
});

export interface CheckpointEntry {
  readonly kind: "text" | "thinking" | "boundary";
  readonly key: string;
  readonly content: string;
}

export interface Checkpoint {
  readonly entries: readonly CheckpointEntry[];
  /** Token estimate of the agent's history, when the service reported one. */
  readonly used?: number;
}

const str = (value: unknown): string | undefined =>
  typeof value === "string" || typeof value === "number" ? String(value) : undefined;
const rec = (value: unknown, key: string): Record<string, unknown> | undefined => {
  const nested = isRecord(value) ? value[key] : undefined;
  return isRecord(nested) ? nested : undefined;
};

function parseJson(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Parses a socket frame; a frame that is not a JSON object is ignored by the caller. */
export function parseFrame(data: unknown): Record<string, unknown> | undefined {
  if (typeof data === "string") return parseJson(data);
  if (data instanceof ArrayBuffer) return parseJson(new TextDecoder().decode(data));
  if (data instanceof Uint8Array) return parseJson(new TextDecoder().decode(data));
  return undefined;
}

export function checkpointOf(event: Record<string, unknown>): Checkpoint | undefined {
  const raw =
    rec(rec(event, "action"), "newCheckpoint") ??
    rec(event, "newCheckpoint") ??
    rec(event, "checkpoint");
  if (raw === undefined) return undefined;
  let used: number | undefined;
  const usage = rec(event, "agent_context_usage");
  if (usage !== undefined)
    for (const value of Object.values(usage)) {
      const total = isRecord(value) ? value["total_tokens"] : undefined;
      if (typeof total === "number" && total >= 0) used = total;
    }
  const direct = str(raw["message"]) ?? str(raw["text"]) ?? str(raw["content"]);
  if (direct !== undefined && direct !== "")
    return {
      entries: [{ kind: "text", key: "direct:text", content: direct }],
      ...(used === undefined ? {} : { used }),
    };
  const json = typeof raw["checkpoint"] === "string" ? parseJson(raw["checkpoint"]) : undefined;
  const log = rec(json, "channel_values")?.["ui_chat_log"];
  if (!Array.isArray(log)) return used === undefined ? undefined : { entries: [], used };
  const entries: CheckpointEntry[] = [];
  log.forEach((entry: unknown, index) => {
    if (!isRecord(entry)) return;
    const type = str(entry["message_type"]);
    if (type === "agent") {
      const content = str(entry["content"]);
      if (content === undefined || content === "") return;
      const id = str(entry["message_id"]);
      const reasoning = str(entry["message_sub_type"]) === "reasoning";
      entries.push({
        kind: reasoning ? "thinking" : "text",
        key: id === undefined ? `${reasoning ? "reasoning" : "agent"}:${index}` : `agent:${id}`,
        content,
      });
    } else if (type === "request" || type === "tool")
      entries.push({ kind: "boundary", key: "", content: "" });
  });
  return { entries, ...(used === undefined ? {} : { used }) };
}

export interface Action {
  readonly requestID: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

function argumentsOf(value: unknown): Record<string, unknown> {
  if (typeof value === "string") return parseJson(value) ?? {};
  return isRecord(value) ? value : {};
}

/** The tool request the service hands the client, mapped to the tool the host runs. */
export function actionOf(event: Record<string, unknown>): Action | undefined {
  const wrapped = rec(event, "action") ?? rec(event, "workflowAction") ?? rec(event, "toolCall");
  if (wrapped !== undefined && wrapped["newCheckpoint"] !== undefined) return undefined;
  const source = wrapped ?? event;
  const name =
    wrapped === undefined
      ? (["runMCPTool", "run_mcp_tool"] as const).find((key) => rec(event, key))
      : (str(wrapped["name"]) ?? str(wrapped["action"]) ?? str(wrapped["type"]));
  if (name === undefined) return undefined;
  const requestID =
    str(source["requestID"]) ??
    str(source["requestId"]) ??
    str(source["id"]) ??
    str(event["requestID"]) ??
    str(event["requestId"]);
  if (requestID === undefined)
    throw new Error(`GitLab Duo Workflow action "${name}" has no requestID`);
  const args =
    wrapped === undefined
      ? (rec(event, name) ?? {})
      : (rec(wrapped, "args") ?? rec(wrapped, "arguments") ?? wrapped);
  if (name !== "runMCPTool" && name !== "run_mcp_tool")
    return { requestID, name, arguments: { ...args } };
  const raw = str(args["toolName"]) ?? str(args["tool_name"]) ?? str(args["name"]) ?? "";
  return { requestID, name: raw, arguments: argumentsOf(args["args"] ?? args["arguments"]) };
}

export function statusOf(event: Record<string, unknown>): string | undefined {
  return (
    str(event["status"]) ??
    str(rec(event, "workflowStatus")?.["status"]) ??
    str(rec(event, "newCheckpoint")?.["status"])
  );
}

export function failureOf(event: Record<string, unknown>, status: string): string {
  return str(event["error"]) ?? str(event["message"]) ?? status;
}

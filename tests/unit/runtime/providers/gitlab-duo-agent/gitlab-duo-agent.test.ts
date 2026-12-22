import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, afterAll } from "vitest";
import {
  createGitlabDuoAgentTransport,
  type AgentSocket,
} from "../../../../../packages/runtime/src/providers/gitlab-duo-agent/index.ts";
import {
  CredentialStore,
  type CredentialBinding,
} from "../../../../../packages/runtime/src/providers/_shared/credentials.ts";
import type {
  HostContext,
  HostRequest,
} from "../../../../../packages/runtime/src/providers/_shared/host-transport.ts";
import { ProviderAuth } from "../../../../../packages/runtime/src/providers/_shared/provider-auth.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PLACEHOLDER = "https://gitlab-duo-agent.invalid/v1/chat/completions";
const binding: CredentialBinding = {
  provider: "gitlab-duo-agent",
  accountId: "main",
  model: "default",
  kind: "chat-completions",
};

class FakeSocket implements AgentSocket {
  readonly sent: Record<string, unknown>[] = [];
  closed = false;
  private readonly listeners = new Map<string, ((event: never) => void)[]>();
  readonly url: string;
  readonly headers: Record<string, string>;
  private readonly onSend: (frame: Record<string, unknown>, socket: FakeSocket) => void;
  constructor(
    url: string,
    headers: Record<string, string>,
    onSend: (frame: Record<string, unknown>, socket: FakeSocket) => void,
  ) {
    this.url = url;
    this.headers = headers;
    this.onSend = onSend;
    queueMicrotask(() => this.fire("open", {}));
  }
  addEventListener(type: string, listener: (event: never) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  private fire(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event as never);
  }
  send(data: string): void {
    const frame = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(frame);
    queueMicrotask(() => this.onSend(frame, this));
  }
  emit(frame: unknown): void {
    this.fire("message", { data: JSON.stringify(frame) });
  }
  close(): void {
    this.closed = true;
  }
}

const log = (content: string) => ({
  newCheckpoint: {
    checkpoint: JSON.stringify({
      channel_values: {
        ui_chat_log: [{ message_type: "agent", message_id: "1", content }],
      },
    }),
  },
});

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown>;
}

function harness(
  onSend: (frame: Record<string, unknown>, socket: FakeSocket) => void,
  respond: (call: Call) => Response = () => Response.json({}),
) {
  const calls: Call[] = [];
  const sockets: FakeSocket[] = [];
  const transport = createGitlabDuoAgentTransport((url, headers) => {
    const socket = new FakeSocket(url, headers, onSend);
    sockets.push(socket);
    return socket;
  });
  const fetcher: typeof fetch = async (input, init) => {
    const call = {
      url: input instanceof Request ? input.url : input.toString(),
      method: init?.method ?? "GET",
      body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
        string,
        unknown
      >,
    };
    calls.push(call);
    if (call.url.endsWith("/duo_workflows/direct_access"))
      return Response.json({ gitlab_rails: { token: "dws-token" } });
    if (call.url.endsWith("/duo_workflows/workflows")) return Response.json({ id: 77 });
    return respond(call);
  };
  const context: HostContext = {
    fetcher,
    token: "glpat-account-token",
    binding,
    settings: { host: "gitlab.example.com", namespace: "42" },
    now: () => 1_800_000_000_000,
    protect: () => undefined,
  };
  const send = (body: unknown) => {
    const request: HostRequest = {
      url: PLACEHOLDER,
      method: "POST",
      headers: new Headers(),
      body: JSON.stringify(body),
      signal: undefined,
    };
    return transport.send(request, context);
  };
  return { calls, sockets, send };
}

const TOOL = {
  type: "function",
  function: {
    name: "read_file",
    description: "Read a file",
    parameters: { type: "object", properties: { path: { type: "string" } } },
  },
};

async function chunks(response: Response) {
  const out: {
    text: string;
    tools: { id: string | undefined; name: string | undefined; args: string | undefined }[];
  } = {
    text: "",
    tools: [],
  };
  for (const line of (await response.text()).split("\n")) {
    if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
    const delta = (JSON.parse(line.slice(6)) as { choices?: { delta?: Record<string, unknown> }[] })
      .choices?.[0]?.delta;
    if (typeof delta?.["content"] === "string") out.text += delta["content"];
    for (const call of (delta?.["tool_calls"] as
      | { id?: string; function?: { name?: string; arguments?: string } }[]
      | undefined) ?? [])
      out.tools.push({ id: call.id, name: call.function?.name, args: call.function?.arguments });
  }
  return out;
}

describe("GitLab Duo Agent workflow", () => {
  it("creates the workflow, starts it over the socket and streams its checkpoints", async () => {
    const { calls, sockets, send } = harness((frame, socket) => {
      if ("startRequest" in frame) {
        socket.emit(log("Hel"));
        socket.emit(log("Hello"));
        socket.emit({ status: "FINISHED" });
      }
    });
    const response = await send({
      model: "default",
      messages: [
        { role: "system", content: "Be brief <system>" },
        { role: "user", content: "hi" },
      ],
      tools: [TOOL],
    });
    expect((await chunks(response)).text).toBe("Hello");

    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      "PUT /api/v4/groups/42",
      "POST /api/v4/ai/duo_workflows/direct_access",
      "POST /api/v4/ai/duo_workflows/workflows",
      "PATCH /api/v4/ai/duo_workflows/workflows/77",
    ]);
    expect(calls[3]?.body).toEqual({ status_event: "stop" });
    expect(calls[0]?.body).toEqual({
      experiment_features_enabled: true,
      ai_settings_attributes: { duo_agent_platform_enabled: true, duo_workflow_mcp_enabled: true },
    });
    expect(calls[2]?.body).toMatchObject({ workflow_definition: "ambient", namespace_id: "42" });

    const socket = sockets[0];
    expect(socket?.url).toBe(
      "wss://gitlab.example.com/api/v4/ai/duo_workflows/ws?root_namespace_id=42&namespace_id=42&workflow_definition=ambient",
    );
    expect(socket?.headers["authorization"]).toBe("Bearer dws-token");
    const start = socket?.sent[0]?.["startRequest"] as Record<string, unknown>;
    expect(start).toMatchObject({
      workflowID: "77",
      workflowDefinition: "ambient",
      goal: "hi",
      preapproved_tools: ["read_file"],
      flowConfigSchemaVersion: "v1",
    });
    expect((start["mcpTools"] as { name: string; inputSchema: string }[])[0]).toMatchObject({
      name: "read_file",
      inputSchema: JSON.stringify(TOOL.function.parameters),
    });
    const flow = start["flowConfig"] as {
      flow: { entry_point: string };
      prompts: { prompt_template: { system: string } }[];
    };
    expect(flow.flow.entry_point).toBe("sypi_agent");
    // The tag a service-side sanitizer would rewrite is already rewritten.
    expect(flow.prompts[0]?.prompt_template.system).toBe("Be brief &lt;system&gt;");
    expect(socket?.closed).toBe(true);
  });

  it("hands a tool request to the host and returns its result on the same workflow", async () => {
    const { calls, sockets, send } = harness((frame, socket) => {
      if ("startRequest" in frame && !socket.sent.some((sent) => "actionResponse" in sent)) {
        socket.emit(log("Looking"));
        socket.emit({
          requestID: "req-1",
          runMCPTool: { name: "read_file", args: '{"path":"a.ts"}' },
        });
      } else if ("actionResponse" in frame) {
        socket.emit(log("Looking at it"));
        socket.emit({ status: "FINISHED" });
      }
    });
    const first = await chunks(
      await send({
        model: "default",
        messages: [{ role: "user", content: "read a.ts" }],
        tools: [TOOL],
      }),
    );
    expect(first.text).toBe("Looking");
    expect(first.tools).toEqual([{ id: "req-1", name: "read_file", args: '{"path":"a.ts"}' }]);
    expect(sockets[0]?.closed).toBe(false);

    const second = await chunks(
      await send({
        model: "default",
        tools: [TOOL],
        messages: [
          { role: "user", content: "read a.ts" },
          {
            role: "assistant",
            content: null,
            tool_calls: [
              { id: "req-1", type: "function", function: { name: "read_file", arguments: "{}" } },
            ],
          },
          { role: "tool", tool_call_id: "req-1", content: "export const a = 1" },
        ],
      }),
    );
    // Only the text after the first turn's, and no second workflow.
    expect(second.text).toBe(" at it");
    expect(sockets).toHaveLength(1);
    expect(calls.filter((call) => call.url.endsWith("/workflows"))).toHaveLength(1);
    expect(sockets[0]?.sent[1]).toEqual({
      actionResponse: { requestID: "req-1", plainTextResponse: { response: "export const a = 1" } },
    });
    expect(sockets[0]?.closed).toBe(true);
  });

  it("answers an approval pause with the empty approval start", async () => {
    const { sockets, send } = harness((frame, socket) => {
      if ("startRequest" in frame && socket.sent.length === 1)
        socket.emit({ status: "TOOL_CALL_APPROVAL_REQUIRED" });
      else if ("startRequest" in frame) socket.emit({ status: "FINISHED" });
    });
    await (await send({ model: "default", messages: [{ role: "user", content: "go" }] })).text();
    const resent = sockets[0]?.sent[1]?.["startRequest"] as Record<string, unknown>;
    expect(resent).toMatchObject({ goal: "", approval: { approval: {} }, workflowID: "77" });
  });

  it("refuses a goal at the hard budget without calling GitLab and labels a soft-budget failure as overflow", async () => {
    const hard = harness(() => undefined);
    const huge = await hard.send({
      model: "default",
      messages: [{ role: "user", content: "x".repeat(2_000_000) }],
    });
    expect(huge.status).toBe(400);
    expect(await huge.text()).toContain("prompt is too long: 2000000 bytes");
    expect(hard.calls).toEqual([]);

    const soft = harness((frame, socket) => {
      if ("startRequest" in frame) socket.emit({ status: "FAILED", error: "boom" });
    });
    const failed = await soft.send({
      model: "default",
      messages: [{ role: "user", content: "x".repeat(1_100_000) }],
    });
    expect(failed.status).toBe(400);
    expect(await failed.text()).toContain("prompt is too long");

    const small = harness((frame, socket) => {
      if ("startRequest" in frame) socket.emit({ status: "FAILED", error: "boom" });
    });
    const plain = await small.send({
      model: "default",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(plain.status).toBe(502);
    expect(await plain.text()).toContain("boom");
  });
});

describe("GitLab Duo Agent sign-in", () => {
  const open: ProviderAuth[] = [];
  afterEach(() => {
    for (const auth of open.splice(0)) auth.close();
  });

  it("authorizes with the editor application, takes the pasted vscode URL and refreshes with the redirect", async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-duo-agent-"));
    temporaryRoots.push(root);
    mkdirSync(join(root, "state"), { mode: 0o700 });
    mkdirSync(join(root, "workspace"), { mode: 0o700 });
    const bodies: { url: string; form: URLSearchParams }[] = [];
    let now = 1_800_000_000_000;
    const fetcher: typeof fetch = async (input, init) => {
      const form = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
      bodies.push({ url: input instanceof Request ? input.url : input.toString(), form });
      return Response.json({
        access_token: `glpat-${form.get("grant_type")}-0123456789abcdef`,
        refresh_token: "gl-refresh",
        expires_in: 7200,
      });
    };
    const auth = new ProviderAuth(
      new CredentialStore(join(root, "state"), join(root, "workspace")),
      fetcher,
      () => now,
    );
    open.push(auth);

    const challenge = await auth.begin("ui", "gitlab-duo-agent", binding);
    const url = new URL(challenge.url);
    expect(url.origin + url.pathname).toBe("https://gitlab.com/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe(
      "36f2a70cddeb5a0889d4fd8295c241b7e9848e89cf9e599d0eed2d8e5350fbf5",
    );
    expect(url.searchParams.get("scope")).toBe("api");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "vscode://gitlab.gitlab-workflow/authentication",
    );

    const state = url.searchParams.get("state") ?? "";
    const saved = await auth.finish(
      "ui",
      challenge.loginId,
      `vscode://gitlab.gitlab-workflow/authentication?code=abc&state=${state}`,
    );
    expect(bodies[0]?.url).toBe("https://gitlab.com/oauth/token");
    expect(Object.fromEntries(bodies[0]?.form ?? [])).toMatchObject({
      grant_type: "authorization_code",
      code: "abc",
      redirect_uri: "vscode://gitlab.gitlab-workflow/authentication",
    });

    now += 7_200_000;
    await auth.credential(saved.id);
    expect(Object.fromEntries(bodies.at(-1)?.form ?? [])).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: "gl-refresh",
      redirect_uri: "vscode://gitlab.gitlab-workflow/authentication",
    });
  });
});

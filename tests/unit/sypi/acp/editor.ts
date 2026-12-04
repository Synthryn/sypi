import { PassThrough } from "node:stream";
import { RpcError, RpcPeer } from "../../../../packages/runtime/src/acp/rpc.ts";
import { runAcpCommand } from "../../../../apps/sypi/src/cli/acp.ts";
import type { start } from "../headless/harness.ts";

type Updates = Record<string, unknown>[];
export type Permission = (params: Record<string, unknown>) => unknown;

/** An editor: the other end of the pipe, speaking ACP with the runtime's own codec. */
export async function editor(
  runtime: Awaited<ReturnType<typeof start>>,
  options: {
    permission?: Permission;
    fs?: (path: string) => string;
    /** Takes `fs/write_text_file`; the writes are listed in `writes`. */
    write?: boolean;
    args?: string[];
    env?: NodeJS.ProcessEnv;
  } = {},
) {
  const toServer = new PassThrough();
  const fromServer = new PassThrough();
  const updates: Updates = [];
  const permissions: Record<string, unknown>[] = [];
  const writes: { path: string; content: string }[] = [];
  const peer = new RpcPeer(fromServer, toServer, {
    request: async (method, params) => {
      const body = params as Record<string, unknown>;
      if (method === "session/request_permission") {
        permissions.push(body);
        return options.permission?.(body) ?? { outcome: { outcome: "cancelled" } };
      }
      if (method === "fs/read_text_file" && options.fs !== undefined)
        return { content: options.fs(String(body["path"])) };
      if (method === "fs/write_text_file" && options.write === true) {
        writes.push({ path: String(body["path"]), content: String(body["content"]) });
        return {};
      }
      throw new RpcError(-32601, method);
    },
    notification: (method, params) => {
      if (method === "session/update")
        updates.push((params as { update: Record<string, unknown> }).update);
    },
    closed: () => undefined,
  });
  const stderr: string[] = [];
  const exited = runAcpCommand(
    ["--workspace", runtime.workspace, ...(options.args ?? [])],
    { stdin: toServer, stdout: fromServer, stderr: (text) => void stderr.push(text) },
    options.env ?? {},
    runtime.open,
  );
  const call = <T = Record<string, unknown>>(method: string, params: unknown) =>
    peer.request<T>(method, params);
  const workspace = (): string => runtime.workspace;
  return {
    call,
    notify: (method: string, params: unknown) => peer.notify(method, params),
    updates,
    permissions,
    writes,
    stderr,
    workspace,
    async close() {
      toServer.end();
      return exited;
    },
    text: (from = 0) =>
      updates
        .slice(from)
        .filter((u) => u["sessionUpdate"] === "agent_message_chunk")
        .map((u) => (u["content"] as { text: string }).text)
        .join(""),
  };
}

export const init = (e: Awaited<ReturnType<typeof editor>>, fs = false, write = false) =>
  e.call("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: fs, writeTextFile: write } },
  });
export const newSession = async (e: Awaited<ReturnType<typeof editor>>) =>
  (await e.call<{ sessionId: string }>("session/new", { cwd: e.workspace(), mcpServers: [] }))
    .sessionId;
export const words = (value: string) => [{ type: "text", text: value }];
export const allow: Permission = (p) => ({
  outcome: {
    outcome: "selected",
    optionId: (p["options"] as { optionId: string }[]).find((o) => o.optionId === "once")?.optionId,
  },
});
export const deny: Permission = () => ({ outcome: { outcome: "selected", optionId: "deny" } });

import { STOPPED_NOTE } from "../../../../packages/runtime/src/context/request-notes.ts";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { AgentAccess } from "../../../../packages/runtime/src/providers/antigravity/agent.ts";
import type { RuntimeCommandGrant } from "../../../../packages/runtime/src/sessions/command-execution.ts";
import type {
  PrivateRuntimeApproval,
  PrivateRuntimeProvider,
} from "../../../../packages/runtime/src/service/application/types.ts";
import { reply } from "../../../helpers/messages-reply.ts";
import { withoutRequestContext } from "../../../helpers/request-context.ts";
import { withShortStateDirectory } from "../../../helpers/plugin-activation.ts";

// A run works in the folder of the window that sent it, though the runtime started in another.

export interface Window {
  /** What `client.runtime.open` returned to this window; its selection revision goes with each run. */
  opened: ControlObject;
  rpc: (method: string, params?: ControlObject) => Promise<ControlObject>;
  /** Every notification this window was sent, as JSON, in order. */
  notices: string[];
  /** The method of each, in the same order. */
  heard: string[];
  /**
   * Sends `text`, with any files attached, and resolves with the run's terminal status. A send
   * the runtime does not admit rejects with its reply, since no terminal status will follow.
   */
  run: (text: string, attachments?: ControlObject[]) => Promise<unknown>;
  /** Sends `text` and resolves once the runtime took it in; otherwise rejects with its reply. */
  submit: (text: string) => Promise<void>;
  close: () => Promise<void>;
}

export interface Fixture {
  folders: { a: string; b: string };
  /** What each tool call returned to the model, in order. */
  results: string[];
  /** Every request the model was sent, in order. */
  requests: string[];
  /** The file each file approval named, by approval, in order. */
  asked: Map<string, string>;
  /**
   * How the next file approvals are answered: once, unless a scope to keep them for is set, or not
   * at all while `hold` is set.
   */
  keep: { scope?: "workspace" | "all-workspaces"; hold?: true };
  /** While set, the model answers nothing until it settles; `asked` counts its requests. */
  model: { until?: Promise<void> | undefined; asked: number };
  /** The next command approval any window heard, left for the test to answer. */
  commandAsked: () => Promise<ControlObject>;
  window: (clientInstanceId: string, workspace: string) => Promise<Window>;
  /**
   * Closes every window and the runtime, runs `whileStopped` on the stopped runtime's state
   * directory, then starts it again in `launch` with `commandGrants`, or with no command policy
   * when they are `null`.
   */
  restart: (
    launch: string,
    commandGrants?: RuntimeCommandGrant[] | null,
    whileStopped?: (stateDirectory: string) => unknown,
  ) => Promise<void>;
}

// The last message, past a note that the user stopped a turn, picks the tool call: "read:<path>", "write:<path>", "edit:<folder>" (that folder's
// f.txt), "find:<word>", "send:<session>", "call:mcp" (the first MCP tool) or "run:<marker>" (a command
// that leaves <marker>.txt), "help:<text>" (the plugin tool that starts a helper agent) or "later:<marker>" (a background command that ends once <marker>.go is
// there). A turn ends once a result came back, or at once for "attach:".
const API_KEY = "synthetic-folder-key";

function model(body: string, results: string[]): Response {
  const request = JSON.parse(body) as {
    messages: { content: unknown }[];
    tools?: { name: string }[];
  };
  const turns = withoutRequestContext(request.messages) as typeof request.messages;
  const last = JSON.stringify(
    turns.findLast((turn) => !JSON.stringify(turn).includes(STOPPED_NOTE))?.content ?? "",
  );
  // The runtime cannot tell what else a reply that repeats the key gave away, so it holds the session.
  if (last.includes("echo:key")) return reply({ type: "text", text: `key ${API_KEY}` });
  if (last.includes("tool_result") || last.includes("attach:")) {
    results.push(last);
    return reply({ type: "text", text: "Done." });
  }
  const server = request.tools?.find((tool) => tool.name.startsWith("mcp_"));
  if (last.includes("call:mcp") && server)
    return reply({ type: "tool_use", id: `mcp-${results.length}`, name: server.name, input: {} });
  const helper = request.tools?.find((tool) => JSON.stringify(tool).includes("Starts a helper"));
  if (last.includes("help:") && helper)
    return reply({
      type: "tool_use",
      id: `help-${results.length}`,
      name: helper.name,
      input: { marker: "child-one" },
    });
  const marker = /run:(\w+)/.exec(last)?.[1];
  if (marker !== undefined)
    return reply({
      type: "tool_use",
      id: `run-${results.length}`,
      name: "command",
      input: {
        executable: realpathSync(process.execPath),
        argv: [
          "-e",
          `require("fs").writeFileSync("${marker}.txt", "ran"); process.stdout.write(process.cwd())`,
        ],
        cwd: ".",
        why: "leave a marker",
      },
    });
  const later = /later:(\w+)/.exec(last)?.[1];
  if (later !== undefined)
    return reply({
      type: "tool_use",
      id: `later-${results.length}`,
      name: "command",
      input: {
        executable: realpathSync(process.execPath),
        argv: [
          "-e",
          `const t = setInterval(() => require("fs").existsSync("${later}.go") && clearInterval(t), 20)`,
        ],
        cwd: ".",
        why: "wait for a file",
        background: true,
      },
    });
  const peer = /send:([\w-]+)/.exec(last)?.[1];
  if (peer !== undefined)
    return reply({
      type: "tool_use",
      id: `send-${results.length}`,
      name: "write",
      input: {
        path: `@agents/peers/${peer}`,
        mode: "create",
        expectedRevision: "target-absent",
        content: "read:f.txt",
      },
    });
  const query = /find:(\w+)/.exec(last)?.[1];
  if (query !== undefined)
    return reply({
      type: "tool_use",
      id: `find-${results.length}`,
      name: "workspace_search",
      input: { query, excludes: [], maxFiles: 10, maxBytes: 4096, maxResults: 10 },
    });
  const edited = /edit:([ab])/.exec(last)?.[1];
  if (edited !== undefined)
    return reply({
      type: "tool_use",
      id: `edit-${results.length}`,
      name: "edit",
      input: {
        path: "f.txt",
        expectedRevision: `sha256:${createHash("sha256").update(`text of folder ${edited}\n`).digest("hex")}`,
        replacement: "edited\n",
      },
    });
  const created = /write:([\w.]+)/.exec(last)?.[1];
  if (created !== undefined)
    return reply({
      type: "tool_use",
      id: `write-${results.length}`,
      name: "write",
      input: {
        path: created,
        mode: "create",
        expectedRevision: "target-absent",
        content: "made\n",
      },
    });
  // `last` is JSON, so a Windows path arrives with each backslash doubled.
  const asked = /read:((?:\\\\|[%\w./:~-])+)/.exec(last)?.[1]?.replaceAll("\\\\", "\\");
  const path = decodeURIComponent(asked ?? "missing");
  return reply({ type: "tool_use", id: `read-${results.length}`, name: "read", input: { path } });
}

export async function withFolders(
  run: (f: Fixture) => Promise<void>,
  options: {
    /** Where the launch folder's read grant points, relative to it. */
    readGrant?: (folders: Fixture["folders"]) => string;
    /** An agent that takes the runs instead of the model. */
    agent?: AgentAccess;
    /** The command grants the runtime is configured with. */
    commandGrants?: RuntimeCommandGrant[];
    /** How long a private session's work waits for its window to come back. */
    privateReturnMs?: number;
  } = {},
): Promise<void> {
  const { readGrant = () => ".", agent, commandGrants, privateReturnMs } = options;
  await withShortStateDirectory("sypi-folder-runs-", async (state) => {
    const root = realpathSync(state);
    const stateDirectory = join(root, "state");
    const folders = { a: join(root, "a"), b: join(root, "b") };
    mkdirSync(stateDirectory, { mode: 0o700 });
    for (const [name, folder] of Object.entries(folders)) {
      mkdirSync(folder);
      writeFileSync(join(folder, "f.txt"), `text of folder ${name}\n`);
    }
    const results: string[] = [];
    const requests: string[] = [];
    const asked = new Map<string, string>();
    const keep: Fixture["keep"] = {};
    const pause: Fixture["model"] = { asked: 0 };
    const commands = new Map<string, ControlObject>();
    const heard: ControlObject[] = [];
    const waiting: ((approval: ControlObject) => void)[] = [];
    const commandAsked = () =>
      new Promise<ControlObject>((resolve) => {
        const next = heard.shift();
        if (next === undefined) waiting.push(resolve);
        else resolve(next);
      });
    const base = {
      label: "Folder runs",
      credentialReference: "folder-credential",
      modelReference: "folder-model",
      fetcher: async (_url: unknown, init?: RequestInit) => {
        pause.asked += 1;
        await pause.until;
        requests.push(init?.body as string);
        return model(init?.body as string, results);
      },
    };
    const selection = { accountId: "folder-account", apiKey: API_KEY, model: "synthetic" };
    const provider: PrivateRuntimeProvider =
      agent === undefined
        ? {
            ...base,
            kind: "messages",
            selection,
            maxOutputTokens: 32,
            toolDescriptions: { read: "Read a file.", write: "Create a file." },
          }
        : { ...base, kind: "acp", selection, agent };
    const start = async (launch: string, grants: RuntimeCommandGrant[] | null | undefined) =>
      startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory: launch,
        grants: [
          { id: "root", directory: readGrant(folders), operations: ["read"] },
          { id: "writes", directory: ".", operations: ["write", "edit"] },
        ],
        ...(grants !== null && {
          commandPolicy: {
            limits: { deadlineMs: 300_000, cleanupBudgetMs: 60_000 },
            ...(grants === undefined ? {} : { grants }),
          },
        }),
        provider,
        ...(privateReturnMs === undefined ? {} : { privateReturnMs }),
      });
    let application = await start(folders.a, commandGrants);
    let connections: PrivateLocalConnection[] = [];
    // A body can end as soon as an approval is asked, before its answer is back.
    const answering = new Set<Promise<void>>();
    const stop = async () => {
      await Promise.all(answering);
      answering.clear();
      await Promise.all(connections.map(async (connection) => connection.close()));
      connections = [];
      await application.close();
    };
    const restart: Fixture["restart"] = async (launch, grants, whileStopped) => {
      await stop();
      await whileStopped?.(stateDirectory);
      application = await start(launch, grants);
    };
    let serial = 0;
    async function window(clientInstanceId: string, workspace: string): Promise<Window> {
      const connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
        clientInstanceId,
      });
      connections.push(connection);
      const peer = createRemoteProfilePeer(connection);
      // Each window hears every run's end in a shared session; a run waits for its own.
      const finished = new Map<unknown, (status: unknown) => void>();
      const notices: string[] = [];
      const heardHere: string[] = [];
      connection.onFrame((frame) => {
        const envelope = parseRpcEnvelope(frame);
        if (envelope.kind === "notification") {
          notices.push(JSON.stringify(envelope.params));
          heardHere.push(envelope.method);
        }
        if (envelope.kind === "notification" && envelope.method === "runtime.approval.pending") {
          const approval = envelope.params as unknown as PrivateRuntimeApproval;
          // Every window hears each approval; the first to hear it answers.
          if (!asked.has(approval.approvalId)) {
            asked.set(approval.approvalId, approval.resourcePath);
            if (keep.hold === undefined) answering.add(answerFile(peer, approval, keep.scope));
          }
        }
        if (
          envelope.kind === "notification" &&
          envelope.method === "runtime.command.approval.pending"
        ) {
          const approval = envelope.params as ControlObject;
          const id = approval["approvalId"] as string;
          if (!commands.has(id)) {
            commands.set(id, approval);
            const waiter = waiting.shift();
            if (waiter === undefined) heard.push(approval);
            else waiter(approval);
          }
        }
        if (envelope.kind === "notification" && envelope.method === "runtime.session.terminal") {
          const ended = envelope.params as ControlObject;
          finished.get(ended["submissionId"])?.(ended["status"]);
        }
      });
      const rpc = async (method: string, params: ControlObject = {}) => {
        const response = parseRpcEnvelope(
          await connection.sendFrame(encodeRpcRequest(method, `f-${++serial}`, params)),
        );
        if (response.kind !== "response" || "error" in response)
          throw new Error(`${method} failed: ${JSON.stringify(response)}`);
        return response.result as ControlObject;
      };
      const opened = await rpc("client.runtime.open", { workspace });
      const send = async (sequenceId: string, payload: ControlObject) => {
        const answer = await rpc("client.session.submit", {
          sequenceId,
          payload,
          selectionRevision: shown.opened["selectionRevision"],
        });
        if (answer["status"] !== "admitted")
          throw new Error(`client.session.submit was not admitted: ${JSON.stringify(answer)}`);
      };
      const shown: Window = {
        opened,
        rpc,
        notices,
        heard: heardHere,
        submit: async (text) => {
          await send(`${clientInstanceId}-${++serial}`, { text });
        },
        close: async () => {
          connections = connections.filter((entry) => entry !== connection);
          await connection.close();
        },
        run: (text, attachments) =>
          new Promise((resolve, reject) => {
            const sequenceId = `${clientInstanceId}-${++serial}`;
            finished.set(sequenceId, resolve);
            send(sequenceId, attachments === undefined ? { text } : { text, attachments }).catch(
              (error: unknown) => {
                finished.delete(sequenceId);
                reject(error);
              },
            );
          }),
      };
      return shown;
    }
    try {
      await run({
        folders,
        results,
        requests,
        asked,
        keep,
        model: pause,
        commandAsked,
        window,
        restart,
      });
    } finally {
      await stop();
    }
  });
}

/** Allows a file approval once, or keeps it for `scope` through the offer for that scope. */
async function answerFile(
  peer: ReturnType<typeof createRemoteProfilePeer>,
  approval: PrivateRuntimeApproval,
  scope: Fixture["keep"]["scope"],
): Promise<void> {
  if (scope === undefined) return peer.decideApproval(approval, "allow-once");
  const displayed = await peer.getApprovalOffers(approval);
  const offer = displayed.offers.find((entry) => entry.scope.kind === scope);
  return peer.decideApproval(approval, scope === "workspace" ? "always-workspace" : "always-all", {
    displayed,
    offerId: offer?.id ?? "none offered",
    highRiskConfirmed: false,
  });
}

/** The target an approval notice names, as the approval calls take it. */
export function targetOf(raised: ControlObject): ControlObject {
  return {
    approvalId: raised["approvalId"],
    callId: raised["callId"],
    execution: raised["execution"],
    binding: (raised["bindings"] as ControlObject)["decision"],
  };
}

/** Remembers the exact command for this folder, or for every folder. */
export async function remember(
  window: Window,
  raised: ControlObject,
  scope: "workspace" | "all-workspaces",
) {
  const target = targetOf(raised);
  const offers = await window.rpc("client.command.approval.offers.get", { target });
  const offer = (offers["offers"] as ControlObject[]).find(
    (entry) =>
      (entry["scope"] as ControlObject)["kind"] === scope &&
      (entry["selector"] as ControlObject)["mode"] === "exact",
  );
  await window.rpc("client.command.approval.decide", {
    target,
    decision: scope === "workspace" ? "always-workspace" : "always-all",
    offerId: offer?.["id"] ?? "none offered",
    revision: offers["revision"],
    expectedEpoch: offers["epoch"],
    highRiskConfirmed: offer?.["highRisk"] === true,
  });
}

/** `text` as it reads inside the JSON of a failed reply, where a Windows path's backslashes double. */
export const wired = (text: string): string => JSON.stringify(text).slice(1, -1);

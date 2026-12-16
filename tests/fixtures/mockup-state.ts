import { realpathSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../packages/protocol/src/session-catalog.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { answer, type Step } from "./mockup-provider.ts";

type Runtime = {
  readonly socketPath: string;
  readonly credentialPaths: { readonly user: string };
};

const SESSION = "Refactor auth middleware";
const BUSY_PROMPT = "Run the suite again";
export const QUEUED_PROMPT = "run the migration dry run again";
const JOBS_PROMPT = "Start the build and a watcher in the background";
const node = realpathSync(process.execPath);

const background = (script: string, why: string): string =>
  JSON.stringify({
    executable: node,
    argv: ["-e", script],
    cwd: ".",
    why,
    background: true,
    intent: null,
  });
const BUILD = "setInterval(() => {}, 1000)";
/** One tool call per answer (the chat-completions script's shape): build, then watcher, then a closing line. */
const jobSteps: readonly Step[] = [
  {
    text: "Starting the build and a watcher in the background. ",
    call: { id: "call_build", name: "command", args: JSON.parse(background(BUILD, "Build")) },
    cost: 0,
  },
  {
    call: { id: "call_watch", name: "command", args: JSON.parse(background(BUILD, "Watch")) },
    cost: 0,
  },
  { text: "Both are running in the background.", cost: 0 },
];

async function until<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const found = await read();
    if (found !== undefined) return found;
    await sleep(50);
  }
  throw new Error(`mockup state: timed out waiting for ${what}`);
}

/**
 * What the mockup shows beyond its sessions, reached through the runtime's own paths. `gate` wraps
 * the scripted model so a run can be held (to queue behind it) and so one prompt starts two
 * background commands; `seed` queues a message behind a stopped run, and `reopen` (run once the
 * runtime has restarted, which turns queued rows into suspended ones) starts the jobs.
 */
export function createMockupState() {
  let holding = false;
  let scripting = false;
  let scripted = 0;
  let heldStart!: () => void;
  const held = new Promise<void>((resolve) => (heldStart = resolve));

  const gate = <T extends { readonly fetcher: typeof fetch }>(provider: T): T => ({
    ...provider,
    fetcher: async (input, init) => {
      if (holding) {
        heldStart();
        await new Promise<never>((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("The operation was aborted", "AbortError")),
          ),
        );
      }
      if (!scripting) return provider.fetcher(input, init);
      const stream = typeof init?.body === "string" && init.body.includes('"stream":true');
      const step = jobSteps[Math.min(scripted++, jobSteps.length - 1)];
      return answer(step ?? { cost: 0 }, stream);
    },
  });

  async function open(runtime: Runtime) {
    const connection = await connectPrivateLocalService({
      socketPath: runtime.socketPath,
      credentialPath: runtime.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(connection);
    await peer.openWorkspace();
    const page = await peer.pageSessionCatalog?.(
      { ...DEFAULT_SESSION_CATALOG_QUERY, view: "all" },
      undefined,
    );
    const row = page?.sessions.find((session) => session.metadata.title === SESSION);
    if (!row) throw new Error(`mockup state: the ${SESSION} session is not seeded`);
    await peer.openSession(row.identity.sessionId);
    let serial = 0;
    const rpc = async (method: string, params: ControlObject = {}): Promise<ControlObject> => {
      const reply = parseRpcEnvelope(
        await connection.sendFrame(encodeRpcRequest(method, `mockup-${++serial}`, params)),
      );
      if (reply.kind !== "response" || "error" in reply) throw new Error(JSON.stringify(reply));
      return reply.result as ControlObject;
    };
    const submit = async (text: string): Promise<void> => {
      const selected = await rpc("client.runtime.open");
      const result = await rpc("client.session.submit", {
        sequenceId: `mockup-${++serial}`,
        payload: { text },
        selectionRevision: selected["selectionRevision"],
      });
      if (result["status"] !== "admitted") throw new Error(JSON.stringify(result));
    };
    return { connection, peer, rpc, submit, sessionId: row.identity.sessionId };
  }

  return {
    gate,
    /** Offers the model the command tool (no standing grants: each command still asks). */
    commandPolicy: { grants: [] },

    /** Names the profile `default`, then queues a message behind a run that is stopped, so it stays queued. */
    async seed(runtime: Runtime): Promise<void> {
      const { connection, peer, rpc, submit } = await open(runtime);
      try {
        const profileId = peer.listProfiles()[0]?.id;
        if (profileId === undefined) throw new Error("mockup state: no profile");
        await peer.updateDraftName(profileId, "default");
        await peer.saveDraft(profileId);
        holding = true;
        await submit(BUSY_PROMPT);
        await held;
        await submit(QUEUED_PROMPT);
        const { status: _status, ...target } = (await rpc("client.runtime.open"))[
          "activeStop"
        ] as ControlObject;
        await rpc("client.session.stop", target);
        holding = false;
        await until(async () => {
          const snapshot = await rpc("client.queue.snapshot");
          const rows = snapshot["rows"] as ControlObject[];
          const stopped = !rows.some((row) => row["state"] === "running");
          return stopped && (snapshot["pausedSessions"] as unknown[]).length > 0 ? true : undefined;
        }, "the stopped run to pause the queue");
      } finally {
        holding = false;
        await connection.close();
      }
    },

    /** Starts two background jobs in the session; they run until the runtime ends. */
    async reopen(runtime: Runtime): Promise<void> {
      const { connection, peer, rpc, submit, sessionId } = await open(runtime);
      try {
        await rpc("client.queue.continue");
        scripting = true;
        await submit(JOBS_PROMPT);
        await until(async () => {
          const queue = await rpc("client.queue.snapshot");
          for (const waiting of queue["waitingApprovals"] as ControlObject[])
            await peer.decideCommandApproval(waiting["target"] as never, "allow-once");
          const opened = await rpc("client.session.open", { sessionId });
          return ((opened["jobs"] as unknown[] | undefined)?.length ?? 0) >= 2 ? true : undefined;
        }, "both jobs to start");
        await until(async () => {
          const rows = (await rpc("client.queue.snapshot"))["rows"] as ControlObject[];
          return rows.some((row) => row["state"] === "running") ? undefined : true;
        }, "the jobs run to end");
        scripting = false;
      } finally {
        scripting = false;
        await connection.close();
      }
    },
  };
}

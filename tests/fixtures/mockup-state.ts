import { setTimeout as sleep } from "node:timers/promises";
import { SETTINGS } from "../../apps/sypi/src/config/definitions.ts";
import { modelsRecent } from "../../apps/sypi/src/config/domains/models-extra.ts";
import { Settings } from "../../apps/sypi/src/config/settings.ts";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../packages/protocol/src/session-catalog.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";

type Runtime = {
  readonly socketPath: string;
  readonly credentialPaths: { readonly user: string };
};

const SESSION = "Refactor auth middleware";
const BUSY_PROMPT = "Run the suite again";
export const QUEUED_PROMPT = "run the migration dry run again";

async function until<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const found = await read();
    if (found !== undefined) return found;
    await sleep(50);
  }
  throw new Error(`mockup state: timed out waiting for ${what}`);
}

/** What every mockup model can do: read images, reason and call tools. */
const CAPABLE = { vision: true, tools: true, reasoning: ["low", "medium", "high"] };

/** Lists the models the mockup's signed-in accounts offer; every other address is unreachable. */
const accountFetcher: typeof fetch = async (input) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://api.openai.com/v1/models"))
    return Response.json({
      data: [
        {
          id: "gpt-5",
          context_window: 400_000,
          pricing: { input: 1.25, output: 10 },
          capabilities: CAPABLE,
        },
      ],
    });
  if (url.startsWith("https://api.anthropic.com/v1/models")) {
    const on = { supported: true };
    return Response.json({
      data: [
        {
          id: "claude-opus-5",
          display_name: "claude-opus-5",
          max_input_tokens: 200_000,
          created_at: "2026-03-18T00:00:00Z",
          pricing: { input: 15, output: 75 },
          capabilities: {
            image_input: on,
            thinking: { supported: true, types: { enabled: on } },
          },
        },
      ],
    });
  }
  if (url.startsWith("https://generativelanguage.googleapis.com/"))
    return Response.json({
      models: [
        {
          name: "models/gemini-3-pro",
          displayName: "gemini-3-pro",
          supportedGenerationMethods: ["generateContent"],
          inputTokenLimit: 1_000_000,
          pricing: { input: 2, output: 12 },
          thinking: true,
          capabilities: { vision: true, tools: true },
        },
      ],
    });
  // Mistral accepts the key but lists no models, so only its default shows.
  if (url.startsWith("https://api.mistral.ai/")) return Response.json({ data: [] });
  return new Response("not found", { status: 404 });
};

/**
 * What the mockup shows beyond its sessions, reached through the runtime's own paths. `gate` wraps
 * the scripted model so a run can be held (to queue behind it); `seed` queues a message behind a
 * stopped run, and `reopen` (run once the runtime has restarted, which turns queued rows into
 * suspended ones) resumes the queue.
 */
export function createMockupState() {
  let holding = false;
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
      return provider.fetcher(input, init);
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
    accountFetcher,
    /** Offers the model the command tool (no standing grants: each command still asks). */
    commandPolicy: { grants: [] },

    /** Names the profile `default`, then queues a message behind a run that is stopped, so it stays queued. */
    async seed(runtime: Runtime, home?: string): Promise<void> {
      const { connection, peer, rpc, submit } = await open(runtime);
      try {
        const profileId = peer.listProfiles()[0]?.id;
        if (profileId === undefined) throw new Error("mockup state: no profile");
        await peer.updateDraftName(profileId, "default");
        await peer.saveDraft(profileId);
        const keys = new Map<string, string>();
        for (const [provider, model] of [
          ["responses", "gpt-5"],
          ["generate-content", "gemini-3-pro"],
          ["messages", "claude-opus-5"],
          ["mistral", "devstral-medium-latest"],
        ] as const) {
          const signedIn = await peer.providerAuth?.({
            action: "api-key",
            account: { provider, accountId: provider, model, optionsJson: "" },
            apiKey: `fixture-${provider}-key`,
          });
          const account = signedIn?.accounts.find((own) => own.provider === provider);
          if (account !== undefined) keys.set(model, `${account.id}/${model}`);
        }
        // The picker's Recent section: the models chosen lately, kept in the client's settings as the picker keeps them.
        const recent = ["gpt-5", "gemini-3-pro", "claude-opus-5"].flatMap(
          (model) => keys.get(model) ?? [],
        );
        if (home !== undefined && recent.length > 0) {
          const saved = new Settings({ registry: SETTINGS, home }).set(
            modelsRecent,
            recent.join(","),
            "global",
          );
          if (!saved.ok) throw new Error(`mockup state: ${saved.message}`);
        }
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

    /** Resumes the queue the restart paused; the refactor's last turn then starts the background jobs. */
    async reopen(runtime: Runtime): Promise<void> {
      const { connection, rpc } = await open(runtime);
      try {
        await rpc("client.queue.continue");
      } finally {
        await connection.close();
      }
    },
  };
}

import { setTimeout as sleep } from "node:timers/promises";
import { SETTINGS } from "../../apps/sypi/src/config/definitions.ts";
import {
  modelPresets,
  type ModelPreset,
} from "../../apps/sypi/src/config/domains/model-presets.ts";
import { modelsSources } from "../../apps/sypi/src/config/domains/models-catalogs.ts";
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

const REASONING = ["low", "medium", "high"];

const anthropicModel = (
  id: string,
  released: string,
  price: [number, number],
  options: { tools?: boolean; thinking?: boolean; deprecated?: boolean } = {},
) => ({
  id,
  display_name: id,
  max_input_tokens: 200_000,
  created_at: `${released}T00:00:00Z`,
  pricing: { input: price[0], output: price[1] },
  ...(options.deprecated ? { lifecycle: "deprecated" } : {}),
  capabilities: {
    image_input: { supported: true },
    ...(options.thinking === false
      ? {}
      : { thinking: { supported: true, types: { enabled: { supported: true } } } }),
  },
});

const openaiModel = (
  id: string,
  context: number,
  price: [number, number],
  capabilities: { vision: boolean; reasoning: boolean },
) => ({
  id,
  context_window: context,
  pricing: { input: price[0], output: price[1] },
  capabilities: {
    vision: capabilities.vision,
    tools: true,
    ...(capabilities.reasoning ? { reasoning: REASONING } : {}),
  },
});

/** Set once the accounts are signed in: xAI took its key, but then its model list is refused. */
let signedIn = false;

/** Lists the models the mockup's signed-in accounts offer; every other address is unreachable. */
const accountFetcher: typeof fetch = async (input) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://api.openai.com/v1/models"))
    return Response.json({
      data: [
        openaiModel("gpt-5", 400_000, [1.25, 10], { vision: true, reasoning: true }),
        openaiModel("gpt-5-mini", 400_000, [0.25, 2], { vision: true, reasoning: true }),
        openaiModel("o4", 200_000, [10, 40], { vision: false, reasoning: true }),
        openaiModel("gpt-4o", 128_000, [2.5, 10], { vision: true, reasoning: false }),
      ],
    });
  if (url.startsWith("https://api.anthropic.com/v1/models"))
    return Response.json({
      data: [
        anthropicModel("claude-sonnet-5", "2026-02-10", [3, 15]),
        anthropicModel("claude-opus-5", "2026-03-18", [15, 75]),
        anthropicModel("claude-haiku-4", "2025-10-08", [0.8, 4], { thinking: false }),
        anthropicModel("claude-3-7-sonnet", "2025-02-24", [3, 15], { deprecated: true }),
      ],
    });
  if (url.startsWith("https://generativelanguage.googleapis.com/"))
    return Response.json({
      models: [
        { id: "gemini-3-pro", price: { input: 2, output: 12 } },
        { id: "gemini-3-flash", price: { input: 0.3, output: 2.5 } },
      ].map(({ id, price }) => ({
        name: `models/${id}`,
        displayName: id,
        supportedGenerationMethods: ["generateContent"],
        inputTokenLimit: 1_000_000,
        pricing: price,
        thinking: true,
        capabilities: { vision: true, tools: true },
      })),
    });
  // The public catalog knows two more Anthropic models than the plan lists, so the plan is limited.
  if (url.startsWith("https://models.dev/"))
    return Response.json({
      anthropic: {
        models: Object.fromEntries(
          [
            "claude-sonnet-5",
            "claude-opus-5",
            "claude-haiku-4",
            "claude-3-7-sonnet",
            "claude-fable-5",
            "claude-opus-4-1",
          ].map((id) => [
            id,
            { name: id, limit: { context: 200_000, output: 64_000 }, tool_call: true },
          ]),
        ),
      },
    });
  // Mistral accepts the key but lists no models, so only its default shows.
  if (url.startsWith("https://api.mistral.ai/")) return Response.json({ data: [] });
  if (url.startsWith("https://api.x.ai/")) {
    if (signedIn) throw new DOMException("The operation timed out", "TimeoutError");
    return Response.json({ data: [{ id: "grok-4" }] });
  }
  if (url.startsWith("http://127.0.0.1:11434/"))
    return Response.json({
      data: [
        { id: "qwen3-coder:30b", context_window: 32_000, capabilities: { tools: true } },
        {
          id: "llama4:scout",
          context_window: 128_000,
          capabilities: { vision: true, tools: true },
        },
      ],
    });
  return new Response("not found", { status: 404 });
};

/** The accounts the picker lists, in its order: provider and the model the account starts on. */
/** Which account lists a model: each model is kept under it, as the picker keeps them. */
const providerOf = (model: string): string =>
  model.startsWith("claude")
    ? "messages"
    : model.startsWith("gemini")
      ? "generate-content"
      : model.includes(":")
        ? "ollama"
        : "responses";

const ACCOUNTS = [
  ["messages", "claude-sonnet-5"],
  ["responses", "gpt-5"],
  ["generate-content", "gemini-3-pro"],
  ["mistral", "devstral-medium-latest"],
  ["xai", "grok-4"],
  ["ollama", "qwen3-coder:30b"],
] as const;

/** Models chosen lately, latest first (the picker's Recent section). */
const RECENT = ["gpt-5", "gemini-3-pro", "claude-opus-5"];

/** The presets the picker lists: name, model and the reasoning effort it applies. */
const PRESETS = {
  fast: ["claude-haiku-4", "low"],
  deep: ["claude-opus-5", "high"],
  review: ["gpt-5", "medium"],
  local: ["qwen3-coder:30b", ""],
} as const;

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
        const accountOf = new Map<string, string>();
        for (const [provider, model] of ACCOUNTS) {
          const result = await peer
            .providerAuth?.({
              action: "api-key",
              account: { provider, accountId: provider, model, optionsJson: "" },
              apiKey: provider === "ollama" ? "" : `fixture-${provider}-key`,
            })
            .catch((error: unknown) => {
              throw new Error(`mockup state: ${provider} sign-in failed: ${String(error)}`);
            });
          const account = result?.accounts.find((own) => own.provider === provider);
          if (account !== undefined) accountOf.set(model, account.id);
        }
        signedIn = true;
        const keyOf = (model: string): string | undefined => {
          const account = ACCOUNTS.map(
            ([provider, own]) => [provider, accountOf.get(own)] as const,
          ).find(([provider]) => provider === providerOf(model))?.[1];
          return account === undefined ? undefined : `${account}/${model}`;
        };
        if (home !== undefined) {
          const settings = new Settings({ registry: SETTINGS, home });
          const recent = RECENT.flatMap((model) => keyOf(model) ?? []);
          const presets: Record<string, ModelPreset> = {};
          for (const [name, [model, effort]] of Object.entries(PRESETS)) {
            const account = keyOf(model)?.split("/")[0];
            const used =
              account === undefined
                ? undefined
                : await peer.providerAuth?.({ action: "use-model", credentialId: account, model });
            if (used?.selected !== undefined)
              presets[name] = {
                credential: used.selected.credentialReference,
                model: used.selected.modelReference,
                label: model,
                effort,
              };
          }
          const order = SETTINGS.get("models.providerOrder");
          if (order === undefined) throw new Error("mockup state: no provider order setting");
          for (const saved of [
            settings.set(
              order,
              "messages,responses,generate-content,mistral,xai,ollama,Anthropic,OpenAI,Google,Mistral,xAI,Ollama",
              "global",
            ),
            settings.set(modelsRecent, recent.join(","), "global"),
            settings.set(modelsSources, "provider,models.dev", "global"),
            settings.set(modelPresets, presets, "global"),
          ])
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

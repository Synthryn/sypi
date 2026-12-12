import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { chatProvider } from "../../../../packages/runtime/src/providers/registry.ts";
import {
  createClientStore,
  type ClientStore,
} from "../../../../apps/sypi/src/state/client-store.ts";
import { connectRuntime, type RuntimeSession } from "../../../../apps/sypi/src/runtime/connect.ts";
import { withWorkspaceSwitch } from "../../../../apps/sypi/src/runtime/workspace-switch.ts";

const GROQ_MODEL = chatProvider("groq")?.defaultModel ?? "";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const step of cleanup.splice(0).toReversed()) await step();
});

const chunk = (content: string): string =>
  `data: ${JSON.stringify({
    id: "c",
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "qwen-3.8-27b",
    choices: [{ index: 0, delta: { reasoning: "ok", content }, finish_reason: "stop" }],
  })}\n\ndata: [DONE]\n\n`;

interface Runtime {
  readonly session: RuntimeSession;
  readonly workspace: string;
  readonly requests: string[];
}

/** A real runtime over its own state directory and workspace; its model answers "<name> N". */
async function start(name: string, client: ClientStore): Promise<Runtime> {
  const root = mkdtempSync(join(realpathSync(tmpdir()), `sypi-switch-${name}-`));
  const stateDirectory = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspace);
  const requests: string[] = [];
  const fetcher: typeof fetch = (_input, init) => {
    requests.push(typeof init?.body === "string" ? init.body : "");
    return Promise.resolve(
      new Response(chunk(`${name} ${requests.length}`), {
        headers: { "content-type": "text/event-stream" },
      }),
    );
  };
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
    provider: {
      kind: "chat-completions",
      service: "cerebras",
      cerebras: { reasoningEffort: "low", clearThinking: true },
      label: `Offline ${name}`,
      credentialReference: `${name}-credential`,
      modelReference: `${name}-model`,
      selection: { accountId: `${name}-account`, apiKey: `${name}-key`, model: "qwen-3.8-27b" },
      fetcher,
    },
  });
  const session = await connectRuntime(
    { socketPath: app.socketPath, userCredentialPath: app.credentialPaths.user },
    workspace,
    client,
  );
  cleanup.push(async () => {
    await session.close();
    await app.waitForActiveDispatches();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { session, workspace, requests };
}

const textsOf = (client: ClientStore, sessionId: string): string[] => {
  client.flush();
  const { entities } = client.get();
  return (entities.sessions[sessionId]?.messageIds ?? []).flatMap((id) =>
    (entities.messages[id]?.blockIds ?? []).map((block) => entities.blocks[block]?.text ?? ""),
  );
};

const runsOf = (client: ClientStore, sessionId: string): string[] => {
  client.flush();
  return Object.values(client.get().entities.runs)
    .filter((run) => run.sessionId === sessionId)
    .map((run) => run.status);
};

describe("/cd between two real runtimes", () => {
  it("serves sends, MCP, models and subscription pauses from the runtime it moved to", async () => {
    // The second runtime's signed-in account is rate limited by its provider.
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL | Request) =>
        Promise.resolve(
          String(input instanceof Request ? input.url : input).endsWith("/chat/completions")
            ? new Response("slow down", { status: 429, headers: { "retry-after": "3600" } })
            : Response.json({ data: [{ id: GROQ_MODEL }] }),
        ),
      ),
    );
    const client = createClientStore({ schedule: () => () => undefined });
    const first = await start("first", client);
    const second = await start("second", client);

    // Only the second runtime has an MCP server and a signed-in account.
    const saved = await second.session.mcp.save({
      id: "docs",
      name: "docs",
      enabled: true,
      scope: "profile",
      transport: {
        kind: "stdio",
        command: process.execPath,
        argv: ["-e", "setInterval(() => undefined, 1000)"],
      },
    });
    expect(saved).toEqual({ ok: true });
    const providers = await second.session.models.providers();
    if (!providers.ok) throw new Error(providers.reason);
    const groq = providers.providers.find(
      (entry) => entry.id === "groq" && entry.flow === "api-key",
    );
    if (groq === undefined) throw new Error("no groq sign-in offered");
    expect(
      await second.session.models.apiKey(
        groq,
        { accountId: "groq-second", model: GROQ_MODEL, optionsJson: "" },
        "sk-second-0123456789",
      ),
    ).toMatchObject({ ok: true, models: [{ model: GROQ_MODEL }] });

    const switched = withWorkspaceSwitch({
      initial: first.session,
      open: () => Promise.resolve(second.session),
      released: () => Promise.resolve(),
    });
    const listed = async () => {
      const mcp = await switched.mcp.list();
      const models = await switched.models.models();
      return {
        servers: mcp.ok ? mcp.servers.map((server) => server.id) : [],
        providers: models.ok ? models.models.map((entry) => entry.provider) : [],
      };
    };

    const before = first.session.sessionId;
    if (before === undefined) throw new Error("no session opened");
    expect(await switched.control.send("hello one")).toEqual({ ok: true });
    await vi.waitFor(() => expect(textsOf(client, before)).toContain("first 1"));
    // The reply's text lands before the run's end; a session is left only once its run is over.
    await vi.waitFor(() => expect(runsOf(client, before)).toEqual(["done"]), { timeout: 8000 });
    expect(await listed()).toEqual({ servers: [], providers: [] });

    expect(await switched.control.changeDirectory?.(second.workspace)).toMatchObject({ ok: true });
    expect(switched.status.workspace).toBe(second.workspace);
    const after = switched.sessionId;
    if (after === undefined) throw new Error("no session after the move");

    // Sends go to the second runtime.
    expect(await switched.control.send("hello two")).toEqual({ ok: true });
    await vi.waitFor(() => expect(textsOf(client, after)).toContain("second 1"));
    await vi.waitFor(() => expect(runsOf(client, after)).toEqual(["done"]), { timeout: 8000 });
    expect(first.requests).toHaveLength(1);
    expect(second.requests).toHaveLength(1);

    // MCP and models are the second runtime's.
    const now = await listed();
    expect(now.servers).toEqual(["docs"]);
    expect(now.providers).toContain("groq");

    // Its account is paused by the provider and the client shows that pause. A session that
    // already ran on another model cannot carry its context to a new provider, so it starts fresh.
    const fresh = await switched.control.newSession?.();
    if (fresh === undefined || !fresh.ok) throw new Error(JSON.stringify(fresh));
    const models = await switched.models.models();
    const entry = models.ok ? models.models.find((item) => item.provider === "groq") : undefined;
    if (entry === undefined) throw new Error("no groq model listed");
    expect(await switched.models.select(entry, undefined, false)).toEqual({ ok: true });
    expect(first.session.subscription.pauses.get()).toEqual([]);
    await switched.control.send("hello three");
    await vi.waitFor(() => expect(switched.subscription.pauses.get()).toHaveLength(1), {
      timeout: 8000,
    });
    expect(switched.subscription.pauses.get()[0]).toMatchObject({ provider: "groq" });
  }, 45_000);
});

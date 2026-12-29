import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { notification } from "../../../helpers/service-provider-rpc.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeerWithProviderBindings,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { Redactor } from "../../../../packages/runtime/src/redaction/redactor.ts";
import {
  describeRejection,
  describeTransportFailure,
} from "../../../../packages/runtime/src/service/provider-failure.ts";

const plainRedact = (text: string): string => new Redactor().text("transcript", text);
const API_KEY = "synthetic-key-0123456789";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Directories {
  readonly workspace: string;
  readonly state: string;
}

function directories(): Directories {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-failure-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const state = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(state, { mode: 0o700 });
  return { workspace, state };
}

async function launch(
  dirs: Directories,
  fetcher: typeof fetch,
  action: (
    peer: RemoteProfilePeerWithProviderBindings,
    profileId: string,
    say: () => Promise<string>,
    stopWhen: (sent: Promise<unknown>) => Promise<void>,
  ) => Promise<void>,
) {
  const application = await startPrivateRuntimeApplication({
    stateDirectory: dirs.state,
    workspaceDirectory: dirs.workspace,
    provider: {
      label: "Synthetic",
      credentialReference: "fixture-credential",
      modelReference: "fixture-model",
      selection: { accountId: "fixture-account", apiKey: API_KEY, model: "fixture-model" },
      fetcher,
    },
    additionalProviders: [
      {
        label: "Alternate",
        credentialReference: "alt-credential",
        modelReference: "alt-model",
        selection: { accountId: "alt-account", apiKey: "synthetic-alt-key", model: "alt-model" },
        fetcher,
      },
    ],
  });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(client);
  try {
    const profileId = (await peer.openWorkspace()).runtime.profile.id;
    let sequence = 0;
    const say = async (): Promise<string> => {
      const id = `say-${++sequence}`;
      const done = notification(
        client,
        "runtime.session.terminal",
        (notice) => (notice.params as ControlObject)["submissionId"] === id,
      );
      await client.sendFrame(
        encodeRpcRequest("client.session.submit", `${id}-rpc`, {
          sequenceId: id,
          payload: { text: "hello" },
          selectionRevision: peer.getSelectionRevision?.(profileId) as string,
        }),
      );
      await done;
      const transcript = (await peer.openWorkspace()).runtime.transcript;
      return transcript.filter((entry) => entry.kind === "assistant").at(-1)?.content ?? "";
    };
    /** Presses Stop on the running turn once \`sent\` says the provider has the request. */
    const stopWhen = async (sent: Promise<unknown>): Promise<void> => {
      const active = notification(client, "runtime.session.stop.state", (notice) =>
        Boolean(((notice.params as ControlObject)["snapshot"] as ControlObject)["activeStop"]),
      );
      await sent;
      const snapshot = ((await active).params as ControlObject)["snapshot"] as ControlObject;
      const { status: _, ...target } = snapshot["activeStop"] as ControlObject;
      await client.sendFrame(encodeRpcRequest("client.session.stop", "stop-rpc", target));
    };
    await action(peer, profileId, say, stopWhen);
  } finally {
    await client.close();
    await application.close();
  }
}

const sse = (body: string) =>
  new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
const frame = (type: string, data: object) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const answer = () => {
  const item = {
    id: "ok-item",
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text: "Recovered." }],
  };
  return sse(
    frame("response.output_item.added", {
      response_id: "ok",
      output_index: 0,
      item: { ...item, content: [] },
    }) +
      frame("response.output_text.done", {
        response_id: "ok",
        output_index: 0,
        content_index: 0,
        item_id: "ok-item",
        text: "Recovered.",
      }) +
      frame("response.output_item.done", { response_id: "ok", output_index: 0, item }) +
      frame("response.completed", {
        response_id: "ok",
        response: { id: "ok", status: "completed", output: [item] },
      }),
  );
};
/** A stream with no reply in it is nudged twice in the turn, so it takes three to fail the turn. */
const cut = () => sse(frame("response.created", { response: { id: "x" } }));
/** Failures before any reply, which the runtime sends the request again after. */
const transient: ReadonlyArray<readonly [string, () => Response]> = [
  ["an HTTP 500", () => new Response("oops", { status: 500 })],
  [
    "a dropped connection",
    () => {
      throw Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
    },
  ],
];

describe("a failed provider turn", () => {
  it("tells the client the provider's status, code and message, without secrets", async () => {
    const dirs = directories();
    const refusal = new Response(
      JSON.stringify({
        error: {
          code: "invalid_request",
          message: `Instructions are required (token ${API_KEY} sk-abcdefghijklmnopqrstuvwx)`,
        },
      }),
      { status: 400, headers: { "content-type": "application/json" } },
    );
    await launch(
      dirs,
      async () => refusal.clone(),
      async (peer, profileId, say) => {
        await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
        await peer.loadDraft(profileId);
        const shown = await say();
        expect(shown).toContain("Provider request failed");
        expect(shown).toContain("Reason: HTTP 400 invalid_request - Instructions are required");
        expect(shown).not.toContain(API_KEY);
        expect(shown).not.toContain("sk-abcdefghijklmnopqrstuvwx");
      },
    );
  });

  it.each([
    ["connection lost", "disconnect"],
    ["protocol error: invalid-json", "malformed"],
  ])("keeps the text that arrived and says why: %s", async (why, fault) => {
    const item = { id: "cut-item", type: "message", status: "in_progress", role: "assistant" };
    const begun =
      frame("response.output_item.added", {
        response_id: "cut",
        output_index: 0,
        item: { ...item, content: [] },
      }) +
      frame("response.output_text.delta", {
        response_id: "cut",
        output_index: 0,
        content_index: 0,
        item_id: "cut-item",
        delta: "Half an answer",
      });
    await launch(
      directories(),
      async () => {
        let sent = false;
        return new Response(
          new ReadableStream({
            pull(controller) {
              if (!sent) {
                sent = true;
                controller.enqueue(new TextEncoder().encode(begun));
              } else if (fault === "disconnect")
                controller.error(Object.assign(new Error("reset"), { code: "ECONNRESET" }));
              else {
                controller.enqueue(
                  new TextEncoder().encode("event: response.output_text.delta\ndata: {nope\n\n"),
                );
                controller.close();
              }
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
      async (peer, profileId, say) => {
        await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
        await peer.loadDraft(profileId);
        expect(await say()).toBe("Half an answer");
        const failed = (await peer.openWorkspace()).runtime.transcript.at(-1);
        expect(failed?.status).toBe("failed");
        expect(failed?.reason).toContain(why);
        expect(failed?.reason).not.toContain("outcome unknown");
      },
    );
  });

  it("keeps a reply past the text limit and takes the next message", async () => {
    const item = { id: "long", type: "message", status: "in_progress", role: "assistant" };
    // Numbered words, so the repeated-output guard does not take it for a loop.
    const delta = (_: unknown, part: number) =>
      frame("response.output_text.delta", {
        response_id: "long",
        output_index: 0,
        content_index: 0,
        item_id: "long",
        delta: Array.from({ length: 8_192 }, (__, i) => `w${part}-${i} `).join(""),
      });
    const long = () =>
      sse(
        frame("response.output_item.added", {
          response_id: "long",
          output_index: 0,
          item: { ...item, content: [] },
        }) + Array.from({ length: 20 }, delta).join(""),
      );
    const replies = [long, answer];
    await launch(
      directories(),
      async () => (replies.shift() ?? answer)(),
      async (peer, profileId, say) => {
        await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
        await peer.loadDraft(profileId);
        expect(await say()).toMatch(/^w0-0 w0-1 /u);
        const failed = (await peer.openWorkspace()).runtime.transcript.at(-1);
        expect(failed?.reason).toContain("text-limit-exceeded");
        // The reopened session keeps as much of it as any reply's history row holds.
        expect(failed?.content).toHaveLength(262_144);
        expect(await say()).toBe("Recovered.");
      },
    );
  });

  it("tells the model that the stopped message got no reply", async () => {
    const bodies: string[] = [];
    let asked: () => void;
    const reached = new Promise<void>((resolve) => (asked = resolve));
    await launch(
      directories(),
      async (_url, init) => {
        bodies.push(init?.body as string);
        if (bodies.length > 1) return answer();
        asked();
        return new Promise<Response>((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason as Error)),
        );
      },
      async (peer, profileId, say, stopWhen) => {
        await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
        await peer.loadDraft(profileId);
        await Promise.all([say(), stopWhen(reached)]);
        expect(await say()).toBe("Recovered.");
        expect(bodies.at(-1)).toContain("the user stopped the previous message");
        expect(bodies[0]).not.toContain("the user stopped the previous message");
      },
    );
  });

  it("shows the router's own words when it will not serve the model", async () => {
    const words =
      "No allowed providers are available for the selected model. Your account's allowed-providers setting permits only: deepinfra";
    await launch(
      directories(),
      async () =>
        new Response(JSON.stringify({ error: { code: 404, message: words } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
      async (peer, profileId, say) => {
        await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
        await peer.loadDraft(profileId);
        expect(await say()).toBe(`${words} (HTTP 404)`);
      },
    );
  });

  it("says to add credit when the provider refuses a reply the key cannot pay for", async () => {
    const words =
      "This request requires more credits. You requested up to 32768 tokens, but can only afford 0.";
    await launch(
      directories(),
      async () =>
        new Response(JSON.stringify({ error: { code: 402, message: words } }), {
          status: 402,
          headers: { "content-type": "application/json" },
        }),
      async (peer, profileId, say) => {
        await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
        await peer.loadDraft(profileId);
        const shown = await say();
        expect(shown).toContain(`${words} (HTTP 402)`);
        expect(shown).toContain("Add credit or raise the key's credit limit");
      },
    );
  });

  it("lets the next message through after an HTTP 400", async () => {
    const replies = [() => new Response('{"error":{"message":"nope"}}', { status: 400 }), answer];
    await launch(
      directories(),
      async () => (replies.shift() ?? answer)(),
      async (peer, profileId, say) => {
        await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
        await peer.loadDraft(profileId);
        expect(await say()).not.toBe("Recovered.");
        expect(await say()).toBe("Recovered.");
      },
    );
  });

  it("lets the next message through after a stream that ends early, once the nudges are spent", async () => {
    const replies = [cut, cut, cut, answer];
    await launch(
      directories(),
      async () => (replies.shift() ?? answer)(),
      async (peer, profileId, say) => {
        await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
        await peer.loadDraft(profileId);
        expect(await say()).not.toBe("Recovered.");
        expect(await say()).toBe("Recovered.");
      },
    );
  });

  it("carries on within the turn when a stream ends early once", async () => {
    const replies = [cut, answer];
    await launch(
      directories(),
      async () => (replies.shift() ?? answer)(),
      async (peer, profileId, say) => {
        await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
        await peer.loadDraft(profileId);
        expect(await say()).toBe("Recovered.");
      },
    );
  });

  it.each(transient)("sends the request again within the turn after %s", async (_name, failure) => {
    const replies = [failure, answer];
    let sent = 0;
    await launch(
      directories(),
      async () => {
        sent++;
        return (replies.shift() ?? answer)();
      },
      async (peer, profileId, say) => {
        await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
        await peer.loadDraft(profileId);
        expect(await say()).toBe("Recovered.");
        expect(sent).toBe(2);
      },
    );
  });

  it("describes rejections and dead connections briefly", async () => {
    const plain = new Response("<html>bad gateway</html>", { status: 502 });
    expect(await describeRejection(plain, [], plainRedact)).toBe("HTTP 502");
    const long = new Response(JSON.stringify({ error: { message: "x".repeat(900) } }), {
      status: 400,
    });
    expect((await describeRejection(long, [], plainRedact)).length).toBeLessThanOrEqual(400);
    const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
    expect(describeTransportFailure(reset, [], plainRedact)).toBe("ECONNRESET read ECONNRESET");
  });
});

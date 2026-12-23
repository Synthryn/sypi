import { confirmReadConsent } from "../../../fixtures/private-read-consent.ts";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const event = (type: string, fields: ControlObject) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;

/** One model response: some text, then optionally a call to `read` (a round of the turn). */
function response(id: string, says: string, reads: string | undefined): Response {
  const message = {
    id: `${id}-message`,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text: says }],
  };
  const call =
    reads === undefined
      ? undefined
      : {
          id: `${id}-call`,
          type: "function_call",
          call_id: `${id}-read`,
          name: "read",
          arguments: JSON.stringify({ path: reads }),
        };
  const items = call === undefined ? [message] : [message, call];
  let body = "";
  for (const [index, item] of items.entries()) {
    body += event("response.output_item.added", {
      response_id: id,
      output_index: index,
      item: item.type === "message" ? { ...item, content: [] } : { ...item, arguments: "" },
    });
    if (item.type === "message")
      body +=
        event("response.output_text.delta", {
          response_id: id,
          output_index: index,
          content_index: 0,
          item_id: item.id,
          delta: says,
        }) +
        event("response.output_text.done", {
          response_id: id,
          output_index: index,
          content_index: 0,
          item_id: item.id,
          text: says,
        });
    else
      body +=
        event("response.function_call_arguments.delta", {
          response_id: id,
          output_index: index,
          item_id: item.id,
          delta: (item as { arguments: string }).arguments,
        }) +
        event("response.function_call_arguments.done", {
          response_id: id,
          output_index: index,
          item_id: item.id,
          arguments: (item as { arguments: string }).arguments,
        });
    body += event("response.output_item.done", { response_id: id, output_index: index, item });
  }
  body += event("response.completed", {
    response_id: id,
    response: { id, status: "completed", output: items },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

/** Every turn: say something and read notes, say something and read the todo list, then close. */
function scriptedModel(gate?: Promise<void>): typeof fetch {
  let requests = 0;
  return async () => {
    const at = requests++;
    const turn = Math.floor(at / 3) + 1;
    const round = at % 3;
    const id = `r${at}`;
    if (round === 0) return response(id, `turn ${turn}: reading the notes`, "notes.txt");
    // A held request is a turn still running.
    await gate;
    if (round === 1) return response(id, `turn ${turn}: now the todo list`, "todo.txt");
    return response(id, `turn ${turn}: all done`, undefined);
  };
}

const shape = (transcript: readonly { kind: string; content: string }[]) =>
  transcript.map((entry) => (entry.kind === "tool" ? "tool" : `${entry.kind}: ${entry.content}`));

const turnRows = (turn: number, prompt: string) => [
  `user: ${prompt}`,
  `assistant: turn ${turn}: reading the notes`,
  "tool",
  `assistant: turn ${turn}: now the todo list`,
  "tool",
  `assistant: turn ${turn}: all done`,
];

function workspaces() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-round-text-"));
  roots.push(root);
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  writeFileSync(join(workspaceDirectory, "notes.txt"), "alpha\n");
  writeFileSync(join(workspaceDirectory, "todo.txt"), "beta\n");
  return { stateDirectory, workspaceDirectory };
}

async function attach(
  dirs: { stateDirectory: string; workspaceDirectory: string },
  model: typeof fetch,
) {
  const application = await startPrivateRuntimeApplication({
    ...dirs,
    grants: [{ id: "read", directory: ".", operations: ["read"] }],
    provider: {
      kind: "responses",
      label: "Scripted",
      credentialReference: "scripted-credential",
      modelReference: "scripted-model",
      selection: { accountId: "scripted", apiKey: "synthetic-key", model: "scripted" },
      toolDescriptions: { read: "Read the permitted file." },
      fetcher: model,
    },
  });
  const connection = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(connection);
  const profileId = (await peer.openWorkspace()).runtime.profile.id;
  return {
    drawn: async () => shape((await peer.openWorkspace()).runtime.transcript),
    async say(id: string, text: string) {
      const ended = new Promise<void>((done) => {
        connection.onFrame((frame) => {
          const envelope = parseRpcEnvelope(frame);
          if (envelope.kind === "notification" && envelope.method === "runtime.session.terminal")
            done();
        });
      });
      await connection.sendFrame(
        encodeRpcRequest("client.session.submit", `${id}-rpc`, {
          sequenceId: id,
          payload: { text },
          selectionRevision: peer.getSelectionRevision?.(profileId) as string,
        }),
      );
      await ended;
    },
    profileId,
    async close() {
      await connection.close();
      await application.close();
    },
  };
}

it("keeps the text before each tool call, in order, across turns and a reopened runtime", async () => {
  const dirs = workspaces();
  const model = scriptedModel();
  const first = await attach(dirs, model);
  try {
    await confirmReadConsent(dirs.stateDirectory, dirs.workspaceDirectory, first.profileId);
    await first.say("first", "first errand");
    await eventually(async () => expect(await first.drawn()).toEqual(turnRows(1, "first errand")));
    await first.say("second", "second errand");
    await eventually(async () =>
      expect(await first.drawn()).toEqual([
        ...turnRows(1, "first errand"),
        ...turnRows(2, "second errand"),
      ]),
    );
  } finally {
    await first.close();
  }
  // A reopened runtime (a reattaching client) draws the same transcript from the journal alone.
  const reopened = await attach(dirs, model);
  try {
    await eventually(async () =>
      expect(await reopened.drawn()).toEqual([
        ...turnRows(1, "first errand"),
        ...turnRows(2, "second errand"),
      ]),
    );
  } finally {
    await reopened.close();
  }
}, 40_000);

it("shows the text and tool calls a running turn has already produced, in order", async () => {
  const dirs = workspaces();
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  const run = await attach(dirs, scriptedModel(held));
  try {
    await confirmReadConsent(dirs.stateDirectory, dirs.workspaceDirectory, run.profileId);
    const ending = run.say("first", "first errand");
    // The first round is saved and its tool has run while the second request is still being held.
    await eventually(async () =>
      expect(await run.drawn()).toEqual([
        "user: first errand",
        "assistant: turn 1: reading the notes",
        "tool",
      ]),
    );
    release();
    await ending;
    await eventually(async () => expect(await run.drawn()).toEqual(turnRows(1, "first errand")));
  } finally {
    release();
    await run.close();
  }
}, 40_000);

import { object, result, notification } from "../../../helpers/service-provider-rpc.ts";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeer,
  type RemoteWorkspaceSnapshot,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

const filePath = "allowed/notes.txt";
const numbered = Array.from({ length: 30 }, (_, i) => `line ${i}`);
const initial = `${numbered.join("\n")}\n`;
const proposed = numbered.map((line, i) => (i === 2 ? "TWO" : i === 14 ? "FOURTEEN" : line));
proposed.splice(27, 1);
const replacement = `${proposed.join("\n")}\n`;

const revision = (value: string): string =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;
const event = (value: ControlObject): string => `data: ${JSON.stringify(value)}\n\n`;
const stream = (chunks: readonly ControlObject[]): Response =>
  new Response([...chunks.map(event), "data: [DONE]\n\n"].join(""), {
    headers: { "content-type": "text/event-stream" },
  });
const chunk = (choice: ControlObject): ControlObject => ({
  id: "chatcmpl-review",
  object: "chat.completion.chunk",
  created: 1_800_000_053,
  model: "provider-reported-alias",
  choices: [choice],
});

type Approval = NonNullable<RemoteWorkspaceSnapshot["pendingApproval"]>;

/** Runs one model edit of `notes.txt` up to its approval, hands the approval to `answer`, and reports what landed. */
async function reviewed(
  answer: (peer: RemoteProfilePeer, approval: Approval) => Promise<void>,
  change: { readonly before: string; readonly after: string } = {
    before: initial,
    after: replacement,
  },
): Promise<{ file: string; toResult: string; reply: string }> {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-review-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
  const file = join(workspaceDirectory, filePath);
  writeFileSync(file, change.before);
  const bodies: string[] = [];
  const fetcher: typeof fetch = async (_input, init) => {
    bodies.push(typeof init?.body === "string" ? init.body : "");
    return bodies.length === 1
      ? stream([
          chunk({
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "review-edit-call",
                  type: "function",
                  function: {
                    name: "edit",
                    arguments: JSON.stringify({
                      path: filePath,
                      expectedRevision: revision(change.before),
                      replacement: change.after,
                    }),
                  },
                },
              ],
            },
            finish_reason: "tool_calls",
          }),
        ])
      : stream([
          chunk({
            index: 0,
            delta: { role: "assistant", content: "Done." },
            finish_reason: "stop",
          }),
        ]);
  };
  const provider: PrivateRuntimeProvider = {
    kind: "chat-completions",
    label: "Private Chat Completions",
    credentialReference: "review-credential-reference",
    modelReference: "review-model-reference",
    selection: { accountId: "review-account", apiKey: "review-key", model: "review-model" },
    fetcher,
  };
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider,
    grants: [{ id: "edit-note", directory: "allowed", operations: ["read", "edit"] }],
  });
  const connect = () =>
    connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
  const client = await connect();
  const approvalClient = await connect();
  try {
    const opened = object(
      result(
        parseRpcEnvelope(
          await client.sendFrame(encodeRpcRequest("client.runtime.open", "r-1", {})),
        ),
      ),
    );
    const terminal = notification(client, "runtime.session.terminal");
    const pending = notification(client, "runtime.approval.pending");
    const submission = client.sendFrame(
      encodeRpcRequest("client.session.submit", "r-2", {
        sequenceId: "review-submission",
        payload: { text: "Edit the notes." },
        selectionRevision: opened["selectionRevision"],
      }),
    );
    await pending;
    const peer = createRemoteProfilePeer(approvalClient);
    const approval = (await peer.openWorkspace()).pendingApproval;
    if (!approval) throw new Error("the edit approval did not arrive");
    await answer(peer, approval);
    await submission;
    await terminal;
    return {
      file: readFileSync(file, "utf8"),
      toResult: bodies[1] ?? "",
      reply: JSON.stringify(approval.preview ?? null),
    };
  } finally {
    await approvalClient.close();
    await client.close();
    await application.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}

const CONFLICT = "approval decision conflicts or could not commit";

const pick = (accepted: number[], edits: { hunk: number; text: string }[] = []) => ({
  accepted,
  edits,
});

it("shows one hunk per separate change of the edit", async () => {
  const seen = await reviewed(async (peer, approval) => {
    await peer.decideApproval(approval, "deny");
  });
  expect(seen.reply.match(/@@ /gu)).toHaveLength(3);
  expect(seen.file).toBe(initial);
});

it("writes only the kept hunks and the typed text, and tells the model which", async () => {
  const seen = await reviewed(async (peer, approval) => {
    const { digest } = await peer.reviewApproval(
      approval,
      pick([0, 1], [{ hunk: 1, text: "mine" }]),
    );
    await peer.decideApproval(approval, "allow-once", undefined, digest);
  });
  const written = seen.file.split("\n");
  expect(written[2]).toBe("TWO");
  expect(written[14]).toBe("mine");
  expect(written[27]).toBe("line 27");
  expect(seen.toResult).toContain("applied 2 of 3 hunks");
  expect(seen.toResult).toContain("Rejected by the user: #3 (line 28)");
  expect(seen.toResult).toContain("changed the text of: #2 (line 15)");
});

it("refuses a decision that names another selection than the one kept", async () => {
  const seen = await reviewed(async (peer, approval) => {
    const first = await peer.reviewApproval(approval, pick([0]));
    await peer.reviewApproval(approval, pick([0, 1, 2]));
    await expect(
      peer.decideApproval(approval, "allow-once", undefined, first.digest),
    ).rejects.toThrow(CONFLICT);
    await expect(
      peer.decideApproval(approval, "allow-once", undefined, "sha256:forged"),
    ).rejects.toThrow(CONFLICT);
    const displayed = await peer.getApprovalOffers(approval);
    const offer = displayed.offers.find((item) => item.scope.kind === "workspace");
    // Without a real offer the refusal below would be for the empty offer id, not the digest.
    if (!offer) throw new Error("no workspace offer");
    await expect(
      peer.decideApproval(
        approval,
        "always-workspace",
        { displayed, offerId: offer.id, highRiskConfirmed: false },
        first.digest,
      ),
    ).rejects.toThrow(CONFLICT);
    await peer.decideApproval(approval, "deny");
  });
  expect(seen.file).toBe(initial);
});

it("writes the whole change when the decision names no selection, dropping a kept one", async () => {
  const seen = await reviewed(async (peer, approval) => {
    await peer.reviewApproval(approval, pick([0]));
    await peer.decideApproval(approval, "allow-once");
  });
  expect(seen.file).toBe(replacement);
  expect(seen.toResult).not.toContain("hunk by hunk");
});

it("refuses selections that do not fit the change", async () => {
  await reviewed(async (peer, approval) => {
    await expect(peer.reviewApproval(approval, pick([]))).rejects.toThrow("keep at least one");
    await expect(peer.reviewApproval(approval, pick([3]))).rejects.toThrow("does not match");
    await expect(peer.reviewApproval(approval, pick([0, 0]))).rejects.toThrow("does not match");
    await peer.decideApproval(approval, "deny");
  });
});

it("reviews an edit beside a secret: the masked hunk can be kept but not rewritten", async () => {
  const secret = `ghp_${"a1B2c3D4e5".repeat(4)}`;
  const before = numbered.map((line, i) => (i === 14 ? `TOKEN=${secret}` : line));
  const after = before.map((line, i) => (i === 2 ? "TWO" : i === 15 ? "FIFTEEN" : line));
  const seen = await reviewed(
    async (peer, approval) => {
      const masked = approval.preview?.masked ?? [];
      expect(masked.length).toBeGreaterThan(0);
      const hidden = masked[0] ?? 0;
      await expect(
        peer.reviewApproval(approval, pick([0, 1], [{ hunk: hidden, text: "leak" }])),
      ).rejects.toThrow("a hunk that hides a secret cannot be rewritten");
      const { digest } = await peer.reviewApproval(approval, pick([0, 1]));
      await peer.decideApproval(approval, "allow-once", undefined, digest);
    },
    { before: `${before.join("\n")}\n`, after: `${after.join("\n")}\n` },
  );
  expect(seen.reply).not.toContain(secret);
  expect(seen.file).toBe(`${after.join("\n")}\n`);
});

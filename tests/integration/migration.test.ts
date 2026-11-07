import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import {
  discoverImportCandidates,
  previewExternalImport,
  previewImportCandidate,
} from "../../packages/runtime/src/profiles/external-import.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";

const touch = (path: string) =>
  `${process.execPath} -e "require('node:fs').writeFileSync('${path}','ran')"`;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function response(id: string, output: readonly ControlObject[]): Response {
  const events: ControlObject[] = [];
  for (const [index, item] of output.entries()) {
    events.push({ type: "response.output_item.added", response_id: id, output_index: index, item });
    if (item["type"] === "function_call") {
      events.push({
        type: "response.function_call_arguments.done",
        response_id: id,
        output_index: index,
        item_id: item["id"] as string,
        arguments: item["arguments"] as string,
      });
    }
    events.push({ type: "response.output_item.done", response_id: id, output_index: index, item });
  }
  events.push({
    type: "response.completed",
    response_id: id,
    response: { id, status: "completed", output },
  });
  return new Response(
    events
      .map((event) => `event: ${event["type"] as string}\ndata: ${JSON.stringify(event)}\n\n`)
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

it("an independent import supports a provider-backed coding task while subscription routes stay absent", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-migration-journey-"));
  const home = join(temporary, "home");
  const project = join(temporary, "project");
  const workspace = join(temporary, "workspace");
  const stateDirectory = join(temporary, "state");
  const hookSentinel = join(temporary, "hook-ran");
  const serverSentinel = join(temporary, "server-ran");
  const before = "original notes\n";
  const after = "migrated notes\n";
  const instruction = "Prefer small reviewable edits in the migrated workspace.";
  const secret = "synthetic-private-value-4242";
  const requestUrls: string[] = [];
  const requestBodies: string[] = [];
  let application: Awaited<ReturnType<typeof startPrivateRuntimeApplication>> | undefined;
  let connection: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  let controlConnection: typeof connection;
  try {
    for (const directory of [home, project, workspace]) mkdirSync(directory, { recursive: true });
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(join(home, ".claude"));
    const instructionFile = join(temporary, "instructions.md");
    // The hook and server commands would leave a sentinel if anything executed them.
    const sources = {
      [join(home, ".claude", "settings.json")]: JSON.stringify({
        model: "example/small",
        env: { API_KEY: secret },
        permissions: { allow: ["Bash(rm:*)"] },
        hooks: { review: { command: touch(hookSentinel) } },
      }),
      [join(home, ".claude.json")]: JSON.stringify({
        mcpServers: {
          example: { command: process.execPath, args: ["-e", touch(serverSentinel)] },
        },
        projects: {},
      }),
      [instructionFile]: `${instruction}\n`,
    };
    for (const [path, text] of Object.entries(sources)) writeFileSync(path, text);
    const notes = join(workspace, "notes.txt");
    writeFileSync(notes, before);
    const sourceHashes = Object.fromEntries(
      Object.entries(sources).map(([path, text]) => [path, sha256(text)]),
    );

    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: workspace,
      grants: [{ id: "fixture-files", directory: ".", operations: ["read", "edit"] }],
      provider: {
        label: "Migration fixture",
        credentialReference: "migration-fixture-credential",
        modelReference: "migration-fixture-model",
        selection: {
          accountId: "migration-fixture-account",
          apiKey: "fixture-only-key",
          model: "migration-fixture-model",
        },
        fetcher: async (input, init) => {
          requestUrls.push(input instanceof Request ? input.url : input.toString());
          assert.ok(typeof init?.body === "string");
          requestBodies.push(init.body);
          const call = requestBodies.length;
          if (call === 1) {
            return response("migration-1", [
              {
                id: "read-item",
                type: "function_call",
                call_id: "read-notes",
                name: "read",
                arguments: JSON.stringify({ path: "notes.txt" }),
              },
            ]);
          }
          if (call === 2) {
            return response("migration-2", [
              {
                id: "edit-item",
                type: "function_call",
                call_id: "edit-notes",
                name: "edit",
                arguments: JSON.stringify({
                  path: "notes.txt",
                  expectedRevision: `sha256:${sha256(before)}`,
                  replacement: after,
                }),
              },
            ]);
          }
          return response("migration-3", [
            {
              id: "message-item",
              type: "message",
              status: "completed",
              role: "assistant",
              content: [{ type: "output_text", text: "Notes migrated." }],
            },
          ]);
        },
      },
    });
    connection = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(connection);
    controlConnection = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const controlPeer = createRemoteProfilePeer(controlConnection);
    await peer.openWorkspace();

    // Detected sources are previews: mapped, unsupported and secret handling are visible,
    // and credential or authority values never reach the destination document.
    const candidates = await discoverImportCandidates({ home, project });
    const settingsCandidate = candidates.find((entry) => entry.path.endsWith("settings.json"));
    assert.ok(settingsCandidate);
    const settingsPreview = await previewImportCandidate(settingsCandidate);
    assert.ok(settingsPreview.unsupported.length > 0, "hooks and permissions stay unsupported");
    assert.ok(!JSON.stringify(settingsPreview).includes(secret));
    const mcpCandidate = candidates.find((entry) => entry.path.endsWith(".claude.json"));
    assert.ok(mcpCandidate);
    const mcpPreview = await previewImportCandidate(mcpCandidate);
    assert.equal(mcpPreview.servers.length, 1);
    assert.equal(mcpPreview.servers[0]?.enabled, false);

    const instructionPreview = await previewExternalImport(instructionFile);
    const checked = await peer.previewProfileImport(
      instructionPreview.document,
      instructionPreview.servers,
    );
    assert.equal(checked.document.instructions.text.trim(), instruction);
    const imported = await peer.importProfile(
      instructionPreview.document,
      "Migrated",
      instructionPreview.servers,
    );
    const profileId = imported.profile.id;

    // Import grants no authority and binds no account: the user explicitly selects the
    // configured destination, then saves the independent copy.
    await peer.selectProfile(profileId);
    await peer.loadDraft(profileId);
    const bindings = await peer.listProviderBindings();
    assert.deepEqual(
      bindings.map((binding) => binding.credentialReference),
      ["migration-fixture-credential"],
      "no subscription or other account route exists beside the explicit fixture binding",
    );
    assert.equal(existsSync(join(stateDirectory, "auth", "auth.json")), false);
    await peer.selectProviderBinding(
      profileId,
      "migration-fixture-credential",
      "migration-fixture-model",
    );
    const saved = await peer.saveDraft(profileId);
    assert.equal(saved.status, "saved");

    const snapshot = await peer.openWorkspace();
    assert.equal(snapshot.runtime.profile.id, profileId);
    const submitter = connection;
    const terminal = new Promise<ControlObject>((accept) => {
      const unsubscribe = submitter.onFrame((frame) => {
        const envelope = parseRpcEnvelope(frame);
        if (envelope.kind !== "notification" || envelope.method !== "runtime.session.terminal")
          return;
        unsubscribe?.();
        accept(envelope.params as ControlObject);
      });
    });
    const submitted = peer.openWorkspace().then((current) =>
      submitter.sendFrame(
        encodeRpcRequest("client.session.submit", "migration-submit", {
          sequenceId: "migration-task",
          payload: { text: "Update the notes." },
          selectionRevision: current.runtime.selectionRevision,
        }),
      ),
    );
    void submitted.catch(() => undefined);
    for (const operation of ["read", "edit"]) {
      let approval = (await controlPeer.openWorkspace()).pendingApproval;
      for (let waited = 0; !approval && waited < 5_000; waited += 25) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        approval = (await controlPeer.openWorkspace()).pendingApproval;
      }
      assert.ok(approval, `${operation} approval was not presented`);
      assert.equal(approval.operation, operation);
      assert.equal(readFileSync(notes, "utf8"), before, "the edit waits for its approval");
      await controlPeer.decideApproval(approval, "allow-once");
    }
    await submitted;
    const outcome = await terminal;
    assert.equal(outcome["status"], "completed");

    // The task ran through the explicit fixture destination only and carried the imported
    // instruction, while historical hook/server commands and source files were untouched.
    assert.equal(readFileSync(notes, "utf8"), after);
    assert.equal(requestBodies.length, 3);
    assert.ok(requestBodies[0]?.includes(instruction), "imported instructions reach the request");
    assert.ok(requestBodies.every((body) => !body.includes(secret)));
    assert.equal(new Set(requestUrls).size, 1);
    assert.equal(existsSync(hookSentinel), false, "imported hook never ran");
    assert.equal(existsSync(serverSentinel), false, "imported MCP server never launched");
    assert.ok(Object.entries(sourceHashes).length > 0, "source hashes were captured");
    for (const [path, hash] of Object.entries(sourceHashes)) {
      assert.equal(sha256(readFileSync(path, "utf8")), hash, `${path} changed`);
    }
  } finally {
    await connection?.close().catch(() => undefined);
    await controlConnection?.close().catch(() => undefined);
    await application?.close().catch(() => undefined);
    rmSync(temporary, { recursive: true, force: true });
  }
}, 30_000);

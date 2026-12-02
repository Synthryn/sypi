import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { expect, it, vi } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
} from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { RuntimeCommandExecutionOwner } from "../../../../packages/runtime/src/sessions/command-execution.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  createOriginalCollector,
  createOriginalStore,
} from "../../../../packages/runtime/src/artifacts/originals.ts";
import { ORIGINAL_DAY_MS } from "../../../../packages/runtime/src/artifacts/retention.ts";

function object(value: unknown): ControlObject {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected object");
  return value as ControlObject;
}
function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("expected text");
  return value;
}

it.each(["preview", "range"] as const)(
  "command originals retain bounded partial bytes and fence expired %s reads",
  async (route) => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-command-originals-"));
    const stateDirectory = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspace);
    const executable = realpathSync(process.execPath);
    const policy = {
      grants: [{ id: "node-original", executable, directory: "." }],
      limits: { maxStdoutBytes: 1024 * 1024, maxStderrBytes: 1024 * 1024 },
    };
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: workspace,
      commandPolicy: policy,
    });
    const client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
      clientInstanceId: "original-user",
    });
    const peer = createRemoteProfilePeer(client);
    const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    let request = 0;
    const rpc = async (method: string, params: ControlObject) => {
      const envelope = parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest(method, `original-${++request}`, params)),
      );
      if (envelope.kind !== "response" || "error" in envelope) throw new Error("request failed");
      return object(envelope.result);
    };
    const directory = join(stateDirectory, "originals");
    const owner = new RuntimeCommandExecutionOwner({
      workspaceRoot: workspace,
      originalsDirectory: directory,
      policy,
    });
    const collector = createOriginalCollector({
      directory,
      journal,
      now: () => Date.now() + 8 * ORIGINAL_DAY_MS,
      retentionDays: () => 7,
      protectedNow: () => false,
    });
    try {
      if (!peer.getSessionOriginal || !peer.getSessionOriginalRange)
        throw new Error("missing original capability");
      const opened = await rpc("client.runtime.open", {});
      const projection = object(parseControlFrame(Buffer.from(text(opened["frame"]))).value);
      const identity = object(projection["identity"]);
      const profileId = text(object(opened["profile"])["id"]);
      for (const mode of ["large", "overflow", "killed"] as const) {
        const scope: JournalScope = {
          identity: {
            runtimeId: text(identity["runtimeId"]),
            historyId: text(identity["historyId"]),
            sessionId: text(identity["sessionId"]),
          },
          clientId: "original-user",
          submissionId: mode,
        };
        await journal.admit({ scope, payload: { text: "Capture once" } });
        const executor = owner.createTurnExecutor({
          admitted: {
            execution: {
              profileId,
              runId: `run-${mode}`,
              generation: "generation-original",
              configRevision: "config-original",
            },
            admission: { scope, profileId, message: { text: "Capture once" } },
          },
          journal,
          approval: { mode: "approve-all" },
          requestUserApproval: () => {
            throw new Error("unexpected approval");
          },
        });
        const count = mode === "overflow" ? 350000 : 12000;
        const stdoutCharacter = mode === "overflow" ? '"' : "O";
        const stderrCharacter = mode === "overflow" ? '"' : "Z";
        // Separate writes split the credential; abnormal termination still flushes safe output.
        const script = `const fs=require('node:fs'); fs.appendFileSync('${mode}.runs','one\\n'); process.stdout.write('ordinary\\npassword=synthetic-'); process.stdout.write('split-canary\\n'+${JSON.stringify(stdoutCharacter)}.repeat(${count})+${JSON.stringify(mode === "killed" ? '\npassword="synthetic-interrupted-canary' : "")}); process.stderr.write(${JSON.stringify(stderrCharacter)}.repeat(${count})+${JSON.stringify(mode === "killed" ? "\n-----BEGIN PRIVATE KEY-----\nsynthetic-pem-canary" : "")},()=>{${mode === "killed" ? "process.kill(process.pid,'SIGTERM')" : ""}});`;
        const call = {
          kind: "command" as const,
          callId: "capture",
          executable,
          argv: ["-e", script],
          cwd: ".",
          why: "Capture controlled output once.",
        };
        const result = await executor.execute({ call, requestId: `request-${mode}` });
        expect(result).toMatchObject(
          mode === "killed"
            ? { status: "reconcile", reason: "outcome-unknown" }
            : {
                status: "completed",
                stdoutTruncated: true,
                stderrTruncated: true,
                original: { submissionId: mode, effectId: "capture" },
              },
        );
        if (mode !== "killed") {
          assert.equal(result.status, "completed");
          assert.ok(Buffer.byteLength(result.stdout) <= 8192);
          assert.ok(!result.stdout.includes("split-canary"));
        }
        const effect = (await journal.readSubmission(scope))?.effects[0];
        if (!effect) throw new Error("missing effect");
        expect(effect.outcome).toBe(mode === "killed" ? null : "completed");
        const store = createOriginalStore({ directory, scope, journal });
        const stored = await store.read(effect);
        const storedResult = object(object(stored)["result"]);
        expect(text(storedResult["stdout"])).toContain("ordinary\\u000apassword=[redacted]");
        expect(text(storedResult["stdout"])).not.toContain("split-canary");
        expect(text(storedResult["stdout"])).not.toContain("interrupted-canary");
        expect(text(storedResult["stderr"])).not.toContain("pem-canary");
        expect(text(storedResult["stderr"])).toBe(
          stderrCharacter.repeat(Math.min(count, 65536)) +
            (mode === "killed" ? "\\u000a[redacted]" : ""),
        );
        expect(storedResult["captureStatus"]).toBe(mode === "large" ? undefined : "partial");
        expect(storedResult["storageLimitBytes"]).toBe(mode === "large" ? undefined : 65536);
        expect(storedResult["status"]).toBe(mode === "killed" ? "partial" : "completed");
        const bytes = Buffer.from(JSON.stringify(stored));
        const first = await peer.getSessionOriginalRange(mode, "capture", 0, 8192);
        const second = await peer.getSessionOriginalRange(mode, "capture", 8192, 8192);
        expect(first).toMatchObject({ status: "available", totalBytes: bytes.length, offset: 0 });
        expect(second).toMatchObject({
          status: "available",
          totalBytes: bytes.length,
          offset: 8192,
        });
        expect(Buffer.from(text(first["base64"]), "base64")).toEqual(bytes.subarray(0, 8192));
        expect(Buffer.from(text(second["base64"]), "base64")).toEqual(bytes.subarray(8192, 16384));
        expect(first["captureStatus"]).toBe(mode === "large" ? undefined : "partial");
        const preview = await peer.getSessionOriginal(mode, "capture");
        expect(preview).toMatchObject({ status: "available", truncated: true });
        await executor.execute({ call, requestId: `replay-${mode}` });
        expect(readFileSync(join(workspace, `${mode}.runs`), "utf8")).toBe("one\n");
      }
      expect(readdirSync(directory).filter((name) => name.endsWith(".json"))).toHaveLength(3);
      expect(await collector.collect()).toBe(3);
      for (const mode of ["large", "overflow", "killed"]) {
        const expired = await peer.getSessionOriginalRange(mode, "capture", 0, 8192);
        expect(expired).toMatchObject({ status: "expired" });
        expect(expired["captureStatus"]).toBe(mode === "large" ? undefined : "partial");
        expect(readFileSync(join(workspace, `${mode}.runs`), "utf8")).toBe("one\n");
      }
      // Re-bound below with .call(this) so the spy wraps the real resolution.
      // oxlint-disable-next-line typescript/unbound-method -- the real method is re-bound below with .call(this)
      const retainedOriginal = RuntimeCommandExecutionOwner.prototype.retainedOriginal;
      const revokeBetweenResolutionAndResponse = vi
        .spyOn(RuntimeCommandExecutionOwner.prototype, "retainedOriginal")
        .mockImplementation(function (this: RuntimeCommandExecutionOwner, input) {
          const retained = retainedOriginal.call(this, input);
          if (retained) queueMicrotask(() => this.revokeGrant("node-original"));
          return retained;
        });
      try {
        const params = { submissionId: "killed", effectId: "capture" };
        expect(
          await rpc(
            route === "preview"
              ? "client.session.original.get"
              : "client.session.original.range.get",
            route === "preview" ? params : { ...params, offset: 0, length: 8192 },
          ),
        ).toEqual({ status: "unavailable" });
      } finally {
        revokeBetweenResolutionAndResponse.mockRestore();
      }
      expect(
        await rpc("client.session.original.get", { submissionId: "killed", effectId: "capture" }),
      ).toEqual({ status: "unavailable" });
      expect(
        await rpc("client.session.original.range.get", {
          submissionId: "overflow",
          effectId: "capture",
          offset: 0,
          length: 8192,
        }),
      ).toEqual({ status: "unavailable" });
      expect(readFileSync(join(workspace, "killed.runs"), "utf8")).toBe("one\n");
    } finally {
      await collector.close();
      await journal.close();
      await client.close();
      await application.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);

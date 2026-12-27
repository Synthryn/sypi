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
import {
  DEFAULT_OUTPUT_LIMITS,
  setOutputLimits,
} from "../../../../packages/runtime/src/artifacts/output-limits.ts";
import { renderOriginal } from "../../../../packages/runtime/src/addresses/run.ts";
import { setMaxLineChars } from "../../../../packages/runtime/src/tools/line-cap.ts";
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
    // Small limits so a modest output crosses both the inline cap and the keep cap.
    setOutputLimits({ inlineBytes: 8192, maxBytes: 64 * 1024 });
    setMaxLineChars(100_000);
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
        // Windows has no signals: a program ending itself with one reports exit code 1.
        const killed =
          process.platform === "win32"
            ? { status: "completed", signal: null, exitCode: 1 }
            : { status: "completed", signal: "SIGTERM", note: "ended by signal SIGTERM." };
        expect(result).toMatchObject(
          mode === "killed"
            ? killed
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
        expect(effect.outcome).toBe("completed");
        const store = createOriginalStore({ directory, scope, journal });
        const stored = await store.read(effect);
        const storedResult = object(object(stored)["result"]);
        expect(text(storedResult["stdout"])).toContain("ordinary\\u000apassword=[redacted]");
        expect(text(storedResult["stdout"])).not.toContain("split-canary");
        expect(text(storedResult["stdout"])).not.toContain("interrupted-canary");
        expect(text(storedResult["stderr"])).not.toContain("pem-canary");
        const storedStderr = text(storedResult["stderr"]);
        // Past the keep limit the middle goes; the start and the end stay.
        // (The line cap already shortened the one long line before it was stored.)
        expect(Buffer.byteLength(storedStderr)).toBeLessThanOrEqual(65536);
        expect(
          mode === "overflow"
            ? /^[\\"]+\\u000a\[output truncated: \d+ bytes omitted\]\\u000a[\\"]+/u.test(
                storedStderr,
              )
            : storedStderr ===
                stderrCharacter.repeat(count) + (mode === "killed" ? "\\u000a[redacted]" : ""),
        ).toBe(true);
        expect(storedResult["captureStatus"]).toBe(mode === "overflow" ? "partial" : undefined);
        expect(storedResult["storageLimitBytes"]).toBe(mode === "overflow" ? 65536 : undefined);
        expect(storedResult["status"]).toBe("completed");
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
        expect(first["captureStatus"]).toBe(mode === "overflow" ? "partial" : undefined);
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
        expect(expired["captureStatus"]).toBe(mode === "overflow" ? "partial" : undefined);
        expect(readFileSync(join(workspace, `${mode}.runs`), "utf8")).toBe("one\n");
      }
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
      setOutputLimits(DEFAULT_OUTPUT_LIMITS);
      setMaxLineChars(2000);
      await collector.close();
      await journal.close();
      await client.close();
      await application.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("pages an over-cap command output by line from its stored original without rerunning it", async () => {
  setOutputLimits(DEFAULT_OUTPUT_LIMITS);
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-command-pages-"));
  const stateDirectory = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspace);
  const executable = realpathSync(process.execPath);
  const policy = { grants: [{ id: "node-pages", executable, directory: "." }] };
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
    commandPolicy: policy,
  });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
    clientInstanceId: "pages-user",
  });
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  const directory = join(stateDirectory, "originals");
  const owner = new RuntimeCommandExecutionOwner({
    workspaceRoot: workspace,
    originalsDirectory: directory,
    policy,
  });
  try {
    const envelope = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest("client.runtime.open", "pages-2", {})),
    );
    if (envelope.kind !== "response" || "error" in envelope) throw new Error("open failed");
    const open = object(envelope.result);
    const identity = object(
      object(parseControlFrame(Buffer.from(text(open["frame"]))).value)["identity"],
    );
    const profileId = text(object(open["profile"])["id"]);
    const scope: JournalScope = {
      identity: {
        runtimeId: text(identity["runtimeId"]),
        historyId: text(identity["historyId"]),
        sessionId: text(identity["sessionId"]),
      },
      clientId: "pages-user",
      submissionId: "pages",
    };
    await journal.admit({ scope, payload: { text: "Page it" } });
    const executor = owner.createTurnExecutor({
      admitted: {
        execution: { profileId, runId: "run-pages", generation: "g", configRevision: "c" },
        admission: { scope, profileId, message: { text: "Page it" } },
      },
      journal,
      approval: { mode: "approve-all" },
      requestUserApproval: () => {
        throw new Error("unexpected approval");
      },
    });
    const script =
      "require('node:fs').appendFileSync('pages.runs','x');" +
      "for(let i=1;i<=10000;i++)console.log('line '+String(i).padStart(5,'0')+' '+'p'.repeat(10));";
    const call = {
      kind: "command" as const,
      callId: "big",
      executable,
      argv: ["-e", script],
      cwd: ".",
      why: "Print many lines.",
    };
    const result = object(await executor.execute({ call, requestId: "pages-run" }));
    const shown = text(result["stdout"]);
    expect(Buffer.byteLength(shown)).toBeLessThanOrEqual(DEFAULT_OUTPUT_LIMITS.inlineBytes);
    expect(shown.split("\n").length).toBeLessThanOrEqual(DEFAULT_OUTPUT_LIMITS.inlineLines);
    expect(shown).toContain("line 00001");
    expect(shown).toContain("line 10000");
    expect(shown).toMatch(
      /\[output cut: 220000 bytes, 10001 lines, \d+ bytes omitted; full output .*@out\/big/u,
    );
    expect(result["stdoutTruncated"]).toBe(true);

    const effect = (await journal.readSubmission(scope))?.effects[0];
    if (!effect) throw new Error("missing effect");
    const store = createOriginalStore({ directory, scope, journal });
    const pageOf = async () => renderOriginal(await store.read(effect));
    const whole = await pageOf();
    const lines = (whole ?? "").split("\n");
    expect(lines.slice(4999, 5002)).toEqual([
      `line 05000 ${"p".repeat(10)}`,
      `line 05001 ${"p".repeat(10)}`,
      `line 05002 ${"p".repeat(10)}`,
    ]);
    expect(await pageOf()).toBe(whole);
    expect(readFileSync(join(workspace, "pages.runs"), "utf8")).toBe("x");
  } finally {
    await journal.close();
    await client.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  }
});

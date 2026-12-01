import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ProcessPluginHost } from "../../packages/runtime/src/plugins/process-host.ts";
import { PluginHostReservationModel } from "../../packages/runtime/src/plugins/host-reservations.ts";
import {
  negotiatePublicHandshake,
  parsePublicRequest,
} from "../../packages/plugin-sdk/src/protocol.ts";

const fixture = fileURLToPath(new URL("../fixtures/protocol-peer/peer.rs", import.meta.url));
const corpus = fileURLToPath(
  new URL("../fixtures/protocol-peer/control-values.json", import.meta.url),
);

// Explicit node:test cell: Rust is not a prerequisite for the default Vitest/CI selections.
void test(
  "Rust peer preserves the shared corpus and registers invokes cancels and fails through ProcessPluginHost",
  { timeout: 20000 },
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "sypi-rust-peer-")));
    const executable = join(root, "peer");
    let host;
    let passed = false;
    try {
      const compiled = spawnSync("rustc", ["--edition=2021", fixture, "-o", executable], {
        encoding: "utf8",
        timeout: 10000,
        maxBuffer: 1024 * 1024,
      });
      assert.ifError(
        compiled.error?.code === "ENOENT"
          ? new Error(
              "Rust peer cell requires rustc on PATH; install Rust before explicitly running this cell",
            )
          : compiled.error,
      );
      assert.equal(compiled.status, 0, compiled.stderr);
      const checked = spawnSync(executable, [corpus], {
        encoding: "utf8",
        timeout: 2000,
        maxBuffer: 1024 * 1024,
      });
      assert.ifError(checked.error);
      assert.equal(checked.status, 0, checked.stderr);
      const controls = JSON.parse(await readFile(corpus, "utf8"));
      const responses = JSON.parse(checked.stdout);
      assert.equal(responses.length, controls.length);
      assert.ok(controls.length > 0, "the corpus has controls");
      // test-lint-allow vacuous-universal: controls.length is asserted to be positive above.
      for (const [index, control] of controls.entries()) {
        const result = responses[index];
        assert.equal(result.name, control.name);
        assert.equal(result.accepted, control.accepted, control.name);
        if (!control.accepted) continue;
        if (control.operation === "handshake") {
          const request = parsePublicRequest(Buffer.from(`${JSON.stringify(result.response)}\n`));
          assert.equal(request.method, "client.handshake", control.name);
          assert.deepEqual(request.params.requiredFeatures, control.requiredFeatures, control.name);
          assert.deepEqual(
            negotiatePublicHandshake(request.params).protocol,
            { major: 1, minor: 0 },
            control.name,
          );
        } else {
          const original = JSON.parse(control.raw);
          assert.deepEqual(
            result.response,
            control.operation === "request"
              ? {
                  jsonrpc: "2.0",
                  id: original.id,
                  result: {
                    status:
                      original.method === "client.session.detach" ? "detached" : "unsubscribed",
                  },
                }
              : original,
            control.name,
          );
        }
      }
      const pkg = {
        origin: "fixture",
        id: "echo",
        version: { major: 0, minor: 1, patch: 0 },
        digest: "fixture-digest",
      };
      const handler = { id: "echo", inputContract: "json-v1", outputContract: "json-v1" };
      const scope = {
        runtimeId: "runtime",
        historyId: "history",
        sessionId: "session",
        profileId: "profile",
        runId: "run",
        operationId: "operation",
        generation: "generation",
        configRevision: "config",
      };
      host = await ProcessPluginHost.start({
        executable,
        argv: ["--live", JSON.stringify(pkg)],
        cwd: root,
        env: {},
        stateRoot: root,
        instance: {
          runtimeId: "runtime",
          instanceId: "rust-instance",
          profileId: "profile",
          generation: "generation",
          configRevision: "config",
          stateNamespace: "state",
          package: pkg,
        },
        grants: { revision: "grants", actions: ["handler.invoke", "operation.cancel-own"] },
        readiness: {
          packageCompatible: true,
          currentAuthority: true,
          registrationValidators: true,
        },
        handlers: [{ handler, validators: { input: () => true, output: () => true } }],
        ledger: new PluginHostReservationModel(),
      });
      await host.ready;
      const input = { value: 12, unicode: "paired-😀", present: false, escaped: '"\\\n' };
      assert.deepEqual(await host.invoke("rust", scope, handler, input), {
        status: "completed",
        output: Object.assign(Object.create(null), input),
      });
      const cancelled = host.invoke("cancel", scope, handler, "wait");
      host.cancel("cancel", scope);
      assert.deepEqual(await cancelled, { status: "cancelled", effects: "none" });
      assert.deepEqual(await host.invoke("error", scope, handler, "fail"), {
        status: "failed",
        effects: "none",
        reason: "fixture failure",
      });
      assert.deepEqual(await host.invoke("after-error", scope, handler, "alive"), {
        status: "completed",
        output: "alive",
      });
      assert.equal((await host.shutdown()).cleanup.status, "complete");
      passed = true;
    } finally {
      try {
        // A cleanup assertion must not replace the failure that ended the body.
        const cleanup = host === undefined ? undefined : (await host.shutdown("failed")).cleanup;
        if (passed) assert.equal(cleanup?.status, "complete");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  },
);

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs, {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { parseAllDocuments } from "yaml";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const RUNTIME_PACKAGES = [
  "@sytui/controllers",
  "@sytui/core",
  "@sytui/extension-host",
  "@sytui/extension-sdk",
  "@sytui/host-node",
  "@sytui/jsx",
  "@sytui/react",
  "@sytui/spec",
  "@sytui/ui",
  "eventsource-parser",
  "react",
  "react-reconciler",
  "scheduler",
  "sytui",
  "tar",
  "yaml",
];
const TERMINAL_CONTROL = new RegExp(
  String.raw`\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)|[()][0-2A-Z])`,
  "gu",
);

const ptySupervisor = String.raw`
import errno, fcntl, json, os, pty, selectors, signal, struct, subprocess, sys, termios, time

process_group = os.getpgrp()
session_id = os.getsid(0)
master, slave = pty.openpty()
original_terminal_modes = termios.tcgetattr(master)
fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 32, 100, 0, 0))
rows, columns, _, _ = struct.unpack(
    "HHHH", fcntl.ioctl(master, termios.TIOCGWINSZ, struct.pack("HHHH", 0, 0, 0, 0))
)
pty_is_tty = os.isatty(slave)
environment = os.environ.copy()
environment.update({"TERM": "xterm-256color", "COLUMNS": "100", "LINES": "32"})
child = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave,
                         close_fds=True, env=environment)
os.close(slave)
info = {
    "processGroup": process_group,
    "parentProcessGroup": os.getpgid(os.getppid()),
    "sessionId": session_id,
    "parentSessionId": os.getsid(os.getppid()),
    "clientPid": child.pid,
    "clientGroup": os.getpgid(child.pid),
    "clientSession": os.getsid(child.pid),
    "rows": rows,
    "columns": columns,
    "stdinIsTty": pty_is_tty,
    "stdoutIsTty": pty_is_tty,
}
os.write(sys.stderr.fileno(), ("SYPI_PTY_START " + json.dumps(info) + "\n").encode())
os.set_blocking(master, False)
selector = selectors.DefaultSelector()
selector.register(master, selectors.EVENT_READ, "terminal")
selector.register(sys.stdin.fileno(), selectors.EVENT_READ, "control")
drained = False
shutdown_started = None
termination_sent = False
kill_sent = False
while not drained or child.poll() is None:
    for key, _ in selector.select(0.1):
        if key.data == "control":
            control = os.read(sys.stdin.fileno(), 4096)
            if not control:
                selector.unregister(sys.stdin.fileno())
            if not control or b"\x03" in control:
                if shutdown_started is None:
                    shutdown_started = time.monotonic()
                    child.send_signal(signal.SIGINT)
            else:
                os.write(master, control)
        else:
            try:
                output = os.read(master, 65536)
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                drained = True
            else:
                if output:
                    os.write(sys.stdout.fileno(), output)
                else:
                    drained = True
    if drained and master in selector.get_map():
        selector.unregister(master)
    if shutdown_started is not None:
        elapsed = time.monotonic() - shutdown_started
        if elapsed >= 4 and not termination_sent and child.poll() is None:
            child.terminate()
            termination_sent = True
        if elapsed >= 6 and not kill_sent and child.poll() is None:
            child.kill()
            kill_sent = True
        if elapsed >= 8 and (not drained or child.poll() is None):
            raise TimeoutError("installed UI cleanup incomplete")
    if child.poll() is not None and not drained:
        try:
            output = os.read(master, 65536)
        except BlockingIOError:
            continue
        except OSError as error:
            if error.errno != errno.EIO:
                raise
            drained = True
        else:
            if output:
                os.write(sys.stdout.fileno(), output)
            else:
                drained = True
selector.close()
terminal_restored = termios.tcgetattr(master) == original_terminal_modes
os.close(master)
status = child.wait()
os.write(sys.stderr.fileno(), ("SYPI_PTY_REAPED " + json.dumps({
    "clientPid": child.pid, "status": status,
    "forced": termination_sent or kill_sent,
    "terminalRestored": terminal_restored,
}) + "\n").encode())
sys.exit(0 if status in (0, 130, -signal.SIGINT) else (status if status >= 0 else 1))
`;

function terminalText(output) {
  return output.replace(TERMINAL_CONTROL, "").replaceAll("\r", "\n");
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

function packedControlObject(value) {
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return value;
}

function packedNonEmptyText(value) {
  assert.equal(typeof value, "string");
  assert.ok(value.length > 0);
  return value;
}

function responsesStreamEvent(type, fields) {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}

void test(
  "PTY owner reaps a child that refuses graceful shutdown",
  { timeout: 24_000 },
  async () => {
    const childSource = `
    process.on("SIGINT", () => {});
    process.on("SIGTERM", () => {});
    process.stdout.write("SYPI_CHILD_READY\\n");
    setInterval(() => {}, 1_000);
  `;
    const owner = spawn("python3", ["-c", ptySupervisor, process.execPath, "-e", childSource], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const lines = createInterface({ input: owner.stderr });
    let startup;
    let reaped;
    let output = "";
    let diagnostic = "";
    let closed;
    let ownerKilled = false;
    let resolveReady;
    let rejectReady;
    const deadline = Date.now() + 22_000;
    const ready = new Promise((resolveReadiness, reject) => {
      resolveReady = resolveReadiness;
      rejectReady = reject;
    });
    const exited = new Promise((resolveExit) => {
      owner.once("error", rejectReady);
      owner.once("close", (code, signal) => {
        closed = { code, signal };
        rejectReady(new Error(`PTY owner closed before readiness: ${diagnostic}`));
        resolveExit(closed);
      });
    });
    lines.on("line", (line) => {
      if (line.startsWith("SYPI_PTY_START "))
        startup = JSON.parse(line.slice("SYPI_PTY_START ".length));
      else if (line.startsWith("SYPI_PTY_REAPED "))
        reaped = JSON.parse(line.slice("SYPI_PTY_REAPED ".length));
      else diagnostic = (diagnostic + line + "\n").slice(-8_192);
    });
    owner.stdout.setEncoding("utf8");
    owner.stdout.on("data", (chunk) => {
      output = (output + chunk).slice(-8_192);
      if (output.includes("SYPI_CHILD_READY")) resolveReady();
    });
    async function within(promise, milliseconds, message) {
      let timer;
      try {
        return await Promise.race([
          promise,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(message)),
              Math.max(0, Math.min(milliseconds, deadline - Date.now())),
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    try {
      await within(ready, 2_000, "controlled child did not become ready");
      owner.stdin.end();
      const result = await within(exited, 9_000, "PTY owner did not reap resistant child");
      assert.ok(startup, "PTY startup ownership missing");
      assert.deepEqual(reaped, {
        clientPid: startup.clientPid,
        status: -9,
        forced: true,
        terminalRestored: true,
      });
      assert.deepEqual(result, { code: 1, signal: null }, diagnostic);
    } finally {
      if (!closed) {
        if (!owner.stdin.destroyed && !owner.stdin.writableEnded) owner.stdin.end();
        await within(exited, 9_000, "PTY owner cleanup incomplete").catch(() => undefined);
      }
      if (!closed) {
        ownerKilled = true;
        owner.kill("SIGKILL");
        await within(exited, 1_000, "PTY owner remains after kill").catch(() => undefined);
      }
      lines.close();
      assert.ok(
        closed && reaped && !ownerKilled,
        "child cleanup unknown; retain process reservation",
      );
    }
  },
);

void test("private pack imports the client and admits a profile from its runtime closure", async () => {
  const archive = process.env["SYPI_PACKED_PACKAGE"];
  assert.ok(archive, "SYPI_PACKED_PACKAGE must name the prepared npm pack archive");
  const packedArchive = resolve(ROOT, archive);
  assert.ok(existsSync(packedArchive), `packed artifact missing: ${packedArchive}`);

  const scratch = mkdtempSync(join(tmpdir(), "sypi-packed-package-"));
  const packageRoot = join(scratch, "package");
  let journal;
  try {
    execFileSync("tar", ["-xzf", packedArchive, "-C", scratch], {
      stdio: "pipe",
      timeout: 10_000,
    });
    assert.ok(existsSync(join(packageRoot, "dist/apps/tui/src/app/client-app.js")));
    assert.ok(existsSync(join(packageRoot, "dist/packages/client/src/session.js")));

    const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
    assert.deepEqual(
      [...manifest.bundleDependencies].toSorted((left, right) => left.localeCompare(right)),
      [...RUNTIME_PACKAGES].toSorted((left, right) => left.localeCompare(right)),
    );
    for (const name of RUNTIME_PACKAGES) {
      const dependency = join(packageRoot, "node_modules", ...name.split("/"));
      assert.ok(existsSync(join(dependency, "package.json")), `missing bundled dependency ${name}`);
      if (name.startsWith("@sytui/")) {
        assert.ok(existsSync(join(dependency, "LICENSE")), `missing ${name} license`);
        assert.ok(existsSync(join(dependency, "THIRD-PARTY-NOTICES")), `missing ${name} notices`);
      }
    }
    assert.equal(existsSync(join(packageRoot, "node_modules/@sytui/testing")), false);
    assert.equal(existsSync(join(packageRoot, "node_modules/typescript")), false);
    assert.equal(existsSync(join(packageRoot, "node_modules/@sypi/code-intelligence")), false);
    assert.equal(existsSync(join(packageRoot, "plugins/code-intelligence")), false);
    assert.equal(existsSync(join(packageRoot, "dist/plugins/code-intelligence")), false);
    const { readBundledPackageCatalog } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/plugins/catalog.js")).href
    );
    const catalog = readBundledPackageCatalog();
    assert.ok(catalog.packages.some((entry) => entry.id === "goal"));
    assert.ok(catalog.packages.length > 0, "the catalog lists bundled packages");
    for (const entry of catalog.packages) {
      assert.equal(existsSync(join(packageRoot, "plugins", entry.id)), false);
      assert.equal(existsSync(join(packageRoot, "dist/plugins", entry.id)), false);
      assert.match(entry.artifactSha256, /^sha256:[a-f0-9]{64}$/u);
    }

    // These authority/transport closures must never depend on a presentation runtime.
    const headlessProbe = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
          import { register } from "node:module";
          register("data:text/javascript," + encodeURIComponent(\`
            export async function load(url, context, nextLoad) {
              if (["@sytui/react", "react", "react-reconciler"].some(
                (name) => new URL(url).pathname.includes("/node_modules/" + name + "/"),
              ))
                throw new Error("React entered a headless closure: " + url);
              return nextLoad(url, context);
            }
          \`));
          for (const path of ${JSON.stringify([
            "packages/runtime/src/service/local-service.js",
            "packages/runtime/src/main.js",
            "packages/client/src/session.js",
            "packages/client/src/remote-profile-peer.js",
            "packages/client/src/local-connection.js",
            "packages/client/src/plugin-client.js",
            "packages/plugin-sdk/src/host.js",
            "packages/runtime/src/plugins/process-host.js",
          ])}) await import(${JSON.stringify(pathToFileURL(packageRoot + "/dist/").href)} + path);
        `,
      ],
      { encoding: "utf8", timeout: 10_000 },
    );
    assert.equal(headlessProbe.error, undefined);
    assert.equal(headlessProbe.status, 0, headlessProbe.stderr);
    const client = await import(
      pathToFileURL(join(packageRoot, "dist/apps/tui/src/app/client-app.js")).href
    );
    assert.equal(typeof client.createClientWorkspace, "function");

    const { ProfileDraftCatalog } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/profiles/drafts.js")).href
    );
    const { RuntimeSubmissionAdmission } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/sessions/admission.js")).href
    );
    const { openJournal } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/storage/journal.js")).href
    );
    const profileId = "profile-a";
    const profiles = new ProfileDraftCatalog({
      profiles: new Map([
        [
          profileId,
          {
            status: "available",
            definition: {
              id: profileId,
              displayName: "Profile A",
              revision: "saved:1",
              sections: { appearance: { local: { theme: "day" } } },
            },
          },
        ],
      ]),
      schemas: {
        authReferences: { kind: "object", fields: {} },
        appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
        permissionRequests: { kind: "object", fields: {} },
        pluginConfiguration: { kind: "namespaces" },
      },
      builtin: {
        revision: "builtin:1",
        sections: {
          authReferences: {},
          appearance: { theme: "default" },
          permissionRequests: {},
          pluginConfiguration: {},
        },
      },
      bindings: { credential: new Set(), model: new Set() },
    });
    const scope = {
      identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
      clientId: "client-1",
      submissionId: "request-1",
    };
    journal = await openJournal(join(scratch, "journal.sqlite"));
    assert.equal(journal.build.sqliteVersion, "3.51.3");
    const result = await new RuntimeSubmissionAdmission({ profiles, journal }).admit({
      scope,
      profileId,
      message: { text: "packed core" },
    });
    assert.equal(result.status, "admitted");
    assert.equal(result.admission.profile.profile.sections.appearance.values.theme, "day");
    assert.equal(result.admission.sequence, "1");
  } finally {
    try {
      await journal?.close();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
});

void test("private pack retrieves retained file reads without reopening the producer", async () => {
  const archive = process.env["SYPI_PACKED_PACKAGE"];
  assert.ok(archive, "SYPI_PACKED_PACKAGE must name the prepared npm pack archive");
  const packedArchive = resolve(ROOT, archive);
  assert.ok(existsSync(packedArchive), `packed artifact missing: ${packedArchive}`);

  const scratch = mkdtempSync(join(realpathSync(tmpdir()), "sypi-packed-retained-read-"));
  const packageRoot = join(scratch, "package");
  const stateDirectory = join(scratch, "state");
  const workspaceDirectory = join(scratch, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const producerPath = join(workspaceDirectory, "notes.txt");
  const upstreamText = "é retained é" + "x".repeat(9_000);
  writeFileSync(producerPath, upstreamText);

  const connections = [];
  let application;
  let journal;
  let producerOpens = 0;
  let providerRequests = 0;
  const originalOpen = fs.promises.open;
  let openPatched = false;
  let testFailed = false;
  let testError;
  try {
    execFileSync("tar", ["-xzf", packedArchive, "-C", scratch], {
      stdio: "pipe",
      timeout: 10_000,
    });

    fs.promises.open = async function (...args) {
      if (args[0] === producerPath) producerOpens++;
      return Reflect.apply(originalOpen, this, args);
    };
    openPatched = true;
    syncBuiltinESMExports();

    const { startPrivateRuntimeApplication } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/service/application.js")).href
    );
    const { connectPrivateLocalService } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/client/src/local-connection.js")).href
    );
    const { createRemoteProfilePeer } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/client/src/remote-profile-peer.js")).href
    );
    const { encodeRpcRequest, parseRpcEnvelope } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/protocol/src/rpc-envelope.js")).href
    );
    const { parseControlFrame } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/protocol/src/session-contract.js")).href
    );
    const { openJournal } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/storage/journal.js")).href
    );
    const { createOriginalStore } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/artifacts/originals.js")).href
    );

    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      grants: [{ id: "read", directory: ".", operations: ["read"] }],
      provider: {
        kind: "responses",
        label: "Offline read",
        credentialReference: "offline-credential",
        modelReference: "offline-model",
        selection: { accountId: "offline", apiKey: "synthetic-key", model: "offline" },
        toolDescriptions: { read: "Read the permitted file." },
        fetcher: async () => {
          providerRequests++;
          const id = `offline-${providerRequests}`;
          const itemId = `${id}-item`;
          let item;
          let body;
          if (providerRequests === 1) {
            const args = JSON.stringify({ path: "notes.txt" });
            item = {
              id: itemId,
              type: "function_call",
              call_id: "read-once",
              name: "read",
              arguments: args,
            };
            body =
              responsesStreamEvent("response.output_item.added", {
                response_id: id,
                output_index: 0,
                item: { ...item, arguments: "" },
              }) +
              responsesStreamEvent("response.function_call_arguments.delta", {
                response_id: id,
                output_index: 0,
                item_id: itemId,
                delta: args,
              }) +
              responsesStreamEvent("response.function_call_arguments.done", {
                response_id: id,
                output_index: 0,
                item_id: itemId,
                arguments: args,
              });
          } else {
            item = {
              id: itemId,
              type: "message",
              status: "completed",
              role: "assistant",
              content: [{ type: "output_text", text: "Read complete." }],
            };
            body =
              responsesStreamEvent("response.output_item.added", {
                response_id: id,
                output_index: 0,
                item: { id: itemId, type: "message", role: "assistant", content: [] },
              }) +
              responsesStreamEvent("response.output_text.delta", {
                response_id: id,
                output_index: 0,
                content_index: 0,
                item_id: itemId,
                delta: "Read complete.",
              }) +
              responsesStreamEvent("response.output_text.done", {
                response_id: id,
                output_index: 0,
                content_index: 0,
                item_id: itemId,
                text: "Read complete.",
              });
          }
          body +=
            responsesStreamEvent("response.output_item.done", {
              response_id: id,
              output_index: 0,
              item,
            }) +
            responsesStreamEvent("response.completed", {
              response_id: id,
              response: { id, status: "completed", output: [item] },
            });
          return new Response(body, { headers: { "content-type": "text/event-stream" } });
        },
      },
    });

    const user = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
      clientInstanceId: "packed-file-reader",
    });
    connections.push(user);
    const peer = createRemoteProfilePeer(user);
    assert.equal(typeof peer.getSessionOriginal, "function");
    assert.equal(typeof peer.getSessionOriginalRange, "function");

    let rpcRequest = 0;
    const rpc = async (method, params) =>
      parseRpcEnvelope(
        await user.sendFrame(encodeRpcRequest(method, `packed-original-${++rpcRequest}`, params)),
      );
    const result = async (method, params) => {
      const envelope = await rpc(method, params);
      assert.equal(envelope.kind, "response");
      assert.equal("error" in envelope, false);
      return packedControlObject(envelope.result);
    };

    const opened = await result("client.runtime.open", {});
    const projection = packedControlObject(
      parseControlFrame(Buffer.from(packedNonEmptyText(opened["frame"]))).value,
    );
    const identity = packedControlObject(projection["identity"]);
    const recent = projection["recent"];
    assert.ok(
      Array.isArray(recent) && recent.length > 0,
      "runtime should expose a ready execution",
    );
    packedControlObject(
      packedControlObject(packedControlObject(recent.at(-1))["event"])["execution"],
    );
    let terminalResolve;
    const terminal = new Promise((resolveTerminal) => {
      terminalResolve = resolveTerminal;
    });
    const { promise: pendingApproval, resolve: approvalResolve } = Promise.withResolvers();
    const detach = user.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification") return;
      const params = packedControlObject(envelope.params);
      if (envelope.method === "runtime.approval.pending") approvalResolve(params);
      if (
        envelope.method === "runtime.session.terminal" &&
        params["submissionId"] === "read" &&
        params["status"] === "completed"
      )
        terminalResolve(params);
    });
    try {
      assert.equal(
        (
          await result("client.session.submit", {
            sequenceId: "read",
            payload: { text: "Read the file once." },
            selectionRevision: opened["selectionRevision"],
          })
        )["status"],
        "admitted",
      );
      const approval = await pendingApproval;
      assert.equal(approval.operation, "read");
      assert.equal(approval.path, "notes.txt");
      await peer.decideApproval(approval, "allow-once");
      const completed = await terminal;
      assert.equal(completed["submissionId"], "read");
      assert.equal(completed["status"], "completed");
      assert.deepEqual(completed["identity"], identity);
    } finally {
      detach();
    }
    assert.equal(providerRequests, 2);
    assert.ok(producerOpens > 0, "the permitted file-read producer should open its source");

    const scope = {
      identity: {
        runtimeId: packedNonEmptyText(identity["runtimeId"]),
        historyId: packedNonEmptyText(identity["historyId"]),
        sessionId: packedNonEmptyText(identity["sessionId"]),
      },
      clientId: "packed-file-reader",
      submissionId: "read",
    };
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    const baseline = await journal.readSubmission(scope);
    assert.ok(baseline, "completed file read should have a journal submission");
    const receipt = baseline.effects.find((effect) => effect.effectId === "read-once");
    assert.ok(receipt && receipt.outcome === "completed" && receipt.resultSequence !== null);
    const originalStore = createOriginalStore({
      directory: join(stateDirectory, "originals"),
      scope,
      journal,
    });
    const stored = await originalStore.read(receipt);
    assert.ok(stored, "completed read should have a retained original");
    const storedBytes = Buffer.from(JSON.stringify(stored));
    assert.ok(storedBytes.length > 8192, "fixture should exercise a bounded multi-range read");

    const sequence = await journal.lastSequence();
    const requestCount = providerRequests;
    const sourceOpenCount = producerOpens;
    const previewBeforeMutation = await peer.getSessionOriginal("read", "read-once");
    assert.equal(previewBeforeMutation["status"], "available");
    assert.equal(previewBeforeMutation["truncated"], true);
    assert.match(
      packedControlObject(previewBeforeMutation["origin"])["grantId"],
      /^consent:sha256:[a-f0-9]{64}$/u,
    );
    assert.deepEqual(previewBeforeMutation["origin"], packedControlObject(stored)["operation"]);
    assert.ok(packedNonEmptyText(previewBeforeMutation["text"]).includes('"text":"é retained é'));

    writeFileSync(producerPath, "changed after completion");
    unlinkSync(producerPath);
    assert.equal(existsSync(producerPath), false);
    const previewAfterMutation = await peer.getSessionOriginal("read", "read-once");
    assert.deepEqual(previewAfterMutation, previewBeforeMutation);

    const first = await peer.getSessionOriginalRange("read", "read-once", 0, 8192);
    const second = await peer.getSessionOriginalRange("read", "read-once", 8192, 8192);
    assert.equal(first["status"], "available");
    assert.equal(first["format"], "stored-json");
    assert.equal(first["final"], false);
    assert.equal(second["status"], "available");
    assert.equal(second["final"], true);
    assert.equal(first["totalBytes"], storedBytes.length);
    assert.equal(second["totalBytes"], storedBytes.length);
    const rangedBytes = Buffer.concat([
      Buffer.from(packedNonEmptyText(first["base64"]), "base64"),
      Buffer.from(packedNonEmptyText(second["base64"]), "base64"),
    ]);
    assert.deepEqual(rangedBytes, storedBytes);
    assert.equal(
      packedControlObject(JSON.parse(rangedBytes.toString("utf8"))["result"])["text"],
      upstreamText,
    );
    assert.equal(providerRequests, requestCount);
    assert.equal(producerOpens, sourceOpenCount);
    assert.deepEqual(await journal.readSubmission(scope), baseline);
    assert.equal(await journal.lastSequence(), sequence);

    assert.equal((await result("client.file.grant.revoke", { grantId: "read" }))["revoked"], true);
    assert.deepEqual(
      { ...(await peer.getSessionOriginal("read", "read-once")) },
      {
        status: "unavailable",
      },
    );
    assert.deepEqual(
      { ...(await peer.getSessionOriginalRange("read", "read-once", 0, 16)) },
      { status: "unavailable" },
    );
    assert.equal(providerRequests, requestCount);
    assert.equal(producerOpens, sourceOpenCount);
    assert.deepEqual(await journal.readSubmission(scope), baseline);
    assert.equal(await journal.lastSequence(), sequence);
  } catch (error) {
    testFailed = true;
    testError = error;
  }

  const cleanupErrors = [];
  let resourcesClosed = true;
  try {
    try {
      await journal?.close();
    } catch (error) {
      cleanupErrors.push(error);
      resourcesClosed = false;
    }
    for (const connection of connections) {
      try {
        await connection.close();
      } catch (error) {
        cleanupErrors.push(error);
        resourcesClosed = false;
      }
    }
    try {
      await application?.waitForActiveDispatches();
    } catch (error) {
      cleanupErrors.push(error);
      resourcesClosed = false;
    }
    try {
      await application?.close();
    } catch (error) {
      cleanupErrors.push(error);
      resourcesClosed = false;
    }
  } finally {
    if (openPatched) {
      try {
        fs.promises.open = originalOpen;
        syncBuiltinESMExports();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
  }
  if (resourcesClosed) {
    try {
      rmSync(scratch, { recursive: true, force: true });
    } catch (error) {
      cleanupErrors.push(error);
    }
  } else {
    cleanupErrors.push(new Error(`resource closure unconfirmed; preserving ${scratch}`));
  }
  if (testFailed && cleanupErrors.length > 0) {
    throw new AggregateError(
      [testError, ...cleanupErrors],
      "packed retained-file-read test and cleanup failed",
      { cause: testError },
    );
  }
  if (testFailed) throw testError;
  if (cleanupErrors.length > 0)
    throw new AggregateError(cleanupErrors, "packed retained-file-read cleanup failed");
});

void test("private package discovers declared skill metadata with its runtime YAML closure", async () => {
  const archive = process.env["SYPI_PACKED_PACKAGE"];
  assert.ok(archive, "SYPI_PACKED_PACKAGE must name the prepared npm pack archive");
  const packedArchive = resolve(ROOT, archive);
  assert.ok(existsSync(packedArchive), `packed artifact missing: ${packedArchive}`);

  const scratch = mkdtempSync(join(tmpdir(), "sypi-packed-skill-metadata-"));
  const packageRoot = join(scratch, "package");
  try {
    execFileSync("tar", ["-xzf", packedArchive, "-C", scratch], {
      stdio: "pipe",
      timeout: 10_000,
    });

    const packageManifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
    assert.ok(packageManifest.bundleDependencies.includes("yaml"));
    assert.equal(packageManifest.dependencies.yaml, "2.9.0");

    // pnpm writes the environment lockfile as its own YAML document before the project one.
    const lock = parseAllDocuments(readFileSync(join(ROOT, "pnpm-lock.yaml"), "utf8"))
      .map((document) => document.toJS())
      .find((document) => document.importers?.["."]?.dependencies)?.importers["."];
    assert.equal(lock.dependencies.yaml.specifier, "2.9.0");
    assert.equal(lock.dependencies.yaml.version, "2.9.0");
    assert.equal(lock.devDependencies?.yaml, undefined);

    const yamlPackage = join(packageRoot, "node_modules/yaml");
    assert.ok(existsSync(join(yamlPackage, "LICENSE")));
    const yamlManifest = JSON.parse(readFileSync(join(yamlPackage, "package.json"), "utf8"));
    assert.equal(yamlManifest.version, "2.9.0");
    assert.equal(yamlManifest.license, "ISC");

    const root = join(scratch, "skills");
    const skillDirectory = join(root, "reader");
    mkdirSync(skillDirectory, { recursive: true });
    writeFileSync(
      join(skillDirectory, "SKILL.md"),
      "---\nname: reader\ndescription: Packed metadata\nmetadata:\n  source: packed\n---\nbody\n",
    );

    const { discoverSkillMetadata } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/skills/discovery.js")).href
    );
    const result = await discoverSkillMetadata({
      declaredRoots: [root],
      effectiveEnabledSkillIds: ["reader"],
    });
    assert.deepEqual(result.skills, [
      {
        metadata: {
          name: "reader",
          description: "Packed metadata",
          metadata: { source: "packed" },
        },
        source: {
          rootDirectory: realpathSync(root),
          skillDirectory: realpathSync(skillDirectory),
          skillFile: realpathSync(join(skillDirectory, "SKILL.md")),
        },
      },
    ]);
    assert.deepEqual(result.diagnostics, []);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

async function qualifyInstalledPresentation(t, presentation) {
  const archive = process.env["SYPI_PACKED_PACKAGE"];
  assert.ok(archive, "SYPI_PACKED_PACKAGE must name the prepared npm pack archive");
  const packedArchive = resolve(ROOT, archive);
  assert.ok(existsSync(packedArchive), `packed artifact missing: ${packedArchive}`);

  const archiveFiles = execFileSync("tar", ["-tzf", packedArchive], {
    encoding: "utf8",
    stdio: "pipe",
    timeout: 5_000,
  })
    .trim()
    .split(/\r?\n/u);
  assert.ok(archiveFiles.includes("package/package.json"));
  assert.equal(
    archiveFiles.some((path) =>
      /(^|\/)(?:AGENTS\.md|CLAUDE\.md|PLAN\.md|LAWS\.md|TESTING\.md|\.codex|\.claude|\.solima)(?:\/|$)/u.test(
        path,
      ),
    ),
    false,
    "private instructions and local agent state must not be packaged",
  );
  assert.equal(
    archiveFiles.some((path) => path.startsWith("package/tests/")),
    false,
  );

  const npmCli = process.env["npm_execpath"];
  assert.ok(
    npmCli && existsSync(npmCli) && statSync(npmCli).isFile(),
    "npm_execpath must name an existing prepared npm CLI",
  );
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "sypi-installed-commands-")));
  const prefix = join(scratch, "prefix");
  const workspaceDirectory = join(scratch, "workspace");
  const stateDirectory = join(scratch, "state");
  const preservedWorkspaceFile = join(workspaceDirectory, "keep.txt");
  const binDirectory = join(prefix, "node_modules", ".bin");
  const packageRoot = join(prefix, "node_modules", "sypi");
  const packageManifestPath = join(packageRoot, "package.json");
  const basePath = process.env["PATH"] ?? "";
  const installEnvironment = {
    PATH: [dirname(process.execPath), binDirectory, basePath].filter(Boolean).join(delimiter),
    HOME: scratch,
    TMPDIR: scratch,
    NODE_OPTIONS: "--max-old-space-size=512",
  };

  let runtimeProcess;
  let runtimeExit;
  let application;
  let runtimeExitPromise;
  let lineReader;
  let runtimeError;
  let stderr = "";
  let forcedTermination = false;
  let cleanupIncomplete = false;
  const stdoutLines = [];
  const outputWaiters = new Set();

  function waitForLine(predicate, label, timeoutMs) {
    const existing = stdoutLines.find(predicate);
    if (existing !== undefined) return Promise.resolve(existing);
    if (runtimeError) return Promise.reject(runtimeError);
    if (runtimeExit) return Promise.reject(new Error(`runtime exited before ${label}: ${stderr}`));

    return new Promise((resolveLine, rejectLine) => {
      const waiter = {
        predicate,
        resolve(line) {
          clearTimeout(timer);
          outputWaiters.delete(waiter);
          resolveLine(line);
        },
        reject(error) {
          clearTimeout(timer);
          outputWaiters.delete(waiter);
          rejectLine(error);
        },
      };
      const timer = setTimeout(
        () => waiter.reject(new Error(`runtime did not print ${label}: ${stderr}`)),
        timeoutMs,
      );
      outputWaiters.add(waiter);
    });
  }

  async function waitForRuntimeExit(timeoutMs) {
    if (runtimeExit) return Promise.resolve(runtimeExit);
    let timer;
    try {
      return await Promise.race([
        runtimeExitPromise,
        new Promise((_, rejectExit) => {
          timer = setTimeout(
            () => rejectExit(new Error(`runtime did not exit before the deadline: ${stderr}`)),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    mkdirSync(prefix, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    writeFileSync(preservedWorkspaceFile, "preserve this workspace file\n", { mode: 0o600 });
    execFileSync(
      process.execPath,
      [
        npmCli,
        "install",
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--cache",
        join(scratch, "npm-cache"),
        "--prefix",
        prefix,
        packedArchive,
      ],
      { cwd: scratch, env: installEnvironment, stdio: "pipe", timeout: 40_000 },
    );

    const packageManifest = JSON.parse(readFileSync(packageManifestPath, "utf8"));
    assert.equal(packageManifest.name, "sypi");
    assert.equal(packageManifest.private, true);
    assert.deepEqual(packageManifest.bin, {
      sypi: "./dist/apps/tui/src/bin.js",
      "sypi-runtime": "./dist/packages/runtime/src/main.js",
    });
    assert.equal(lstatSync(packageRoot).isSymbolicLink(), false);
    assert.deepEqual(
      [...packageManifest.bundleDependencies].toSorted((left, right) => left.localeCompare(right)),
      [...RUNTIME_PACKAGES].toSorted((left, right) => left.localeCompare(right)),
    );
    for (const name of RUNTIME_PACKAGES) {
      const dependency = join(packageRoot, "node_modules", ...name.split("/"));
      assert.ok(existsSync(join(dependency, "package.json")), `missing bundled dependency ${name}`);
      if (name.startsWith("@sytui/")) {
        assert.ok(existsSync(join(dependency, "LICENSE")), `missing ${name} license`);
        assert.ok(existsSync(join(dependency, "THIRD-PARTY-NOTICES")), `missing ${name} notices`);
      }
    }
    assert.equal(existsSync(join(packageRoot, "node_modules/@sytui/testing")), false);
    assert.equal(existsSync(join(packageRoot, "node_modules/typescript")), false);

    const commandPaths = {
      sypi: join(packageRoot, "dist/apps/tui/src/bin.js"),
      "sypi-runtime": join(packageRoot, "dist/packages/runtime/src/main.js"),
    };
    for (const [name, targetPath] of Object.entries(commandPaths)) {
      const commandPath = join(binDirectory, name);
      assert.equal(realpathSync(commandPath), realpathSync(targetPath));
      assert.equal(readFileSync(targetPath, "utf8").split(/\r?\n/u, 1)[0], "#!/usr/bin/env node");
      assert.notEqual(statSync(targetPath).mode & 0o111, 0, `${name} target must be executable`);
    }

    const invalidUi = spawnSync(
      join(binDirectory, "sypi"),
      [
        "--ui",
        "unsupported",
        "--state-directory",
        stateDirectory,
        "--workspace",
        workspaceDirectory,
      ],
      {
        cwd: workspaceDirectory,
        env: installEnvironment,
        encoding: "utf8",
        stdio: "pipe",
        timeout: 5_000,
      },
    );
    assert.equal(invalidUi.error, undefined, invalidUi.error?.message);
    assert.equal(invalidUi.signal, null);
    assert.equal(invalidUi.status, 1);
    assert.match(invalidUi.stderr, /--ui must be full or minimal/u);
    assert.equal(existsSync(stateDirectory), false);
    assert.equal(readFileSync(preservedWorkspaceFile, "utf8"), "preserve this workspace file\n");

    const invalidSubmitKeys = [
      {
        args: [
          "--submit-key",
          "--state-directory",
          stateDirectory,
          "--workspace",
          workspaceDirectory,
        ],
        message: /--submit-key requires exactly one value/u,
      },
      {
        args: [
          "--submit-key",
          "unsupported",
          "--state-directory",
          stateDirectory,
          "--workspace",
          workspaceDirectory,
        ],
        message: /--submit-key must be enter or control-enter/u,
      },
      {
        args: [
          "--submit-key",
          "enter",
          "--submit-key",
          "control-enter",
          "--state-directory",
          stateDirectory,
          "--workspace",
          workspaceDirectory,
        ],
        message: /--submit-key may be specified only once/u,
      },
    ];
    for (const { args, message } of invalidSubmitKeys) {
      const invalidSubmitKey = spawnSync(join(binDirectory, "sypi"), args, {
        cwd: workspaceDirectory,
        env: installEnvironment,
        encoding: "utf8",
        stdio: "pipe",
        timeout: 5_000,
      });
      assert.equal(invalidSubmitKey.error, undefined, invalidSubmitKey.error?.message);
      assert.equal(invalidSubmitKey.signal, null);
      assert.equal(invalidSubmitKey.status, 1);
      assert.match(invalidSubmitKey.stderr, message);
      assert.equal(existsSync(stateDirectory), false);
      assert.equal(readFileSync(preservedWorkspaceFile, "utf8"), "preserve this workspace file\n");
    }

    mkdirSync(stateDirectory, { mode: 0o700 });
    const physicalStateDirectory = realpathSync(stateDirectory);
    const physicalWorkspaceDirectory = realpathSync(workspaceDirectory);
    async function startInstalledRuntime() {
      stdoutLines.length = 0;
      stderr = "";
      runtimeExit = undefined;
      runtimeError = undefined;
      runtimeProcess = spawn(
        join(binDirectory, "sypi-runtime"),
        ["--state-directory", physicalStateDirectory, "--workspace", physicalWorkspaceDirectory],
        {
          cwd: physicalWorkspaceDirectory,
          env: installEnvironment,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      assert.ok(runtimeProcess.stdout && runtimeProcess.stderr);
      runtimeProcess.stderr.setEncoding("utf8");
      runtimeProcess.stderr.on("data", (chunk) => {
        if (stderr.length < 16_384) stderr += chunk.slice(0, 16_384 - stderr.length);
      });
      lineReader = createInterface({ input: runtimeProcess.stdout });
      lineReader.on("line", (line) => {
        stdoutLines.push(line);
        for (const waiter of outputWaiters) if (waiter.predicate(line)) waiter.resolve(line);
      });
      runtimeProcess.on("error", (error) => {
        runtimeError = error;
        for (const waiter of outputWaiters) waiter.reject(error);
      });
      runtimeExitPromise = new Promise((resolveExit) => {
        runtimeProcess.once("close", (code, signal) => {
          runtimeExit = { code, signal };
          for (const waiter of outputWaiters)
            waiter.reject(new Error(`runtime exited before readiness or shutdown: ${stderr}`));
          resolveExit(runtimeExit);
        });
      });

      const credentialLine = await waitForLine(
        (line) => line.startsWith("User credential: "),
        "the user credential path",
        15_000,
      );
      return credentialLine;
    }
    const credentialLine = await startInstalledRuntime();
    const socketLine = stdoutLines.find((line) => line.startsWith("Socket: "));
    assert.ok(stdoutLines.includes("SyPi private runtime ready"));
    assert.ok(socketLine);
    let socketPath = socketLine.slice("Socket: ".length);
    let credentialPath = credentialLine.slice("User credential: ".length);
    assert.equal(socketPath, join(physicalStateDirectory, "runtime.sock"));
    assert.equal(credentialPath, join(physicalStateDirectory, "runtime-user.token"));

    // Observe first use without selecting a profile before the installed UI opens.
    const { connectPrivateLocalService } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/client/src/local-connection.js")).href
    );
    const { createRemoteProfilePeer } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/client/src/remote-profile-peer.js")).href
    );
    const setupConnection = await connectPrivateLocalService({ socketPath, credentialPath });
    try {
      const peer = createRemoteProfilePeer(setupConnection);
      const initial = await peer.openWorkspace();
      assert.equal(initial.onboarding, "first-run");
      assert.equal(initial.runtime.profile.label, "Default");
    } finally {
      await setupConnection.close();
    }

    const chosenProfile = presentation === "full" ? "Blank" : "General";
    async function launchInstalledPresentation(
      mode,
      submitKey,
      fatalPath,
      firstUse = false,
      workflow = false,
    ) {
      const presentationArguments = mode === "minimal" ? ["--ui", "minimal"] : [];
      const submitKeyArguments = submitKey === undefined ? [] : ["--submit-key", submitKey];
      const moduleLog = join(scratch, `modules-${mode}-${submitKey ?? "enter"}.jsonl`);
      rmSync(moduleLog, { force: true });
      const moduleHook = join(scratch, "record-react-loads.mjs");
      writeFileSync(
        moduleHook,
        `import { register } from "node:module";
${fatalPath === "uncaughtException" ? 'process.on("SIGUSR2", () => { throw new Error("SyPi fatal fixture"); });' : ""}
${fatalPath === "unhandledRejection" ? 'process.on("SIGUSR2", () => { void Promise.reject(new Error("SyPi fatal fixture")); });' : ""}
register("data:text/javascript," + encodeURIComponent(${JSON.stringify(`
  import { appendFileSync } from "node:fs";
  export async function load(url, context, nextLoad) {
    const dependency = new URL(url).pathname.split("/node_modules/").at(-1);
    const name = ["@sytui/react", "react", "react-reconciler"].find(
      (name) => dependency.startsWith(name + "/"),
    );
    const presentation = [
      "composer/composer.js",
      "transcript/navigation.js",
      "presentation/minimal.js",
      "composer/minimal-composer.js",
      "transcript/minimal-navigation.js",
      "shell/minimal-shell.js",
      "profiles/editor-react.js",
    ].find((path) => url.endsWith("/apps/tui/src/" + path));
    if (presentation) appendFileSync(${JSON.stringify(moduleLog)}, JSON.stringify(presentation) + "\\n");
    if (name) appendFileSync(${JSON.stringify(moduleLog)}, JSON.stringify(name) + "\\n");
    return nextLoad(url, context);
  }
`)}));`,
      );
      const command = [
        join(binDirectory, "sypi"),
        "--socket-path",
        socketPath,
        "--user-credential",
        credentialPath,
        ...presentationArguments,
        ...submitKeyArguments,
      ];
      const uiProcess = spawn("python3", ["-c", ptySupervisor, ...command], {
        cwd: physicalWorkspaceDirectory,
        env: {
          ...installEnvironment,
          NODE_OPTIONS: `${installEnvironment.NODE_OPTIONS} --import=${pathToFileURL(moduleHook).href}`,
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
      assert.ok(uiProcess.stdin && uiProcess.stdout && uiProcess.stderr);
      const ptyLineReader = createInterface({ input: uiProcess.stderr });
      let output = "";
      let diagnostic = "";
      let terminalInfo;
      let clientReaped;
      let exit;
      let processError;
      let resolveReady;
      let readinessTimer;
      let readySettled = false;
      const readyScreen = new Promise((resolveReadyPromise) => {
        resolveReady = resolveReadyPromise;
      });
      const exitPromise = new Promise((resolveExitPromise) => {
        uiProcess.once("error", (error) => {
          processError = error;
          checkReady();
        });
        uiProcess.once("close", (code, signal) => {
          exit = { code, signal };
          resolveExitPromise(exit);
          checkReady();
        });
      });

      function waitForExit(timeoutMs, message) {
        if (exit) return Promise.resolve(exit);
        let timer;
        return Promise.race([
          exitPromise,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(message)), timeoutMs);
          }),
        ]).finally(() => clearTimeout(timer));
      }

      const sessionLabels = [
        mode === "full" ? "◆ SyPi Workspace" : "Menu",
        submitKey === "control-enter" ? "Ctrl+Enter sends" : "Enter sends",
        "Session",
        "Profiles",
        "Approvals",
        workflow ? "Default" : chosenProfile,
        "connected",
        "No captured entries",
      ];
      const firstUseLabels = [
        "Welcome to SyPi",
        "Choose your first profile",
        "General",
        "Review",
        "Planning",
        "Blank",
        "Import file",
        "Jump right in",
      ];
      const readinessLabels = firstUse ? firstUseLabels : sessionLabels;

      function waitForLabels(labels) {
        return new Promise((resolveScreen, rejectScreen) => {
          const check = () => {
            const screen = terminalText(output);
            if (!labels.every((label) => screen.includes(label))) return;
            clearTimeout(timer);
            uiProcess.stdout.off("data", check);
            resolveScreen(screen);
          };
          const timer = setTimeout(() => {
            uiProcess.stdout.off("data", check);
            rejectScreen(new Error(`missing ${JSON.stringify(labels)}: ${terminalText(output)}`));
          }, 8_000);
          uiProcess.stdout.on("data", check);
          check();
        });
      }

      // A terminal reports a press only once the app has enabled mouse reporting.
      async function clickText(label, frame = output) {
        if (!mouseReporting) await mouseReady.promise;
        const placements = [
          ...frame.matchAll(
            new RegExp(
              String.raw`\x1b\[(\d*)(?:;(\d*))?[Hf]([\s\S]*?)(?=\x1b\[\d*(?:;\d*)?[Hf]|$)`,
              "gu",
            ),
          ),
        ];
        // Native output may position each cell separately, even inside one label.
        let text = "";
        const spans = placements.map((match) => {
          const start = text.length;
          text += terminalText(match[3]);
          return { start, row: Number(match[1] || 1), column: Number(match[2] || 1) };
        });
        const index = text.lastIndexOf(label);
        const placement = spans.findLast((span) => span.start <= index);
        assert.ok(placement, `no terminal placement for ${label}: ${terminalText(frame)}`);
        const column = placement.column + index - placement.start;
        const row = placement.row;
        uiProcess.stdin.write(`\x1b[<0;${column};${row}M\x1b[<0;${column};${row}m`);
      }

      function checkReady() {
        if (readySettled) return;
        if (processError) {
          settleReady({ error: processError });
          return;
        }
        if (exit) {
          settleReady({
            error: new Error(
              `PTY supervisor exited before ${mode} UI was ready: ${JSON.stringify(exit)} ${diagnostic}\n${terminalText(output).slice(-2_000)}`,
            ),
          });
          return;
        }
        const screen = terminalText(output);
        if (terminalInfo && readinessLabels.every((text) => screen.includes(text))) {
          settleReady({ info: terminalInfo, screen });
        }
      }

      function settleReady(result) {
        if (readySettled) return;
        readySettled = true;
        clearTimeout(readinessTimer);
        resolveReady(result);
      }

      uiProcess.stdout.setEncoding("utf8");
      // Output is reset between steps, so terminal modes are tracked across all of it.
      let modeTail = "";
      let cursorHidden = false;
      let mouseReporting = false;
      let mouseReady = Promise.withResolvers();
      uiProcess.stdout.on("data", (chunk) => {
        output = (output + chunk).slice(-512 * 1024);
        for (const [, terminalMode, state] of (modeTail + chunk).matchAll(TERMINAL_MODE_SEQUENCE)) {
          if (terminalMode === "25") cursorHidden = state === "l";
          else if (state === "h") {
            mouseReporting = true;
            mouseReady.resolve();
          } else {
            mouseReporting = false;
            mouseReady = Promise.withResolvers();
          }
        }
        modeTail = chunk.slice(-7);
        checkReady();
      });
      ptyLineReader.on("line", (line) => {
        if (line.startsWith("SYPI_PTY_START "))
          terminalInfo = JSON.parse(line.slice("SYPI_PTY_START ".length));
        else if (line.startsWith("SYPI_PTY_REAPED "))
          clientReaped = JSON.parse(line.slice("SYPI_PTY_REAPED ".length));
        else diagnostic = (diagnostic + line + "\n").slice(-8_192);
        checkReady();
      });

      let forcedClientTermination = false;
      let processCleanupError;
      try {
        readinessTimer = setTimeout(() => {
          const screen = terminalText(output);
          const missingLabels = readinessLabels.filter((text) => !screen.includes(text));
          settleReady({
            error: new Error(
              `timed out waiting for ${mode} native client output; missing labels: ${JSON.stringify(missingLabels)}: ${diagnostic}\n${screen.slice(-2_000)}`,
            ),
          });
        }, 8_000);
        const ready = await readyScreen;
        if ("error" in ready) throw ready.error;
        const { info } = ready;
        let screen = ready.screen;
        if (firstUse && workflow) {
          // Keep the explicitly seeded offline binding; new starter profiles are unbound.
          output = "";
          uiProcess.stdin.write(JUMP_RIGHT_IN_KEYS);
          screen = await waitForLabels(sessionLabels);
        } else if (firstUse) {
          // Pointer input is discarded until the mouse-mode lease is acquired just after the
          // first frame, so onboarding is driven by keyboard: Tab reaches General first.
          const starters = ["General", "Review", "Planning", "Blank"];
          output = "";
          uiProcess.stdin.write("\t".repeat(starters.indexOf(chosenProfile) + 1) + "\r");
          await waitForLabels(["Choose model to open the model browser"]);
          // Skip the remaining optional setup, not the profile choice.
          output = "";
          uiProcess.stdin.write(JUMP_RIGHT_IN_KEYS);
          screen = await waitForLabels(sessionLabels);
        } else {
          assert.doesNotMatch(screen, /Welcome to SyPi|Choose your first profile/u);
        }
        assert.equal(info.processGroup, info.parentProcessGroup);
        assert.equal(info.parentSessionId, info.sessionId);
        assert.equal(info.clientGroup, info.processGroup);
        assert.equal(info.clientSession, info.sessionId);
        assert.equal(info.columns, 100);
        assert.equal(info.rows, 32);
        assert.equal(info.stdinIsTty, true);
        assert.equal(info.stdoutIsTty, true);
        assert.equal(info.clientGroup, info.processGroup);
        assert.equal(info.clientSession, info.sessionId);
        assert.ok(
          output.includes("\x1b["),
          "installed client must render through terminal control output",
        );
        if (mode === "full") assert.match(screen, /◆ SyPi Workspace/u);
        else assert.doesNotMatch(screen, /SyPi Workspace/u);
        assert.doesNotMatch(screen, /\b(?:loading|error|failed|disconnected)\b/iu);
        const loadedModules = () =>
          existsSync(moduleLog)
            ? [...new Set(readFileSync(moduleLog, "utf8").trim().split("\n").map(JSON.parse))]
            : [];
        assert.equal(
          loadedModules().includes("profiles/editor-react.js"),
          false,
          `${mode} startup must not allocate the profile editor`,
        );
        if (workflow) {
          await waitForLabels(["Message this session"]);
          await clickText("Message this session");
          output = "";
          uiProcess.stdin.write("Inspect notes.txt\r");
          await waitForLabels(["Operation: file read", "Allow Once"]);
          assert.equal(
            readFileSync(preservedWorkspaceFile, "utf8"),
            "preserve this workspace file\n",
          );
          await clickText("Allow Once");
          // The approval card leaves; later clicks must use placements painted after it.
          output = "";
          await waitForLabels(["Installed turn complete.", "Message this session"]);
          await clickText("Message this session");
          output = "";
          uiProcess.stdin.write("Stop this turn\r");
          await waitForLabels(["Installed stream waiting."]);
          output = "";
          uiProcess.stdin.write("\x1b");
          await waitForLabels(["Stopped"]);
          assert.equal(
            readFileSync(preservedWorkspaceFile, "utf8"),
            "preserve this workspace file\n",
          );
        }
        if (mode === "full" && !fatalPath && !workflow) {
          const editorReady = new Promise((resolveEditor, rejectEditor) => {
            const checkEditor = () => {
              const text = terminalText(output);
              // Compact editors paint abbreviated buttons; their full accessible labels
              // are covered by native tests rather than an optionally clipped status line.
              if (
                !text.includes(`Profile: ${chosenProfile}`) ||
                !text.includes("Save ALL") ||
                !text.includes("Discard ALL") ||
                !text.includes("Sidebar layout")
              )
                return;
              clearTimeout(timer);
              uiProcess.stdout.off("data", checkEditor);
              resolveEditor();
            };
            const timer = setTimeout(() => {
              uiProcess.stdout.off("data", checkEditor);
              rejectEditor(new Error(`profile editor did not open: ${terminalText(output)}`));
            }, 8_000);
            uiProcess.stdout.on("data", checkEditor);
          });
          // The navigation row names Profiles before Plugins; other text may say Profiles.
          const workspaceFrame = output;
          output = "";
          await clickText("Profiles  Plugins", workspaceFrame);
          await editorReady;
          assert.equal(loadedModules().includes("profiles/editor-react.js"), true);
        }

        const shutdownStarted = performance.now();
        if (fatalPath) {
          process.kill(terminalInfo.clientPid, fatalPath.startsWith("SIG") ? fatalPath : "SIGUSR2");
        } else uiProcess.stdin.end("\x03");
        const result = await waitForExit(
          6_000,
          `${mode} client did not exit after ${fatalPath ?? "Ctrl-C"}: ${diagnostic}\n${terminalText(output).slice(-2_000)}`,
        );
        t.diagnostic(
          `${mode} ${fatalPath ?? "Ctrl-C"} exit: ${(performance.now() - shutdownStarted).toFixed(1)}ms`,
        );
        assert.deepEqual(result, { code: fatalPath ? 1 : 0, signal: null }, diagnostic);
        assert.equal(
          clientReaped.terminalRestored,
          true,
          `${fatalPath ?? "quit"} restores PTY modes`,
        );
        assert.ok(output.includes("\x1b[?1049l"), "alternate screen restored");
        assert.equal(cursorHidden, false, "cursor visible after exit");
        if (fatalPath?.startsWith("SIG")) {
          assert.equal(clientReaped.status, -{ SIGQUIT: 3, SIGABRT: 6, SIGPIPE: 13 }[fatalPath]);
        } else if (fatalPath) {
          assert.equal(clientReaped.status, 1);
          assert.match(output, /SyPi fatal fixture/u);
        }
      } finally {
        if (!exit) {
          if (!uiProcess.stdin.destroyed && !uiProcess.stdin.writableEnded)
            uiProcess.stdin.end("\x03");
          await waitForExit(9_000, `${mode} client cleanup timed out`).catch(() => undefined);
        }
        if (!exit) {
          forcedClientTermination = true;
          cleanupIncomplete = true;
          uiProcess.kill("SIGKILL");
          await waitForExit(2_000, `${mode} client kill timed out`).catch(() => undefined);
        }
        ptyLineReader.close();
        if (!exit || !terminalInfo || clientReaped?.clientPid !== terminalInfo.clientPid)
          cleanupIncomplete = true;
        else {
          forcedClientTermination ||= clientReaped.forced;
          try {
            assert.equal(
              processIsAlive(uiProcess.pid),
              false,
              "PTY supervisor remains after close",
            );
            if (terminalInfo)
              assert.equal(
                processIsAlive(terminalInfo.clientPid),
                false,
                "installed UI remains after close",
              );
          } catch (error) {
            cleanupIncomplete = true;
            processCleanupError = error;
          }
        }
      }
      if (processCleanupError) throw processCleanupError;
      assert.equal(forcedClientTermination, false, `${mode} client required forced termination`);
      assert.equal(
        cleanupIncomplete,
        false,
        `owned client processes remain; preserving ${scratch}`,
      );
      const loadedReactPackages = existsSync(moduleLog)
        ? [...new Set(readFileSync(moduleLog, "utf8").trim().split("\n").map(JSON.parse))].toSorted(
            (left, right) => left.localeCompare(right),
          )
        : [];
      assert.deepEqual(
        loadedReactPackages,
        [
          "@sytui/react",
          ...(mode === "minimal"
            ? [
                "composer/minimal-composer.js",
                "presentation/minimal.js",
                "shell/minimal-shell.js",
                "transcript/minimal-navigation.js",
              ]
            : ["composer/composer.js", "transcript/navigation.js"]),
          ...(mode === "full" && !fatalPath && !workflow ? ["profiles/editor-react.js"] : []),
          "react",
          "react-reconciler",
        ].toSorted((left, right) => left.localeCompare(right)),
        `${mode} must load only its selected presentation runtime`,
      );
    }

    await launchInstalledPresentation(presentation, undefined, undefined, true);
    const selectedConnection = await connectPrivateLocalService({ socketPath, credentialPath });
    let chosenId;
    try {
      const selected = await createRemoteProfilePeer(selectedConnection).openWorkspace();
      assert.equal(selected.onboarding, undefined);
      assert.equal(selected.runtime.profile.label, chosenProfile);
      chosenId = selected.runtime.profile.id;
    } finally {
      await selectedConnection.close();
    }
    runtimeProcess.kill("SIGTERM");
    assert.deepEqual(await waitForRuntimeExit(8_000), { code: 0, signal: null }, stderr);
    lineReader.close();
    await startInstalledRuntime();
    await launchInstalledPresentation(presentation);
    await launchInstalledPresentation(presentation, "control-enter");
    const reopenedConnection = await connectPrivateLocalService({ socketPath, credentialPath });
    try {
      const reopened = await createRemoteProfilePeer(reopenedConnection).openWorkspace();
      assert.equal(reopened.onboarding, undefined);
      assert.equal(reopened.runtime.profile.id, chosenId);
    } finally {
      await reopenedConnection.close();
    }
    for (const fatalPath of presentation === "minimal"
      ? ["uncaughtException", "unhandledRejection", "SIGQUIT", "SIGABRT", "SIGPIPE"]
      : []) {
      await launchInstalledPresentation("minimal", undefined, fatalPath);
    }

    runtimeProcess.kill("SIGTERM");
    await waitForLine(
      (line) => line === "Waiting for admitted work to settle before shutdown.",
      "graceful shutdown",
      8_000,
    );
    const exit = await waitForRuntimeExit(8_000);
    assert.deepEqual(exit, { code: 0, signal: null }, stderr);
    assert.equal(existsSync(socketPath), false);
    assert.equal(existsSync(join(physicalStateDirectory, "journal.sqlite")), true);
    assert.equal(readFileSync(preservedWorkspaceFile, "utf8"), "preserve this workspace file\n");

    const { startPrivateRuntimeApplication } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/service/application.js")).href
    );
    let requests = 0;
    let aborted = false;
    mkdirSync(join(scratch, "workflow-state"), { mode: 0o700 });
    application = await startPrivateRuntimeApplication({
      stateDirectory: join(scratch, "workflow-state"),
      workspaceDirectory: physicalWorkspaceDirectory,
      grants: [{ id: "installed-read", directory: ".", operations: ["read"] }],
      provider: {
        kind: "responses",
        label: "Installed offline",
        credentialReference: "installed-credential",
        modelReference: "installed-model",
        selection: { accountId: "installed", apiKey: "synthetic-key", model: "installed" },
        toolDescriptions: { read: "Read the permitted file." },
        fetcher: async (_input, init) => {
          requests++;
          const id = `installed-${requests}`;
          const itemId = `${id}-item`;
          const item =
            requests === 1
              ? {
                  id: itemId,
                  type: "function_call",
                  call_id: "installed-read",
                  name: "read",
                  arguments: JSON.stringify({ path: "keep.txt" }),
                }
              : {
                  id: itemId,
                  type: "message",
                  status: "completed",
                  role: "assistant",
                  content: [{ type: "output_text", text: "Installed turn complete." }],
                };
          let body = responsesStreamEvent("response.output_item.added", {
            response_id: id,
            output_index: 0,
            item: requests === 1 ? { ...item, arguments: "" } : { ...item, content: [] },
          });
          if (requests === 1) {
            body += responsesStreamEvent("response.function_call_arguments.delta", {
              response_id: id,
              output_index: 0,
              item_id: itemId,
              delta: item.arguments,
            });
            body += responsesStreamEvent("response.function_call_arguments.done", {
              response_id: id,
              output_index: 0,
              item_id: itemId,
              arguments: item.arguments,
            });
          } else {
            body += responsesStreamEvent("response.output_text.delta", {
              response_id: id,
              output_index: 0,
              content_index: 0,
              item_id: itemId,
              delta: requests === 3 ? "Installed stream waiting." : "Installed turn complete.",
            });
          }
          if (requests === 3) {
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode(body));
                  init.signal.addEventListener(
                    "abort",
                    () => {
                      aborted = true;
                      controller.error(init.signal.reason);
                    },
                    { once: true },
                  );
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            );
          }
          assert.ok(requests <= 3, "installed workflow must not replay completed work");
          body += responsesStreamEvent("response.output_item.done", {
            response_id: id,
            output_index: 0,
            item,
          });
          body += responsesStreamEvent("response.completed", {
            response_id: id,
            response: { id, status: "completed", output: [item] },
          });
          return new Response(body, { headers: { "content-type": "text/event-stream" } });
        },
      },
    });
    socketPath = application.socketPath;
    credentialPath = application.credentialPaths.user;
    const observer = await connectPrivateLocalService({ socketPath, credentialPath });
    await createRemoteProfilePeer(observer).openWorkspace();
    const { parseRpcEnvelope } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/protocol/src/rpc-envelope.js")).href
    );
    const terminals = [];
    const detach = observer.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind === "notification" && envelope.method === "runtime.session.terminal")
        terminals.push(envelope.params.status);
    });
    try {
      await launchInstalledPresentation(presentation, undefined, undefined, true, true);
      assert.equal(requests, 3);
      assert.equal(aborted, true, "Escape must abort the installed runtime provider");
      assert.deepEqual(terminals, ["completed", "stopped"], "both modes retain identical outcomes");
    } finally {
      detach();
      await observer.close();
    }
    await application.close();
    application = undefined;
  } finally {
    await application?.close();
    if (runtimeProcess && !runtimeExit) {
      runtimeProcess.kill("SIGTERM");
      try {
        await waitForRuntimeExit(5_000);
      } catch {
        forcedTermination = true;
        runtimeProcess.kill("SIGKILL");
        await waitForRuntimeExit(5_000).catch(() => undefined);
      }
      if (!runtimeExit) cleanupIncomplete = true;
    }
    lineReader?.close();
    if (!cleanupIncomplete) rmSync(scratch, { recursive: true, force: true });
  }
  assert.equal(forcedTermination, false, "runtime required forced termination during cleanup");
  assert.equal(cleanupIncomplete, false, `owned processes remain; preserving ${scratch}`);
}

// Cursor visibility (25) and SGR mouse reporting (1006) set/reset sequences.
const TERMINAL_MODE_SEQUENCE = new RegExp(String.raw`\x1b\[\?(25|1006)([hl])`, "gu");
// Shift+Tab from no focus reaches Quit, then Quit settings, then Jump right in.
const JUMP_RIGHT_IN_KEYS = "\x1b[Z\x1b[Z\x1b[Z\r";

for (const presentation of ["full", "minimal"]) {
  void test(`private package ${presentation} first use and turn approval stop quit parity`, async (t) => {
    await qualifyInstalledPresentation(t, presentation);
  });
}

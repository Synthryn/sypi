import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs, {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
  "eventsource-parser",
  "react",
  "react-reconciler",
  "smol-toml",
  "@synthryn/sytui",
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
size_rows = int(os.environ.get("SYPI_PTY_ROWS", "32"))
size_columns = int(os.environ.get("SYPI_PTY_COLUMNS", "100"))
fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", size_rows, size_columns, 0, 0))
rows, columns, _, _ = struct.unpack(
    "HHHH", fcntl.ioctl(master, termios.TIOCGWINSZ, struct.pack("HHHH", 0, 0, 0, 0))
)
pty_is_tty = os.isatty(slave)
environment = os.environ.copy()
environment.update({"TERM": "xterm-256color", "COLUMNS": str(size_columns), "LINES": str(size_rows)})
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
  { timeout: 60_000 },
  async () => {
    const childSource = `
    process.on("SIGINT", () => {});
    process.on("SIGTERM", () => {});
    // Its terminal closes with the owner: without this a killed test would leave it running.
    const quit = () => process.exit();
    process.stdin.on("end", quit).on("error", quit).resume();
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
    const deadline = Date.now() + 58_000;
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
      // Only the overall deadline bounds readiness and reaping: a loaded machine starts them late.
      await within(ready, Infinity, "controlled child did not become ready");
      owner.stdin.end();
      const result = await within(exited, Infinity, "PTY owner did not reap resistant child");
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

void test("private pack admits a profile from its runtime closure", async () => {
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
      timeout: 60_000,
    });
    assert.ok(existsSync(join(packageRoot, "dist/apps/sypi/src/main.js")));
    assert.ok(existsSync(join(packageRoot, "dist/packages/client/src/session.js")));
    // V8 keeps a whole script source two bytes per character once it holds one character past
    // U+00FF, so every bundled client script stays within Latin-1.
    const client = join(packageRoot, "dist/apps/sypi/src");
    const wide = readdirSync(client, { recursive: true, encoding: "utf8" }).filter(
      (file) =>
        file.endsWith(".js") &&
        /[^\p{ASCII}\u0080-\u00ff]/u.test(readFileSync(join(client, file), "utf8")),
    );
    assert.deepEqual(wide, [], "client scripts holding characters past U+00FF");

    const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
    assert.deepEqual(
      [...manifest.bundleDependencies].toSorted((left, right) => left.localeCompare(right)),
      [...RUNTIME_PACKAGES].toSorted((left, right) => left.localeCompare(right)),
    );
    for (const name of RUNTIME_PACKAGES) {
      const dependency = join(packageRoot, "node_modules", ...name.split("/"));
      assert.ok(existsSync(join(dependency, "package.json")), `missing bundled dependency ${name}`);
      if (name === "@synthryn/sytui") {
        assert.ok(existsSync(join(dependency, "LICENSE")), `missing ${name} license`);
        assert.ok(existsSync(join(dependency, "THIRD-PARTY-NOTICES")), `missing ${name} notices`);
      }
    }
    assert.equal(existsSync(join(packageRoot, "node_modules/typescript")), false);
    assert.equal(
      existsSync(join(packageRoot, "node_modules/@synthryn/sypi-code-intelligence")),
      false,
    );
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
              if (["@synthryn/sytui", "react", "react-reconciler"].some(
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
      { encoding: "utf8", timeout: 60_000 },
    );
    assert.equal(headlessProbe.error, undefined);
    assert.equal(headlessProbe.status, 0, headlessProbe.stderr);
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
    assert.equal(journal.build.sqliteVersion, process.versions.sqlite);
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
      timeout: 60_000,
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
      timeout: 60_000,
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

void test("private package installs its commands and launches the client", async () => {
  const archive = process.env["SYPI_PACKED_PACKAGE"];
  assert.ok(archive, "SYPI_PACKED_PACKAGE must name the prepared npm pack archive");
  const packedArchive = resolve(ROOT, archive);
  assert.ok(existsSync(packedArchive), `packed artifact missing: ${packedArchive}`);

  const archiveFiles = execFileSync("tar", ["-tzf", packedArchive], {
    encoding: "utf8",
    stdio: "pipe",
    timeout: 60_000,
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
  const packageRoot = join(prefix, "node_modules", "@synthryn", "sypi");
  const installEnvironment = {
    PATH: [dirname(process.execPath), binDirectory, process.env["PATH"] ?? ""]
      .filter(Boolean)
      .join(delimiter),
    HOME: scratch,
    SYPI_HOME: join(scratch, "sypi-home"),
    TMPDIR: scratch,
    NODE_OPTIONS: "--max-old-space-size=512",
  };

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
      { cwd: scratch, env: installEnvironment, stdio: "pipe", timeout: 60_000 },
    );

    const packageManifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
    assert.equal(packageManifest.name, "@synthryn/sypi");
    assert.equal(packageManifest.private, true);
    assert.deepEqual(packageManifest.bin, {
      sypi: "./dist/apps/sypi/src/main.js",
      "sypi-runtime": "./dist/packages/runtime/src/main.js",
    });
    assert.equal(lstatSync(packageRoot).isSymbolicLink(), false);
    assert.deepEqual(
      [...packageManifest.bundleDependencies].toSorted((left, right) => left.localeCompare(right)),
      [...RUNTIME_PACKAGES].toSorted((left, right) => left.localeCompare(right)),
    );
    for (const name of RUNTIME_PACKAGES) {
      assert.ok(
        existsSync(join(packageRoot, "node_modules", name, "package.json")),
        `missing bundled dependency ${name}`,
      );
    }
    assert.ok(existsSync(join(packageRoot, "node_modules/@synthryn/sytui/LICENSE")));
    assert.ok(existsSync(join(packageRoot, "node_modules/@synthryn/sytui/THIRD-PARTY-NOTICES")));
    assert.equal(existsSync(join(packageRoot, "node_modules/typescript")), false);

    const commandPaths = {
      sypi: join(packageRoot, "dist/apps/sypi/src/main.js"),
      "sypi-runtime": join(packageRoot, "dist/packages/runtime/src/main.js"),
    };
    // The client caps V8's young generation, which only the node command line can do.
    const shebangs = {
      sypi: "#!/usr/bin/env -S node --no-memory-reducer --max-semi-space-size=1",
      "sypi-runtime": "#!/usr/bin/env node",
    };
    const commands = Object.entries(commandPaths);
    assert.ok(commands.length > 0);
    for (const [name, targetPath] of commands) {
      const commandPath = join(binDirectory, name);
      assert.equal(realpathSync(commandPath), realpathSync(targetPath));
      assert.equal(readFileSync(targetPath, "utf8").split(/\r?\n/u, 1)[0], shebangs[name]);
      assert.notEqual(statSync(targetPath).mode & 0o111, 0, `${name} target must be executable`);
    }

    // A refused command line stops before any state is created.
    const refused = spawnSync(
      join(binDirectory, "sypi"),
      ["--bogus", "--state-directory", stateDirectory, "--workspace", workspaceDirectory],
      { cwd: workspaceDirectory, env: installEnvironment, encoding: "utf8", timeout: 60_000 },
    );
    assert.equal(refused.error, undefined, refused.error?.message);
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /unknown flag "--bogus"/u);
    assert.match(refused.stderr, /Try 'sypi --help' for usage/u);
    assert.equal(existsSync(stateDirectory), false);
    assert.equal(readFileSync(preservedWorkspaceFile, "utf8"), "preserve this workspace file\n");

    // The installed client draws its fixture conversation in a real terminal and exits when it
    // closes. Every class it draws on a wide and a phone-sized screen is in the build-time
    // stylesheet snapshot, so the Tailwind compiler worker never starts. The last run sets a
    // transcript height the snapshot cannot hold, proving a miss would be reported.
    for (const { columns, rows, settings, missing } of [
      { columns: 150, rows: 44, settings: [], missing: [] },
      { columns: 45, rows: 60, settings: [], missing: [] },
      {
        columns: 100,
        rows: 32,
        settings: ["--set", "layout.minTranscriptRows=37"],
        missing: ["min-h-[37rem]"],
      },
    ]) {
      const styleLog = join(scratch, `style-${columns}x${rows}.log`);
      const client = spawn(
        "python3",
        ["-c", ptySupervisor, join(binDirectory, "sypi"), "--fixture", "answer", ...settings],
        {
          cwd: workspaceDirectory,
          env: {
            ...installEnvironment,
            SYPI_PTY_COLUMNS: String(columns),
            SYPI_PTY_ROWS: String(rows),
            // SyTUI reports a class missing from the build-time snapshot outside production only.
            NODE_ENV: "development",
            SYTUI_LOG: `warn,file=${styleLog}`,
          },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      let output = "";
      let diagnostic = "";
      const exited = new Promise((resolveExit) => client.once("close", resolveExit));
      client.stdout.setEncoding("utf8");
      client.stdout.on("data", (chunk) => {
        output += chunk;
      });
      client.stderr.setEncoding("utf8");
      client.stderr.on("data", (chunk) => {
        diagnostic = (diagnostic + chunk).slice(-8_192);
      });
      try {
        const deadline = Date.now() + 60_000;
        while (!terminalText(output).includes("Explain how the fixture works.")) {
          assert.ok(
            Date.now() < deadline,
            `the installed client drew no conversation: ${diagnostic}`,
          );
          await new Promise((resolveWait) => setTimeout(resolveWait, 100));
        }
        client.stdin.end();
        const status = await Promise.race([
          exited,
          new Promise((resolveWait) => setTimeout(resolveWait, 60_000, "timeout")),
        ]);
        assert.equal(status, 0, `the installed client did not exit cleanly: ${diagnostic}`);
      } finally {
        client.kill("SIGKILL");
      }
      // SyTUI creates the log with its first record.
      const missed = existsSync(styleLog)
        ? readFileSync(styleLog, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line))
            .filter(({ event }) => event === "sytui.tailwind.uncompiled-class")
            .map(({ token }) => token)
        : [];
      assert.deepEqual(missed, missing, `classes missing from the snapshot at ${columns}x${rows}`);
    }
    assert.equal(existsSync(stateDirectory), false, "a fixture session must not create state");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

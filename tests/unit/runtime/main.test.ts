import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../packages/client/src/local-connection.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
} from "../../../packages/protocol/src/session-contract.ts";
import { confirmReadConsent } from "../../fixtures/private-read-consent.ts";
import {
  canonicalSkillProjectIdentity,
  SkillSettingsStore,
} from "../../../packages/runtime/src/skills/settings.ts";
// The test runner tracks imports, not spawned scripts: this ties the CLI's sources to this file, and
// transforms them while collecting rather than inside the first test's time.
await import("../../../packages/runtime/src/main.ts");

const mainPath = fileURLToPath(new URL("../../../packages/runtime/src/main.ts", import.meta.url));
let rpcId = 0;

function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("runtime response omitted an object");
  }
  return value as ControlObject;
}

function result(frame: Uint8Array): ControlObject {
  const envelope = parseRpcEnvelope(frame);
  if (envelope.kind !== "response" || "error" in envelope) {
    throw new Error(`private runtime request failed: ${JSON.stringify(envelope)}`);
  }
  return object(envelope.result);
}

async function rpc(
  client: PrivateLocalConnection,
  method: string,
  params: ControlObject,
): Promise<ControlObject> {
  const frame = await client.sendFrame(
    encodeRpcRequest(method, `cli-skill-test-${++rpcId}`, params),
  );
  return result(frame);
}

function executionOf(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const submissions = object(projection["state"])["submissions"];
  const recent = projection["recent"];
  if (!Array.isArray(submissions) || submissions.length === 0 || !Array.isArray(recent)) {
    throw new Error("runtime snapshot omitted the active execution");
  }
  const lastEvent = object(object(recent.at(-1))["event"]);
  if (lastEvent["kind"] !== "submission.accepted" || lastEvent["disposition"] !== "started") {
    throw new Error("runtime snapshot did not end with a ready execution");
  }
  const submission = submissions
    .map(object)
    .find((item) => item["submissionId"] === lastEvent["submissionId"]);
  if (!submission || submission["terminal"] !== null || submission["disposition"] !== "started") {
    throw new Error("runtime snapshot omitted its latest ready submission");
  }
  return object(submission["execution"]);
}

type CliExit = {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly error?: Error;
};

type CliProcess = {
  readonly child: ChildProcessWithoutNullStreams;
  readonly closed: Promise<CliExit>;
};

// No private deadlines below: the test timeout bounds a CLI that hangs.
function startCli(args: readonly string[]): CliProcess {
  const child = spawn(process.execPath, ["--experimental-strip-types", mainPath, ...args], {
    cwd: process.cwd(),
    env: process.env,
    stdio: "pipe",
  });
  // A test that runs out of time never reaches its own cleanup.
  onTestFinished(() => {
    child.kill("SIGKILL");
  });
  const closed = new Promise<CliExit>((resolve) => {
    child.once("error", (error) => resolve({ code: null, signal: null, error }));
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  child.stdin.end();
  return { child, closed };
}

/** Selected Skills ride in the trailing request context, not the byte-stable system prompt. */
function skillPrompt(body: ControlObject): string {
  const messages = body["messages"];
  if (!Array.isArray(messages)) throw new Error("local provider request omitted messages");
  const context = object(messages.at(-1))["content"];
  if (typeof context !== "string" || !context.startsWith("[Context for this request")) {
    throw new Error("local provider request omitted selected instructions");
  }
  return context;
}

function terminalNotification(client: PrivateLocalConnection): Promise<ControlObject> {
  let resolve!: (value: ControlObject) => void;
  const promise = new Promise<ControlObject>((done) => (resolve = done));
  const unsubscribe = client.onFrame((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "notification" || envelope.method !== "runtime.session.terminal") {
      return;
    }
    unsubscribe();
    resolve(object(envelope.params));
  });
  return promise;
}

const skillBodies = {
  reader: "Read the approved guide before answering.",
  helper: "Keep the answer concise.",
  unused: "This unselected guidance must remain absent.",
};

function cliDirectories() {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-cli-skill-"));
  onTestFinished(() => rmSync(temporary, { recursive: true, force: true }));
  const workspace = join(temporary, "workspace");
  const state = join(temporary, "state");
  const sharedSettingsRoot = join(temporary, "shared-settings");
  for (const directory of [state, sharedSettingsRoot]) mkdirSync(directory, { mode: 0o700 });
  for (const [id, instructions] of Object.entries(skillBodies)) {
    const directory = join(workspace, "allowed", id);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(directory, "SKILL.md"),
      `---\nname: ${id}\ndescription: private metadata ${id}\n---\n${instructions}\n`,
    );
  }
  return { workspace, state, sharedSettingsRoot };
}

/** Runs one turn on a fresh CLI runtime and returns what its provider received. */
async function providerRequest(input: {
  readonly skills?: readonly string[];
  readonly extraArgs?: readonly string[];
  /** Selects `unused` as the shared default before the runtime starts. */
  readonly sharedDefault?: boolean;
}): Promise<ControlObject> {
  const { workspace, state, sharedSettingsRoot } = cliDirectories();
  const requests: ControlObject[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      requests.push(object(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          id: "local-skill-selection",
          object: "chat.completion",
          created: 1,
          model: "local-skill-model",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Completed locally." },
              finish_reason: "stop",
            },
          ],
        }),
      );
    });
  });
  onTestFinished(() => {
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("local provider did not bind a port");
  }
  if (input.sharedDefault) {
    const settings = new SkillSettingsStore({
      rootDirectory: sharedSettingsRoot,
      workspaceDirectory: workspace,
    });
    const seeded = settings.update("global", canonicalSkillProjectIdentity(workspace), 0, {
      selectedSkillIds: ["unused"],
    });
    assert.equal(seeded.status === "updated" && seeded.snapshot.revision, 1);
  }

  const cli = startCli([
    "--state-directory",
    state,
    "--workspace",
    workspace,
    "--allow-files",
    "allowed",
    "--provider-kind",
    "chat-completions",
    "--provider-account",
    "local-skill-test",
    "--provider-model",
    "local-skill-model",
    "--provider-credential-reference",
    "local-skill-credential",
    "--provider-model-reference",
    "local-skill-model-reference",
    "--provider-label",
    "Local Skill test",
    "--provider-options",
    JSON.stringify({
      "chat-completions": {
        service: "local",
        local: {
          endpoint: `http://127.0.0.1:${address.port}/v1/chat/completions`,
          capabilities: "none",
          responseMode: "json",
        },
      },
    }),
    "--skills-settings-root-directory",
    sharedSettingsRoot,
    ...(input.extraArgs ?? []),
    ...(input.skills ?? []).flatMap((id) => ["--skill", id]),
  ]);
  const { child } = cli;
  const lines = createInterface({ input: child.stdout });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-8192);
  });
  let socketPath = "";
  let credentialPath = "";
  let started!: () => void;
  let failed!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    started = resolve;
    failed = reject;
  });
  child.once("error", failed);
  child.once("exit", (code) => failed(new Error(`CLI exited early (${code}): ${stderr}`)));
  lines.on("line", (line) => {
    if (line.startsWith("Socket: ")) {
      socketPath = line.slice("Socket: ".length);
    }
    if (line.startsWith("User credential: ")) {
      credentialPath = line.slice("User credential: ".length);
    }
    if (socketPath && credentialPath) started();
  });
  await ready;
  const client = await connectPrivateLocalService({ socketPath, credentialPath });
  try {
    const opened = await rpc(client, "client.runtime.open", {});
    executionOf(opened);
    // Selected Skills are read through the profile's own persisted read authority.
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("runtime did not report its profile");
    await confirmReadConsent(state, workspace, profileId);
    const terminal = terminalNotification(client);
    const admitted = await rpc(client, "client.session.submit", {
      sequenceId: "cli-skill-0",
      payload: { text: "Use the selected guidance." },
      selectionRevision: opened["selectionRevision"],
    });
    expect(admitted["status"]).toBe("admitted");
    expect((await terminal)["status"]).toBe("completed");
  } finally {
    await client.close();
  }
  child.kill("SIGTERM");
  expect(await cli.closed, "CLI shutdown").toEqual({ code: 0, signal: null });
  lines.close();
  expect(requests).toHaveLength(1);
  return requests[0] as ControlObject;
}

it("private runtime CLI sends the selected Skills and no others", async () => {
  const selected = await providerRequest({ skills: ["reader", "helper"] });
  const prompt = skillPrompt(selected);
  expect(prompt).toContain(skillBodies.reader);
  expect(prompt).toContain(skillBodies.helper);
  const messages = JSON.stringify(selected["messages"]);
  expect(messages).not.toContain(skillBodies.unused);
  expect(messages).not.toContain("private metadata");
}, 20_000);

it("private runtime CLI sends no Skill instructions when none are configured", async () => {
  const unconfigured = await providerRequest({});
  const messages = JSON.stringify(unconfigured["messages"] ?? null);
  expect(messages).not.toContain(skillBodies.reader);
  expect(messages).not.toContain(skillBodies.helper);
  expect(messages).not.toContain(skillBodies.unused);
}, 20_000);

it("private runtime CLI Skill selection replaces shared defaults", async () => {
  const replaced = await providerRequest({
    extraArgs: ["--skill", "reader"],
    sharedDefault: true,
  });
  expect(skillPrompt(replaced)).toContain(skillBodies.reader);
  const messages = JSON.stringify(replaced["messages"]);
  expect(messages).not.toContain(skillBodies.helper);
  expect(messages).not.toContain(skillBodies.unused);
}, 20_000);

it("private runtime CLI Skill selection supports none", async () => {
  const none = await providerRequest({ extraArgs: ["--no-skills"], sharedDefault: true });
  const messages = JSON.stringify(none["messages"] ?? null);
  expect(messages).not.toContain(skillBodies.reader);
  expect(messages).not.toContain(skillBodies.helper);
  expect(messages).not.toContain(skillBodies.unused);
}, 20_000);

it("private runtime CLI refuses an invalid Skill ID", async () => {
  const { workspace, state } = cliDirectories();
  const cli = startCli([
    "--state-directory",
    state,
    "--workspace",
    workspace,
    "--skill",
    "../invalid",
  ]);
  let stderr = "";
  cli.child.stdout.resume();
  cli.child.stderr.setEncoding("utf8");
  cli.child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-8192);
  });
  expect(await cli.closed).toEqual({ code: 1, signal: null });
  expect(stderr).toContain("--skill requires a valid Skill ID");
}, 20_000);

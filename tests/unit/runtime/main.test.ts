import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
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

function startCli(args: readonly string[]): CliProcess {
  const child = spawn(process.execPath, ["--experimental-strip-types", mainPath, ...args], {
    cwd: process.cwd(),
    env: process.env,
    stdio: "pipe",
  });
  const closed = new Promise<CliExit>((resolve) => {
    child.once("error", (error) => resolve({ code: null, signal: null, error }));
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  child.stdin.end();
  return { child, closed };
}

async function exitWithin(cli: CliProcess, milliseconds: number): Promise<CliExit | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      cli.closed,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), milliseconds);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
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

function terminalNotification(client: PrivateLocalConnection) {
  let unsubscribe: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  let rejectTerminal!: (error: Error) => void;
  const promise = new Promise<ControlObject>((resolve, reject) => {
    rejectTerminal = reject;
    timer = setTimeout(() => {
      settled = true;
      unsubscribe?.();
      reject(new Error("CLI session did not finish"));
    }, 5_000);
    unsubscribe = client.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification" || envelope.method !== "runtime.session.terminal") {
        return;
      }
      settled = true;
      if (timer) clearTimeout(timer);
      unsubscribe?.();
      resolve(object(envelope.params));
    });
  });
  return {
    promise,
    cancel(): void {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      unsubscribe?.();
      rejectTerminal(new Error("CLI terminal wait cancelled during cleanup"));
    },
  };
}

it("private runtime CLI Skill selection replaces shared defaults and supports none", async () => {
  // The test runner tracks imports, not spawned scripts: this ties the CLI's sources to this test.
  await import("../../../packages/runtime/src/main.ts");
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-cli-skill-"));
  const workspace = join(temporary, "workspace");
  const selectedState = join(temporary, "selected-state");
  const defaultState = join(temporary, "default-state");
  const overrideState = join(temporary, "override-state");
  const noSkillsState = join(temporary, "no-skills-state");
  const invalidState = join(temporary, "invalid-state");
  const sharedSettingsRoot = join(temporary, "shared-settings");
  for (const state of [
    selectedState,
    defaultState,
    overrideState,
    noSkillsState,
    invalidState,
    sharedSettingsRoot,
  ]) {
    mkdirSync(state, { mode: 0o700 });
  }
  const selectedBodies = {
    reader: "Read the approved guide before answering.",
    helper: "Keep the answer concise.",
    unused: "This unselected guidance must remain absent.",
  };
  for (const [id, instructions] of Object.entries(selectedBodies)) {
    const directory = join(workspace, "allowed", id);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(directory, "SKILL.md"),
      `---\nname: ${id}\ndescription: private metadata ${id}\n---\n${instructions}\n`,
    );
  }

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
  server.listen(0, "127.0.0.1");

  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("local provider did not bind a port");
    }
    const providerArgs = [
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
    ];
    const baseArgs = (stateDirectory: string) => [
      "--state-directory",
      stateDirectory,
      "--workspace",
      workspace,
      "--allow-files",
      "allowed",
      ...providerArgs,
    ];
    const settings = new SkillSettingsStore({
      rootDirectory: sharedSettingsRoot,
      workspaceDirectory: workspace,
    });

    const run = async (
      stateDirectory: string,
      skills: readonly string[],
      extraArgs: readonly string[] = [],
    ) => {
      const requestIndex = requests.length;
      const cli = startCli([
        ...baseArgs(stateDirectory),
        "--skills-settings-root-directory",
        sharedSettingsRoot,
        ...extraArgs,
        ...skills.flatMap((id) => ["--skill", id]),
      ]);
      const { child } = cli;
      const lines = createInterface({ input: child.stdout });
      let stderr = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        stderr = (stderr + chunk).slice(-8192);
      });
      let client: PrivateLocalConnection | undefined;
      let terminalWait: ReturnType<typeof terminalNotification> | undefined;
      let requestBody: ControlObject | undefined;
      let failure: unknown;
      let cleanupFailure: unknown;
      try {
        let socketPath = "";
        let credentialPath = "";
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`CLI startup timed out: ${stderr}`)),
            5_000,
          );
          child.once("error", (error) => {
            clearTimeout(timer);
            reject(error);
          });
          child.once("exit", (code) => {
            if (!socketPath || !credentialPath) {
              clearTimeout(timer);
              reject(new Error(`CLI exited before ready (${code}): ${stderr}`));
            }
          });
          lines.on("line", (line) => {
            if (line.startsWith("Socket: ")) {
              socketPath = line.slice("Socket: ".length);
            }
            if (line.startsWith("User credential: ")) {
              credentialPath = line.slice("User credential: ".length);
            }
            if (socketPath && credentialPath) {
              clearTimeout(timer);
              resolve();
            }
          });
        });
        const connectedClient = await connectPrivateLocalService({
          socketPath,
          credentialPath,
        });
        client = connectedClient;
        const opened = await rpc(connectedClient, "client.runtime.open", {});
        executionOf(opened);
        // Selected Skills are read through the profile's own persisted read authority.
        const profileId = object(opened["profile"])["id"];
        if (typeof profileId !== "string") throw new Error("runtime did not report its profile");
        await confirmReadConsent(stateDirectory, workspace, profileId);
        terminalWait = terminalNotification(connectedClient);
        void terminalWait.promise.catch(() => undefined);
        const admitted = await rpc(connectedClient, "client.session.submit", {
          sequenceId: `cli-skill-${requestIndex}`,
          payload: { text: "Use the selected guidance." },
          selectionRevision: opened["selectionRevision"],
        });
        expect(admitted["status"]).toBe("admitted");
        expect((await terminalWait.promise)["status"]).toBe("completed");
        requestBody = requests[requestIndex];
        if (!requestBody) throw new Error("local provider did not receive the CLI request");
      } catch (error) {
        failure = error;
      } finally {
        terminalWait?.cancel();
        if (client) {
          try {
            await client.close();
          } catch (error) {
            cleanupFailure = error;
          }
        }
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGTERM");
        }
        let exit = await exitWithin(cli, 4_000);
        if (exit === null) {
          child.kill("SIGKILL");
          exit = await exitWithin(cli, 1_000);
        }
        if (exit === null) {
          cleanupFailure ??= new Error("CLI process did not close after SIGKILL");
        } else if (exit.error) {
          cleanupFailure ??= exit.error;
        } else if (exit.signal !== null || exit.code !== 0) {
          cleanupFailure ??= new Error("CLI process did not shut down cleanly");
        }
        lines.close();
      }
      if (failure && cleanupFailure) {
        throw new AggregateError([failure, cleanupFailure], "CLI behavior and cleanup both failed");
      }
      if (failure) throw failure;
      if (cleanupFailure) throw cleanupFailure;
      if (!requestBody) throw new Error("local provider request was not captured");
      return requestBody;
    };

    const selected = await run(selectedState, ["reader", "helper"]);
    const selectedPrompt = skillPrompt(selected);
    expect(selectedPrompt).toContain(selectedBodies.reader);
    expect(selectedPrompt).toContain(selectedBodies.helper);
    const selectedMessages = JSON.stringify(selected["messages"]);
    expect(selectedMessages).not.toContain(selectedBodies.unused);
    expect(selectedMessages).not.toContain("private metadata");

    const unconfiguredDefault = await run(defaultState, []);
    const unconfiguredMessages = JSON.stringify(unconfiguredDefault["messages"] ?? null);
    expect(unconfiguredMessages).not.toContain(selectedBodies.reader);
    expect(unconfiguredMessages).not.toContain(selectedBodies.helper);
    expect(unconfiguredMessages).not.toContain(selectedBodies.unused);

    expect(
      settings.update("global", canonicalSkillProjectIdentity(workspace), 0, {
        selectedSkillIds: ["unused"],
      }),
    ).toMatchObject({ status: "updated", snapshot: { revision: 1 } });
    const explicitReplacement = await run(overrideState, [], ["--skill", "reader"]);
    const replacementPrompt = skillPrompt(explicitReplacement);
    expect(replacementPrompt).toContain(selectedBodies.reader);
    const replacementMessages = JSON.stringify(explicitReplacement["messages"]);
    expect(replacementMessages).not.toContain(selectedBodies.helper);
    expect(replacementMessages).not.toContain(selectedBodies.unused);

    const explicitNone = await run(noSkillsState, [], ["--no-skills"]);
    const explicitNoneMessages = JSON.stringify(explicitNone["messages"] ?? null);
    expect(explicitNoneMessages).not.toContain(selectedBodies.reader);
    expect(explicitNoneMessages).not.toContain(selectedBodies.helper);
    expect(explicitNoneMessages).not.toContain(selectedBodies.unused);

    const invalidCli = startCli([
      "--state-directory",
      invalidState,
      "--workspace",
      workspace,
      "--skill",
      "../invalid",
    ]);
    const invalid = invalidCli.child;
    let invalidStderr = "";
    invalid.stdout.resume();
    invalid.stderr.setEncoding("utf8");
    invalid.stderr.on("data", (chunk) => {
      invalidStderr = (invalidStderr + chunk).slice(-8192);
    });
    let invalidExit = await exitWithin(invalidCli, 5_000);
    if (invalidExit === null) {
      invalid.kill("SIGTERM");
      invalidExit = await exitWithin(invalidCli, 1_000);
      if (invalidExit === null) {
        invalid.kill("SIGKILL");
        invalidExit = await exitWithin(invalidCli, 1_000);
      }
      if (invalidExit === null) {
        throw new Error("invalid Skill CLI process did not close after SIGKILL");
      }
      throw new Error("invalid Skill CLI invocation exceeded its exit deadline");
    }
    if (invalidExit.error) throw invalidExit.error;
    expect(invalidExit).toMatchObject({ code: 1, signal: null });
    expect(invalidStderr).toContain("--skill requires a valid Skill ID");
    expect(requests).toHaveLength(4);
  } finally {
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);

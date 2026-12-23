import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createSync } from "tar";
import { expect, it } from "vitest";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../packages/runtime/src/service/application.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { confirmReadConsent } from "../../../tests/fixtures/private-read-consent.ts";
import { reply, scratch } from "./app-helpers.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const ORIGIN = "local:sypi-codemode";

/** The package as the installer reads it: the built bundles and the manifests (run `pnpm run build` first). */
function pack(root: string): string {
  for (const file of ["dist/main.js", "dist/worker.js", "plugin-manifest.json"])
    if (!existsSync(join(packageRoot, file)))
      throw new Error(`${file} is missing: run \`pnpm run build\` in plugins/codemode`);
  const artifact = join(root, "codemode.tgz");
  createSync({ cwd: packageRoot, file: artifact, gzip: true, portable: true }, [
    "package.json",
    "sypi-plugin.json",
    "plugin-manifest.json",
    "README.md",
    "dist/main.js",
    "dist/worker.js",
  ]);
  return artifact;
}

const PROGRAMS: Record<string, string> = {
  "Run nested": `
    const seen = await tools.read({ path: "a.txt" });
    let asked = null;
    try { await tools.command({ executable: ${JSON.stringify(process.execPath)}, argv: ["-e", "require('node:fs').writeFileSync('made.txt', 'x')"], cwd: ".", why: "test" }); } catch (e) { asked = e.status; }
    return { read: JSON.stringify(seen).includes("hello nested"), asked };`,
  "Run recursion": `return await tools.codemode__run({ code: "return 1" })`,
  "Run forever": `try { await tools.command({ executable: ${JSON.stringify(process.execPath)}, argv: ["-e", "0"], cwd: ".", why: "test" }); } catch {}
    while (true) {}`,
};

it("runs a program whose nested calls are approved like direct ones, hides its own tool, and stops with the run", async () => {
  const root = scratch("app");
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  writeFileSync(join(workspaceDirectory, "a.txt"), "hello nested\n");
  const selected = { origin: ORIGIN, packageId: "codemode", contributionId: "run" };
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "code-profile",
        displayName: "Code",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
          pluginConfiguration: {
            local: { hostSelections: { loop: { kind: "core" }, tools: [selected] } },
          },
        },
      },
      [],
    ),
  ).toEqual([]);
  await confirmReadConsent(stateDirectory, workspaceDirectory, "code-profile");
  const artifact = pack(root);
  const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
  const requests: {
    messages: { content: unknown }[];
    tools: { name: string }[];
    system?: unknown;
  }[] = [];
  const consents: string[] = [];
  const commandApprovals: string[] = [];
  let app: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  let serial = 0;
  try {
    app = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      grants: [{ id: "read", directory: ".", operations: ["read" as const] }],
      commandPolicy: {
        grants: [{ id: "node", executable: realpathSync(process.execPath), directory: "." }],
      },
      provider: {
        kind: "messages",
        label: "Fixture",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "fixture", apiKey: "synthetic", model: "fixture" },
        maxOutputTokens: 512,
        fetcher: async (_url: unknown, init?: RequestInit) => {
          const body = JSON.parse(init?.body as string) as (typeof requests)[number];
          requests.push(body);
          const latest = body.messages.at(-1)?.content;
          const run = body.tools.find((tool) => tool.name.endsWith("codemode__run"));
          const asked = Object.keys(PROGRAMS).find(
            (key) => typeof latest === "string" && latest.startsWith(key),
          );
          if (run && asked)
            return reply({
              type: "tool_use",
              id: "call_run",
              name: run.name,
              input: { code: PROGRAMS[asked] },
            });
          return reply({ type: "text", text: "Done" });
        },
      },
    });
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "codemode-user",
    });
    const active = connection;
    const rpc = async (method: string, params: Parameters<typeof encodeRpcRequest>[2]) => {
      const response = parseRpcEnvelope(
        await active.sendFrame(encodeRpcRequest(method, `rpc-${++serial}`, params)),
      );
      if (response.kind !== "response" || !("result" in response))
        throw new Error(JSON.stringify(response));
      return response.result as Record<string, unknown>;
    };
    await rpc("client.runtime.open", {});
    const peer = createPluginClient(connection, portableContributionMode);
    const review = await peer.reviewPlugin(artifact, digest);
    // Install review shows the two capabilities the package asks for.
    expect(review.binding.manifest.requestedCapabilities).toEqual(["tool.catalog", "tool.nested"]);
    expect((await peer.approvePlugin(review.reviewId)).packages[0]).toMatchObject({
      state: "active",
    });

    const approver = createRemoteProfilePeer(connection);
    const stopConsent = approver.onPluginApproval((approval) => {
      consents.push(approval.operation);
      void approver.decidePluginApproval(approval, "allow-once");
    });
    // The person denies every command the program's nested calls ask to run.
    let denied: (() => void) | undefined;
    const stopFrames = active.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (
        envelope.kind !== "notification" ||
        envelope.method !== "runtime.command.approval.pending"
      )
        return;
      const approval = envelope.params as Record<string, unknown>;
      commandApprovals.push(JSON.stringify(approval["call"] ?? approval));
      const target = {
        approvalId: approval["approvalId"],
        callId: approval["callId"],
        execution: approval["execution"],
        binding: (approval["bindings"] as Record<string, unknown>)["decision"],
      };
      void approver.decideCommandApproval(target as never, "deny").then(() => denied?.());
    });
    const turn = async (text: string) => {
      const finished = new Promise<unknown>((done) => {
        const stop = active.onFrame((frame) => {
          const envelope = parseRpcEnvelope(frame);
          if (envelope.kind === "notification" && envelope.method === "runtime.session.terminal") {
            stop();
            done(envelope.params);
          }
        });
      });
      const reopened = await rpc("client.runtime.open", {});
      await rpc("client.session.submit", {
        sequenceId: `turn-${++serial}`,
        selectionRevision: reopened["selectionRevision"] as string,
        payload: { text },
      });
      return finished;
    };
    /** The program's result as the model received it in the latest request. */
    const received = () => {
      const blocks = (requests.at(-1)?.messages ?? [])
        .flatMap((message) =>
          Array.isArray(message.content)
            ? (message.content as { type: string; content: unknown }[])
            : [],
        )
        .filter((block) => block.type === "tool_result");
      const content = blocks.at(-1)?.content;
      const text =
        typeof content === "string"
          ? content
          : (content as { text: string }[]).map((block) => block.text).join("");
      const output = (
        JSON.parse(text) as {
          value: {
            ok: boolean;
            result: string;
            diagnostics: { kind: string }[];
            calls: { tool: string; status: string }[];
          };
        }
      ).value;
      return {
        ...output,
        data: output.result === "" ? undefined : (JSON.parse(output.result) as unknown),
      };
    };

    // The model sees the instructions, with a catalog that lists the run's tools but not the package's own.
    await turn("Run nested");
    const first = JSON.stringify(requests[0]);
    expect(first).toContain("Code mode:");
    expect(first).toContain("tools.read(input:");
    expect(first).not.toContain("tools.codemode__run(");
    // The program read through the usual read path, and the command it asked for was denied by the person: nothing ran.
    expect(received()).toMatchObject({
      ok: true,
      data: { read: true, asked: "denied" },
      calls: [
        { tool: "read", status: "completed" },
        { tool: "command", status: "denied" },
      ],
    });
    expect(commandApprovals.length).toBeGreaterThan(0);
    expect(existsSync(join(workspaceDirectory, "made.txt"))).toBe(false);
    expect(consents.length).toBeGreaterThan(0);

    // A program cannot call the tool that runs it.
    await turn("Run recursion");
    expect(received()).toMatchObject({
      ok: false,
      diagnostics: [{ kind: "unknown-tool" }],
      calls: [],
    });

    // Stop reaches a program stuck in a loop, and the run ends instead of waiting for its time limit.
    const looping = new Promise<void>((done) => (denied = done));
    const stopped = turn("Run forever");
    await looping;
    const stop = (await rpc("client.runtime.open", {}))["activeStop"] as Record<string, unknown>;
    const { status: _status, ...target } = stop;
    await rpc("client.session.stop", target as never);
    // Past its own time limit the run would end as completed, with the limit reported to the model.
    expect(await stopped).toMatchObject({ status: "stopped" });
    stopConsent();
    stopFrames();
  } finally {
    await connection?.close();
    await app?.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);

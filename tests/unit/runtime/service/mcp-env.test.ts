import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { executionFrom } from "../../../helpers/service-provider-rpc.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

/** Records the environment it was started with, then becomes the MCP fixture server. */
const WRAPPER = `import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [node, , record, fixture, ...rest] = process.argv;
appendFileSync(record, (process.env.MCP_TOKEN ?? "unset") + "|" + Object.keys(process.env).sort().join(",") + "\\n");
process.argv = [node, fixture, ...rest];
await import(pathToFileURL(fixture).href);
`;

const files = (directory: string): string[] =>
  readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

it("a stdio MCP server is started with its stored secret environment, which never enters the settings or the listing", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-env-"));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const record = join(workspaceDirectory, "environment.txt");
  const wrapper = join(workspaceDirectory, "wrapper.mjs");
  writeFileSync(wrapper, WRAPPER);
  const fixture = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    commandPolicy: {
      grants: [{ id: "node", executable: realpathSync(process.execPath), directory: "." }],
      limits: { deadlineMs: 8000 },
    },
    provider: {
      label: "Synthetic",
      credentialReference: "credential",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "synthetic-key", model: "model" },
      fetcher: () => Promise.reject(new Error("MCP settings must not request a provider")),
    },
  });
  const user = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  let sequence = 0;
  const rpc = async (method: string, params: ControlObject) => {
    const reply = parseRpcEnvelope(
      await user.sendFrame(encodeRpcRequest(method, `env-${++sequence}`, params)),
    );
    if (reply.kind !== "response" || "error" in reply) throw new Error(`refused: ${method}`);
    return reply.result as ControlObject;
  };
  const decisions: Promise<unknown>[] = [];
  const unsubscribe = user.onFrame((frame) => {
    const notice = parseRpcEnvelope(frame);
    if (notice.kind !== "notification" || notice.method !== "runtime.command.approval.pending")
      return;
    const value = notice.params as ControlObject;
    decisions.push(
      rpc("client.command.approval.decide", {
        target: {
          approvalId: value["approvalId"],
          callId: value["callId"],
          execution: value["execution"],
          binding: (value["bindings"] as ControlObject)["decision"],
        },
        decision: "allow-once",
      }),
    );
  });
  try {
    const peer = createRemoteProfilePeer(user);
    const profileId = executionFrom(await rpc("client.runtime.open", {}))["profileId"] as string;
    const server = (env: readonly string[]) => ({
      id: "keyed",
      name: "Keyed",
      enabled: true,
      transport: {
        kind: "stdio" as const,
        command: realpathSync(process.execPath),
        argv: [wrapper, record, fixture, "2025-11-25", join(workspaceDirectory, "starts.txt")],
        env,
      },
    });
    expect(await peer.setMcpSettings(profileId, "profile", 0, server(["MCP_TOKEN"]))).toEqual({
      status: "updated",
      revision: 1,
    });
    expect(
      (await peer.getMcpSettings(profileId)).servers["keyed"]?.definition.transport,
    ).toMatchObject({ env: ["MCP_TOKEN"] });
    // Only declared names take a value, and a bad name is refused outright.
    await expect(peer.setMcpEnvValue(profileId, "keyed", "OTHER", "x")).rejects.toThrow(Error);
    await expect(
      peer.setMcpSettings(profileId, "profile", 1, server(["bad name"])),
    ).rejects.toThrow(Error);
    expect(await peer.getMcpEnvStatus(profileId, "keyed", "MCP_TOKEN")).toBe(false);
    await peer.setMcpEnvValue(profileId, "keyed", "MCP_TOKEN", "s3cr3t-value");
    expect(await peer.getMcpEnvStatus(profileId, "keyed", "MCP_TOKEN")).toBe(true);

    // The value lives only in the private credential store, like every other secret.
    const holding = files(stateDirectory).filter((file) =>
      readFileSync(file).includes("s3cr3t-value"),
    );
    expect(holding.map((file) => file.slice(stateDirectory.length))).toEqual([
      "/mcp/auth/auth.json",
    ]);

    expect(await peer.connectMcpServer(profileId, "keyed")).toMatchObject([
      { status: "connected" },
    ]);
    const [line] = readFileSync(record, "utf8").trim().split("\n");
    expect(line?.startsWith("s3cr3t-value|")).toBe(true);

    await peer.clearMcpEnvValue(profileId, "keyed", "MCP_TOKEN");
    expect(await peer.getMcpEnvStatus(profileId, "keyed", "MCP_TOKEN")).toBe(false);

    // Removing the server takes its stored values with it.
    await peer.setMcpEnvValue(profileId, "keyed", "MCP_TOKEN", "again");
    await peer.clearMcpSettings(profileId, "profile", 1, "keyed");
    await peer.setMcpSettings(profileId, "profile", 2, server(["MCP_TOKEN"]));
    expect(await peer.getMcpEnvStatus(profileId, "keyed", "MCP_TOKEN")).toBe(false);
    await Promise.all(decisions);
  } finally {
    unsubscribe();
    await user.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

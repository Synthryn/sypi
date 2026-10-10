import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import { startPrivateRuntimeApplication, type PrivateRuntimeProvider } from "./application.ts";

let sequence = 0;
const rpc = async (
  client: PrivateLocalConnection,
  method: string,
  params: Record<string, string>,
) =>
  parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `catalogue-${++sequence}`, params)),
  );
const response = (id: string) =>
  new Response(JSON.stringify({ object: "list", data: [{ object: "model", id }] }));

async function fixture(fetcher: typeof fetch) {
  const directory = mkdtempSync(join(tmpdir(), "sypi-model-catalogue-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const provider: PrivateRuntimeProvider = {
    label: "Configured account",
    credentialReference: "account-a",
    modelReference: "binding-a",
    fetcher,
    selection: { accountId: "account-a", apiKey: "dummy-account-a-key", model: "configured-model" },
  };
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider,
    additionalProviders: [
      {
        ...provider,
        credentialReference: "account-b",
        modelReference: "binding-b",
        selection: { ...provider.selection, accountId: "account-b", apiKey: "dummy-account-b-key" },
      },
      {
        ...provider,
        kind: "xai-responses",
        credentialReference: "alternate",
        modelReference: "alternate",
        selection: { ...provider.selection, service: "xai" },
      },
    ],
  });
  const clients: PrivateLocalConnection[] = [];
  async function connect(principal: "user" | "model" | "plugin") {
    const client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths[principal],
    });
    clients.push(client);
    return client;
  }
  return {
    application,
    connect,
    async close() {
      for (const client of clients) await client.close();
      await application.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

it("allows explicit user catalogue reads but denies model plugin and unconfigured destinations", async () => {
  let calls = 0;
  const setup = await fixture(async () => {
    calls++;
    return response("provider-reported-id");
  });
  try {
    const user = await setup.connect("user");
    const peer = createRemoteProfilePeer(user);
    await peer.openWorkspace();
    expect(calls).toBe(0);
    const pair = { credentialReference: "account-a", modelReference: "binding-a" };
    for (const principal of ["model", "plugin"] as const) {
      const denied = await rpc(await setup.connect(principal), "client.provider.models.list", pair);
      expect(denied.kind === "response" && "error" in denied && denied.error.code).toBe(-32001);
    }
    expect(await peer.listReportedModels?.("missing", "binding-a")).toEqual({
      credentialReference: "missing",
      modelReference: "binding-a",
      status: "unavailable",
    });
    expect(await peer.listReportedModels?.("alternate", "alternate")).toEqual({
      credentialReference: "alternate",
      modelReference: "alternate",
      status: "unavailable",
    });
    expect(calls).toBe(0);
    expect(await peer.listReportedModels?.("account-a", "binding-a")).toEqual({
      ...pair,
      status: "reported",
      modelIds: ["provider-reported-id"],
      capabilities: "unknown",
    });
    expect(calls).toBe(1);
  } finally {
    await setup.close();
  }
});

it("keeps account identity captured while the profile draft changes without implicit requests", async () => {
  let finish: ((value: Response) => void) | undefined;
  let entered: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const requests: string[] = [];
  const setup = await fixture((_url, options) => {
    requests.push(new Headers(options?.headers).get("authorization") ?? "");
    entered?.();
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  });
  try {
    const peer = createRemoteProfilePeer(await setup.connect("user"));
    const workspace = await peer.openWorkspace();
    const pending = peer.listReportedModels?.("account-a", "binding-a");
    await started;
    const control = createRemoteProfilePeer(await setup.connect("user"));
    await control.loadDraft(workspace.runtime.profile.id);
    await control.selectProviderBinding(workspace.runtime.profile.id, "account-b", "binding-b");
    await control.selectProfile(workspace.runtime.profile.id);
    expect(requests).toEqual(["Bearer dummy-account-a-key"]);
    finish?.(response("account-a-reported"));
    expect(await pending).toEqual({
      credentialReference: "account-a",
      modelReference: "binding-a",
      status: "reported",
      modelIds: ["account-a-reported"],
      capabilities: "unknown",
    });
    expect(
      (await control.loadDraft(workspace.runtime.profile.id)).sections.authReferences.values[
        "credentialReference"
      ],
    ).toBe("account-b");
  } finally {
    await setup.close();
  }
});

it("drains stalled catalogue work by aborting before awaiting dispatches", async () => {
  let entered: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let signal: AbortSignal | null | undefined;
  const setup = await fixture((_url, options) => {
    signal = options?.signal;
    entered?.();
    return new Promise<Response>(() => undefined);
  });
  try {
    const peer = createRemoteProfilePeer(await setup.connect("user"));
    const pending = peer.listReportedModels?.("account-a", "binding-a");
    await started;
    await setup.application.waitForActiveDispatches();
    expect(signal?.aborted).toBe(true);
    expect(await pending).toEqual({
      credentialReference: "account-a",
      modelReference: "binding-a",
      status: "unavailable",
    });
    await expect(peer.listReportedModels?.("account-a", "binding-a")).rejects.toThrow(
      "runtime is draining admitted work",
    );
  } finally {
    await setup.close();
  }
});

it("close aborts stalled catalogue requests without publishing a late success", async () => {
  let entered: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let finish: ((value: Response) => void) | undefined;
  let signal: AbortSignal | null | undefined;
  const setup = await fixture((_url, options) => {
    signal = options?.signal;
    entered?.();
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  });
  try {
    const peer = createRemoteProfilePeer(await setup.connect("user"));
    const pending = peer.listReportedModels?.("account-a", "binding-a").then(
      (value) => value.status,
      () => "disconnected",
    );
    await started;
    await setup.application.close();
    expect(signal?.aborted).toBe(true);
    finish?.(response("late-model"));
    expect(await pending).not.toBe("reported");
  } finally {
    await setup.close();
  }
});

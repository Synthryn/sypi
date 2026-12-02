import { mkdtempSync, mkdirSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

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

async function fixture(fetcher: typeof fetch, family?: "messages" | "generate-content") {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-model-catalogue-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const baseProvider = {
    label: "Configured account",
    credentialReference: "account-a",
    modelReference: "binding-a",
    fetcher,
    selection: { accountId: "account-a", apiKey: "dummy-account-a-key", model: "configured-model" },
  };
  const provider = (
    family === undefined ? baseProvider : { ...baseProvider, kind: family, maxOutputTokens: 64 }
  ) satisfies PrivateRuntimeProvider;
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
      {
        ...provider,
        kind: "meta-responses",
        credentialReference: "meta",
        modelReference: "meta",
        selection: { ...provider.selection, service: "meta" },
      },
      {
        ...provider,
        kind: "azure-responses",
        credentialReference: "azure",
        modelReference: "azure",
        selection: {
          ...provider.selection,
          service: "azure",
          azureResourceHost: "catalogue.openai.azure.com",
        },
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

it("explicit native catalogue reads preserve user-only binding and close behavior", async () => {
  for (const family of ["messages", "generate-content"] as const) {
    let calls = 0;
    let empty = false;
    let entered: (() => void) | undefined;
    const laterPage = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let finish: ((value: Response) => void) | undefined;
    let signal: AbortSignal | null | undefined;
    const headers: string[] = [];
    const firstId = family === "messages" ? "native-a" : "models/native-a";
    const page = (last: boolean) =>
      new Response(
        JSON.stringify(
          family === "messages"
            ? {
                data: [{ type: "model", id: last ? "native-b" : firstId }],
                has_more: !last,
                last_id: last ? "native-b" : firstId,
              }
            : {
                models: [{ name: last ? "models/native-b" : firstId }],
                ...(last ? {} : { nextPageToken: "next" }),
              },
        ),
      );
    const setup = await fixture((_url, options) => {
      calls++;
      headers.push(
        new Headers(options?.headers).get(family === "messages" ? "x-api-key" : "x-goog-api-key") ??
          "",
      );
      signal = options?.signal;
      if (empty)
        return Promise.resolve(
          new Response(
            JSON.stringify(
              family === "messages" ? { data: [], has_more: false, last_id: null } : {},
            ),
          ),
        );
      if (calls === 1) return Promise.resolve(page(false));
      entered?.();
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    }, family);
    try {
      const peer = createRemoteProfilePeer(await setup.connect("user"));
      const workspace = await peer.openWorkspace();
      const pair = { credentialReference: "account-a", modelReference: "binding-a" };
      for (const principal of ["model", "plugin"] as const) {
        const denied = await rpc(
          await setup.connect(principal),
          "client.provider.models.list",
          pair,
        );
        expect(denied.kind === "response" && "error" in denied && denied.error.code).toBe(-32001);
      }
      for (const [account, model] of [
        ["missing", "binding-a"],
        ["account-a", "binding-b"],
        ["alternate", "alternate"],
        ["meta", "meta"],
        ["azure", "azure"],
      ] as const)
        expect((await peer.listReportedModels?.(account, model))?.status).toBe("unavailable");
      expect(calls).toBe(0);
      const pending = peer.listReportedModels?.("account-a", "binding-a");
      await laterPage;
      const control = createRemoteProfilePeer(await setup.connect("user"));
      await control.loadDraft(workspace.runtime.profile.id);
      await control.selectProviderBinding(workspace.runtime.profile.id, "account-b", "binding-b");
      await control.selectProfile(workspace.runtime.profile.id);
      expect(headers).toEqual(["dummy-account-a-key", "dummy-account-a-key"]);
      finish?.(page(true));
      expect(await pending).toEqual({
        ...pair,
        status: "reported",
        modelIds: [firstId, family === "messages" ? "native-b" : "models/native-b"],
        capabilities: "unknown",
      });
      expect(calls).toBe(2);
      empty = true;
      expect(await peer.listReportedModels?.("account-a", "binding-a")).toEqual({
        ...pair,
        status: "reported",
        modelIds: [],
        capabilities: "unknown",
      });
      expect(calls).toBe(3);
      empty = false;
      // A fresh read reaches its later page before close/drain, rather than testing only initial fetch.
      calls = 0;
      let stalled: (() => void) | undefined;
      const stalledPage = new Promise<void>((resolve) => {
        stalled = resolve;
      });
      entered = stalled;
      const closing = peer.listReportedModels?.("account-a", "binding-a").then(
        (value) => value.status,
        () => "disconnected",
      );
      await stalledPage;
      if (family === "messages") await setup.application.waitForActiveDispatches();
      else await setup.application.close();
      expect(signal?.aborted).toBe(true);
      finish?.(page(true));
      expect(await closing).not.toBe("reported");
      expect(calls).toBe(2);
    } finally {
      await setup.close();
    }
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

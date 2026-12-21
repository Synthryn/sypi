import { confirmReadConsent } from "../../../fixtures/private-read-consent.ts";
import { withoutRequestContext } from "../../../helpers/request-context.ts";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type * as fsPromises from "node:fs/promises";
import type * as commandReview from "../../../../packages/runtime/src/commands/command-review.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { parsePrivateSavedSidebarRead } from "../../../../packages/runtime/src/profiles/drafts/saved-sidebar.ts";
import {
  PrivateProfileCatalog,
  openPrivateProfileCatalog,
  openPrivateProfileStore,
} from "../../../../packages/runtime/src/profiles/private-store.ts";
import {
  REMOVE,
  type ProfileDefinition,
  type ProfileEntry,
  type ResolutionInput,
  type SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import * as journalModule from "../../../../packages/runtime/src/storage/journal.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { openSessionViewStore } from "../../../../packages/runtime/src/storage/session-views.ts";
import type {
  ManagedFileOwnerPort,
  ManagedFileUserPolicy,
} from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import type { FileToolDescriptions } from "../../../../packages/runtime/src/context/tool-descriptions.ts";
import { captureProviderRequestContext } from "../../../../packages/runtime/src/context/request-context.ts";
import { appendAdmittedUserMessage } from "../../../../packages/runtime/src/context/request-conversation.ts";
import { ProviderRequestContextError } from "../../../../packages/runtime/src/context/request-records.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import * as localService from "../../../../packages/runtime/src/service/local-service.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

const fileGrantStatBarrier = vi.hoisted(() => ({
  path: undefined as string | undefined,
  started: undefined as (() => void) | undefined,
  gate: undefined as Promise<void> | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>();
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      if (args[0] === fileGrantStatBarrier.path) {
        fileGrantStatBarrier.path = undefined;
        fileGrantStatBarrier.started?.();
        await fileGrantStatBarrier.gate;
      }
      return actual.lstat(...args);
    },
  };
});

vi.mock("../../../../packages/runtime/src/commands/command-review.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof commandReview>();
  return {
    ...actual,
    approvalDisplayAction: (...args: Parameters<typeof actual.approvalDisplayAction>) => {
      const projected = actual.approvalDisplayAction(...args);
      if (!args[0].argv.includes("secret-argv-sentinel")) return projected;
      return {
        ...projected,
        environment: [{ key: "FIXTURE_VALUE", value: "secret-env-sentinel" }],
      };
    },
  };
});

const filePath = "allowed/notes.txt";
const before = "before\n";
const after = "after\n";
const progress = "Checking the selected file.";
const finalText = "Updated the approved file.";
const maxOutputTokens = 41;

it("command exposure follows admitted configured or persistent authority and still requires consent", async () => {
  for (const authority of ["none", "policy", "persistent"] as const) {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-command-exposure-"));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    const requests: CapturedRequest[] = [];
    let requestCommand = false;
    const provider = createProvider(
      "responses",
      async (input, init) => {
        requests.push(captureRequest(input, init));
        if (requestCommand) {
          requestCommand = false;
          const call = {
            type: "function_call",
            id: "unmatched-item",
            call_id: "unmatched-command",
            name: "command",
            arguments: JSON.stringify({
              executable: realpathSync(process.execPath),
              argv: ["--version", "secret-argv-sentinel"],
              cwd: ".",
              why: "Check the runtime version.",
            }),
          };
          return response(
            responsesCall("command-request", 0, call) + responsesDone("command-request", [call]),
          );
        }
        return response(providerEvents("responses", "final").join(""));
      },
      {},
    );
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      ...(authority === "policy" ? { commandPolicy: { grants: [] } } : {}),
    });
    const client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const notifications = notificationReader(client);
    const observer = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const observerNotifications = notificationReader(observer);
    const untrusted = await Promise.all(
      (["model", "plugin"] as const).map((principal) =>
        connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths[principal],
        }),
      ),
    );
    const untrustedSettlements: unknown[] = [];
    const detachUntrusted = untrusted.map((connection) =>
      connection.onFrame((frame) => {
        const envelope = parseRpcEnvelope(frame);
        if (
          envelope.kind === "notification" &&
          envelope.method === "runtime.command.approval.resolved"
        )
          untrustedSettlements.push(envelope);
      }),
    );
    const peer = createRemoteProfilePeer(client);
    try {
      const opened = object(result(await rpc(client, "client.runtime.open", {})));
      const profileId = object(opened["profile"])["id"] as string;
      if (authority === "persistent") {
        const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
        try {
          const service = createGrantService({
            store: journal.grants,
            workspaceId: realpathSync(workspaceDirectory),
            notify: () => {},
          });
          const target = { fixture: "command-authority" };
          const displayed = await service.offers({
            approvalId: "seed-command",
            target,
            execution: { profileId, runId: "seed", generation: "1", configRevision: "seed" },
            selectors: [
              {
                family: "command",
                mode: "exact",
                executable: realpathSync(process.execPath),
                cwd: { kind: "exact", path: "." },
                argv: ["--help"],
                environmentDigest: "sha256:" + "0".repeat(64),
              },
            ],
          });
          await service.decide(
            "seed-command",
            target,
            {
              decision: "always-workspace",
              offerId: displayed.defaultOfferId,
              expectedEpoch: displayed.epoch,
              revision: displayed.revision,
              highRiskConfirmed: true,
            },
            () => true,
          );
        } finally {
          await journal.close();
        }
      }
      const submit = async (id: string, exposed: boolean) => {
        const start = requests.length;
        let offered = false;
        const settlements: unknown[] = [];
        const expectedSettlements: unknown[] = [];
        let displayedAction: ControlObject | undefined;
        requestCommand = exposed;
        const terminal = notifications.wait("runtime.session.terminal");
        const submission = rpc(client, "client.session.submit", {
          sequenceId: id,
          payload: { text: "Check authority." },
          selectionRevision: opened["selectionRevision"],
        });
        if (exposed) {
          const approval = object(
            (await notifications.wait("runtime.command.approval.pending")).params,
          );
          displayedAction = object(approval["action"]);
          const target = {
            approvalId: approval["approvalId"],
            callId: approval["callId"],
            execution: approval["execution"],
            binding: object(approval["bindings"])["decision"],
          };
          const offers = object(
            result(await rpc(client, "client.command.approval.offers.get", { target })),
          );
          offered = Array.isArray(offers["offers"]) && offers["offers"].length >= 2;
          const observedSettlement = observerNotifications.wait(
            "runtime.command.approval.resolved",
          );
          await rpc(observer, "client.command.approval.decide", {
            target,
            decision: "deny",
            offerId: offers["defaultOfferId"],
            expectedEpoch: offers["epoch"],
            revision: offers["revision"],
            highRiskConfirmed: false,
          });
          settlements.push(
            (await observedSettlement).params,
            (await notifications.wait("runtime.command.approval.resolved")).params,
          );
          expectedSettlements.push(
            { approval: target, decision: "denied" },
            { approval: target, decision: "denied" },
          );
        }
        await terminal;
        expect(displayedAction?.["argv"]).toEqual(
          exposed ? ["--version", "secret-argv-sentinel"] : undefined,
        );
        expect(displayedAction?.["environment"]).toEqual(
          exposed ? [{ key: "FIXTURE_VALUE", value: "secret-env-sentinel" }] : undefined,
        );
        expect(settlements).toEqual(expectedSettlements);
        expect(JSON.stringify(settlements)).not.toContain("secret-argv-sentinel");
        expect(JSON.stringify(settlements)).not.toContain("secret-env-sentinel");
        expect(untrustedSettlements).toEqual([]);
        expect(result(await submission)).toMatchObject({ status: "admitted" });
        const tools = requests[start]?.body["tools"] as ControlObject[];
        expect(tools.some((tool) => tool["name"] === "command")).toBe(exposed);
        expect(offered).toBe(exposed);
        const denied = exposed
          ? capturedFileToolResult(requests.slice(start), "unmatched-command")
          : undefined;
        expect(denied).toEqual(exposed ? { status: "denied", reason: "approval" } : undefined);
      };
      await submit(`authority-${authority}`, authority !== "none");
      if (authority === "persistent") {
        const listed = await peer.listProfileGrants(profileId);
        const grant = listed.grants.find((item) => item.selector.family === "command");
        if (!grant) throw new Error("persistent command grant missing");
        await peer.revokeProfileGrant(listed, grant);
        await submit("authority-revoked", false);
      }
    } finally {
      notifications.close();
      observerNotifications.close();
      detachUntrusted.forEach((detach) => detach());
      await Promise.all([observer, ...untrusted].map((connection) => connection.close()));
      await client.close();
      await application.close();
      rmSync(temporary, { recursive: true, force: true });
    }
  }
}, 20_000);
it("command mode persistence remains bound to the requested profile during a switch", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-command-mode-owner-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  let releaseMode!: () => void;
  const modeGate = new Promise<void>((resolve) => (releaseMode = resolve));
  let signalMode!: () => void;
  const modeCommitted = new Promise<void>((resolve) => (signalMode = resolve));
  const originalOpenJournal = journalModule.openJournal;
  const journalSpy = vi.spyOn(journalModule, "openJournal").mockImplementation(async (path) => {
    const journal = await originalOpenJournal(path);
    return {
      ...journal,
      grants: {
        ...journal.grants,
        setMode: async (profileId, mode) => {
          await journal.grants.setMode(profileId, mode);
          signalMode();
          await modeGate;
        },
      },
    };
  });
  let application: PrivateRuntimeApplication | undefined;
  const clients: PrivateLocalConnection[] = [];
  let pending: Promise<RpcEnvelope> | undefined;
  try {
    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    const user = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    clients.push(user);
    const control = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    clients.push(control);
    const opened = object(result(await rpc(user, "client.runtime.open", {})));
    const profileA = object(opened["profile"])["id"];
    const created = object(
      object(result(await rpc(user, "client.profile.create", { displayName: "Other profile" })))[
        "result"
      ],
    );
    expect(created["status"]).toBe("created");
    const profileB = object(created["profile"])["id"];
    if (typeof profileA !== "string" || typeof profileB !== "string")
      throw new Error("profile identities unavailable");
    pending = rpc(user, "client.command.approval.mode.set", { mode: "approve-all" });
    await waitForBarrier(modeCommitted, "command mode committed");
    result(await rpc(control, "client.profile.select", { profileId: profileB }));
    releaseMode();
    result(await pending);
    const settings = async (client: PrivateLocalConnection) =>
      object(result(await rpc(client, "client.command.state.get", {})))["settings"];
    expect(await settings(control)).toMatchObject({ mode: "always-ask" });
    result(await rpc(control, "client.profile.select", { profileId: profileA }));
    expect(await settings(control)).toMatchObject({ mode: "approve-all" });
    for (const client of clients.splice(0)) await client.close();
    await application.close();
    application = undefined;
    journalSpy.mockRestore();
    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    const reopened = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    clients.push(reopened);
    result(await rpc(reopened, "client.profile.select", { profileId: profileA }));
    expect(await settings(reopened)).toMatchObject({ mode: "approve-all" });
    result(await rpc(reopened, "client.profile.select", { profileId: profileB }));
    expect(await settings(reopened)).toMatchObject({ mode: "always-ask" });
  } finally {
    releaseMode();
    await pending?.catch(() => undefined);
    for (const client of clients) await client.close();
    await application?.close();
    journalSpy.mockRestore();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("starter authority requires explicit confirmation by the authenticated user", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-starter-user-"));
  mkdirSync(join(temporary, "state"), { mode: 0o700 });
  mkdirSync(join(temporary, "workspace"), { mode: 0o700 });
  const application = await startPrivateRuntimeApplication({
    stateDirectory: join(temporary, "state"),
    workspaceDirectory: join(temporary, "workspace"),
  });
  const clients: PrivateLocalConnection[] = [];
  try {
    const user = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    clients.push(user);
    const created = object(
      object(
        result(
          await rpc(user, "client.profile.create", { displayName: "General", starter: "General" }),
        ),
      )["result"],
    );
    expect(created["status"]).toBe("created");
    const profileId = object(created["profile"])["id"];
    const offer = object(result(await rpc(user, "client.profile.starter.offer", { profileId })));
    for (const principal of ["plugin", "model"] as const) {
      const client = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths[principal],
      });
      clients.push(client);
      for (const [method, params] of [
        ["client.profile.starter.offer", { profileId }],
        ["client.profile.starter.confirm", { offer, confirmed: true }],
      ] as const) {
        expect(await rpc(client, method, params)).toMatchObject({
          kind: "response",
          error: { code: -32001, message: "user principal required" },
        });
      }
    }
    expect(
      await rpc(user, "client.profile.starter.confirm", { offer, confirmed: false }),
    ).toMatchObject({
      kind: "response",
      error: { code: -32602 },
    });
    const confirmed = object(
      result(await rpc(user, "client.profile.starter.confirm", { offer, confirmed: true })),
    );
    expect(confirmed["profileId"]).toBe(profileId);
    expect(confirmed["grants"]).toHaveLength(2);
  } finally {
    for (const client of clients) await client.close();
    await application.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("saved sidebar workspace projection preserves invalid bytes and private user authority", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-saved-private-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  const definition: ProfileDefinition = {
    id: "layout",
    displayName: "Layout",
    revision: "saved:1",
    sections: {},
  };
  expect(store.create(definition, [])).toEqual([]);
  const application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  const clients: PrivateLocalConnection[] = [];
  try {
    const user = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    clients.push(user);
    const peer = createRemoteProfilePeer(user);
    expect((await peer.openWorkspace()).savedSidebar).toMatchObject({
      state: { status: "ready", value: null },
    });
    expect(peer.getProfileEditorState("layout")).toBeUndefined();
    await peer.openProfileEditor("layout");
    await peer.updateDraftName("layout", "Unsaved name stays private");
    const originalEditorGuard = peer.getProfileEditorState("layout")?.guard;
    expect(
      store.create(
        { id: "unrelated", displayName: "Unrelated", revision: "unrelated:1", sections: {} },
        [],
      ),
    ).toEqual([]);
    const unrelatedPath = join(
      stateDirectory,
      "profiles",
      `${createHash("sha256").update("unrelated").digest("hex")}.json`,
    );
    const unrelatedBytes = readFileSync(unrelatedPath);
    writeFileSync(unrelatedPath, "{broken unrelated profile", { mode: 0o600 });
    expect(store.savedProfileReadMap().get("layout")).toMatchObject({
      status: "available",
      definition: { id: "layout" },
    });
    const catalogUnavailable = await peer.openWorkspace();
    expect(catalogUnavailable.runtime.profile.id).toBe("layout");
    expect(catalogUnavailable.savedSidebar).toMatchObject({
      state: { profileId: "layout", status: "unavailable", reason: "runtime-unavailable" },
    });
    await expect(peer.createProfile("Must not succeed through corrupt catalog")).rejects.toThrow(
      "private runtime request failed",
    );
    expect(readFileSync(unrelatedPath, "utf8")).toBe("{broken unrelated profile");
    writeFileSync(unrelatedPath, unrelatedBytes, { mode: 0o600 });
    expect(store.delete("unrelated")).toBe(true);
    const path = join(
      stateDirectory,
      "profiles",
      `${createHash("sha256").update("layout").digest("hex")}.json`,
    );
    expect(
      store.save(
        {
          ...definition,
          revision: "saved:2",
          sections: { appearance: { local: { sidebar: { version: 2, modules: [] } } } },
        },
        [{ profileId: "layout", status: "available", revision: "saved:1" }],
      ),
    ).toEqual([]);
    const original = readFileSync(path);
    expect((await peer.openWorkspace()).savedSidebar).toMatchObject({
      state: { status: "invalid", reason: "unsupported-sidebar-version" },
    });
    expect(readFileSync(path)).toEqual(original);
    for (const principal of ["model", "plugin"] as const) {
      const client = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths[principal],
      });
      clients.push(client);
      let notices = 0;
      client.onFrame(() => {
        notices++;
      });
      expect(await rpc(client, "client.runtime.open", {})).toMatchObject({
        kind: "response",
        error: { code: -32001 },
      });
      expect(notices).toBe(0);
    }
    writeFileSync(path, "{not valid JSON", { mode: 0o600 });
    const corruptWorkspace = await peer.openWorkspace();
    expect(corruptWorkspace.savedSidebar).toMatchObject({
      state: { status: "unavailable", reason: "profile-corrupt" },
    });
    expect(corruptWorkspace.runtime.profile).toEqual({ id: "layout", label: "Layout" });
    expect(corruptWorkspace.profiles).toEqual([
      { id: "layout", label: "Layout", revision: "saved:1" },
    ]);
    expect(peer.getProfileEditorState("layout")?.guard).toEqual(originalEditorGuard);
    expect(peer.getDraftName("layout")).toBe("Unsaved name stays private");
    expect(readFileSync(path, "utf8")).toBe("{not valid JSON");
    writeFileSync(path, original, { mode: 0o600 });
    expect(
      store.save(
        {
          ...definition,
          revision: "saved:3",
          sections: {
            appearance: { source: { kind: "follow", profileId: "missing", section: "appearance" } },
          },
        },
        [{ profileId: "layout", status: "available", revision: "saved:2" }],
      ),
    ).toEqual([]);
    expect((await peer.openWorkspace()).savedSidebar).toMatchObject({
      state: { status: "unavailable", reason: "dependency-unavailable" },
    });
    expect(
      store.create(
        {
          id: "parent",
          displayName: "Parent",
          revision: "parent:1",
          sections: { appearance: { local: { sidebar: { version: 2, modules: [] } } } },
        },
        [],
      ),
    ).toEqual([]);
    expect(
      store.save(
        {
          ...definition,
          revision: "saved:4",
          sections: {
            appearance: {
              source: { kind: "follow", profileId: "parent", section: "appearance" },
              local: { sidebar: { version: 1, modules: [] } },
            },
          },
        },
        [{ profileId: "layout", status: "available", revision: "saved:3" }],
      ),
    ).toEqual([]);
    const hiddenInvalidBytes = readFileSync(path);
    expect((await peer.openWorkspace()).savedSidebar).toMatchObject({
      state: { status: "invalid", reason: "unsupported-sidebar-version" },
    });
    expect(readFileSync(path)).toEqual(hiddenInvalidBytes);
    const parentPath = join(
      stateDirectory,
      "profiles",
      `${createHash("sha256").update("parent").digest("hex")}.json`,
    );
    const parentBytes = readFileSync(parentPath);
    writeFileSync(parentPath, "{broken followed source", { mode: 0o600 });
    expect((await peer.openWorkspace()).savedSidebar).toMatchObject({
      state: { status: "unavailable", reason: "dependency-unavailable" },
    });
    expect(readFileSync(parentPath, "utf8")).toBe("{broken followed source");
    expect(readFileSync(path)).toEqual(hiddenInvalidBytes);
    writeFileSync(parentPath, parentBytes, { mode: 0o600 });
    expect(store.delete("layout")).toBe(true);
    expect(
      store.create({ ...definition, id: "replacement", revision: "replacement:1" }, []),
    ).toEqual([]);
    const deleted = await peer.openWorkspace();
    expect(deleted.runtime.profile.id).toBe("layout");
    expect(deleted.savedSidebar).toMatchObject({
      state: { profileId: "layout", status: "unavailable", reason: "profile-deleted" },
    });
  } finally {
    for (const client of clients) await client.close();
    await application.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("saved sidebar followed source publication invalidates subscribed user workspaces", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-saved-follow-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(
    store.create(
      {
        id: "parent",
        displayName: "Parent",
        revision: "parent:1",
        sections: { appearance: { local: { sidebar: { version: 1, modules: [] } } } },
      },
      [],
    ),
  ).toEqual([]);
  expect(
    store.create(
      {
        id: "child",
        displayName: "Child",
        revision: "child:1",
        sections: {
          appearance: { source: { kind: "follow", profileId: "parent", section: "appearance" } },
        },
      },
      [],
    ),
  ).toEqual([]);
  const application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  const clients: PrivateLocalConnection[] = [];
  try {
    for (let index = 0; index < 2; index++)
      clients.push(
        await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
        }),
      );
    const writer = clients[0];
    const observer = clients[1];
    if (!writer || !observer) throw new Error("clients missing");
    const peer = createRemoteProfilePeer(writer);
    const watched = createRemoteProfilePeer(observer);
    await peer.selectProfile("child");
    await peer.openWorkspace();
    const beforePublication = await watched.openWorkspace();
    let noticeCount = 0;
    let changed!: () => void;
    const noticed = new Promise<void>((resolve) => {
      changed = resolve;
    });
    watched.subscribeSavedSidebarChanges?.(() => {
      noticeCount++;
      changed();
    });
    await peer.openProfileEditor("parent");
    const guard = peer.getProfileEditorState("parent")?.guard;
    if (!guard) throw new Error("parent guard missing");
    await peer.setSidebarLayout("parent", guard, null);
    expect(noticeCount).toBe(0);
    const edited = peer.getProfileEditorState("parent")?.guard;
    if (!edited) throw new Error("edited guard missing");
    expect(await peer.saveProfileEditor("parent", guard)).toMatchObject({
      result: { status: "conflict" },
    });
    expect(noticeCount).toBe(0);
    expect(await peer.saveProfileEditor("parent", edited)).toMatchObject({
      result: { status: "saved" },
    });
    await noticed;
    expect(watched.getSavedSidebar?.("child")).toBeUndefined();
    const afterPublication = await watched.openWorkspace();
    expect(afterPublication.savedSidebar).toMatchObject({
      state: {
        profileId: "child",
        status: "ready",
        value: null,
        basis: { savedRevision: "child:1" },
      },
    });
    if (
      !("producer" in beforePublication.savedSidebar) ||
      !("producer" in afterPublication.savedSidebar)
    )
      throw new Error("producer missing");
    expect(afterPublication.savedSidebar.producer.sequence).toBeGreaterThan(
      beforePublication.savedSidebar.producer.sequence,
    );
    expect(noticeCount).toBe(1);
    const deletedNotice = new Promise<void>((resolve) => {
      changed = resolve;
    });
    await peer.deleteProfile("parent");
    await deletedNotice;
    const deletedSource = await watched.openWorkspace();
    expect(deletedSource.savedSidebar).toMatchObject({
      state: {
        status: "ready",
        value: null,
        warnings: [{ profileId: "parent", reason: "deleted-source" }],
        basis: {
          revisions: [
            { profileId: "child", status: "available", revision: "child:1" },
            { profileId: "parent", status: "deleted" },
          ],
        },
      },
    });
    if (!("producer" in deletedSource.savedSidebar)) throw new Error("warning control missing");
    expect(
      parsePrivateSavedSidebarRead(
        {
          ...deletedSource.savedSidebar,
          state: {
            ...deletedSource.savedSidebar.state,
            warnings: Array.from({ length: 33 }, (_, index) => ({
              profileId: `deleted-${index}`,
              reason: "deleted-source",
            })),
          },
        },
        "child",
      ),
    ).toBeUndefined();
  } finally {
    for (const client of clients) await client.close();
    await application.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("saved sidebar projection bounds preserve useful workspace and original bytes", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-saved-bounds-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  for (let index = 0; index < 33; index++) {
    expect(
      store.create(
        {
          id: `p${index.toString().padStart(2, "0")}`,
          displayName: `Profile ${index}`,
          revision: `revision:${index}`,
          sections:
            index === 32
              ? {}
              : {
                  appearance: {
                    source: {
                      kind: "follow",
                      profileId: `p${(index + 1).toString().padStart(2, "0")}`,
                      section: "appearance",
                    },
                  },
                },
        },
        [],
      ),
    ).toEqual([]);
  }
  const application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  const connection = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  try {
    const peer = createRemoteProfilePeer(connection);
    const within = await peer.selectProfile("p01");
    expect(within.savedSidebar).toMatchObject({
      state: { status: "ready", basis: { savedRevision: "revision:1" } },
    });
    if (!("producer" in within.savedSidebar) || within.savedSidebar.state.status !== "ready")
      throw new Error("bounded control unavailable");
    expect(within.savedSidebar.state.basis.revisions).toHaveLength(32);
    const path = join(
      stateDirectory,
      "profiles",
      `${createHash("sha256").update("p00").digest("hex")}.json`,
    );
    const original = readFileSync(path);
    const refused = await peer.selectProfile("p00");
    await peer.openProfileEditor("p00");
    const originalGuard = peer.getProfileEditorState("p00")?.guard;
    expect(refused.runtime.profile.id).toBe("p00");
    expect(refused.savedSidebar).toMatchObject({
      state: { status: "unavailable", reason: "projection-too-large" },
    });
    expect(readFileSync(path)).toEqual(original);
    const field = within.savedSidebar;
    const fieldState = field.state;
    if (fieldState.status !== "ready") throw new Error("bounded saved state unavailable");
    for (const revision of ["r".repeat(257), "bad\0revision", "\ud800"])
      expect(
        parsePrivateSavedSidebarRead(
          {
            ...field,
            state: { ...fieldState, basis: { ...fieldState.basis, savedRevision: revision } },
          },
          "p01",
        ),
      ).toBeUndefined();
    for (const provenance of [
      { "/unknown": { kind: "saved", profileId: "p01", revision: "r", state: "value" } },
      { "/sidebar": { kind: "draft", profileId: "p01", revision: "r", state: "value" } },
    ])
      expect(
        parsePrivateSavedSidebarRead({ ...field, state: { ...field.state, provenance } }, "p01"),
      ).toBeUndefined();
    expect(originalGuard).toBeDefined();
    expect(peer.getProfileEditorState("p00")?.guard).toEqual(originalGuard);
    const longEntry = store.loadProfile("p32");
    if (longEntry?.status !== "available") throw new Error("root missing");
    expect(
      store.save({ ...longEntry.definition, revision: "界".repeat(256) }, [
        { profileId: "p32", status: "available", revision: longEntry.definition.revision },
      ]),
    ).toEqual([]);
    expect((await peer.selectProfile("p32")).savedSidebar).toMatchObject({
      state: { status: "ready", basis: { savedRevision: "界".repeat(256) } },
    });
    await peer.selectProfile("p01");
    const bounded = await peer.openWorkspace();
    if (!("producer" in bounded.savedSidebar) || bounded.savedSidebar.state.status !== "ready")
      throw new Error("field missing");
    let remaining = 16_384 - Buffer.byteLength(JSON.stringify(bounded.savedSidebar), "utf8");
    expect(bounded.savedSidebar.state.basis.revisions.length).toBeGreaterThan(0);
    for (const revision of bounded.savedSidebar.state.basis.revisions) {
      if (revision.profileId === "p01" || revision.status !== "available" || remaining === 0)
        continue;
      const entry = store.loadProfile(revision.profileId);
      if (entry?.status !== "available") throw new Error("dependency missing");
      const oldBytes = Buffer.byteLength(entry.definition.revision, "utf8");
      const delta = Math.min(remaining, 768 - oldBytes);
      if (delta <= 0) continue;
      const bytes = oldBytes + delta;
      const triples = Math.max(0, Math.floor((bytes - 256) / 2));
      const double = bytes > 256 ? (bytes - 256) % 2 : 0;
      const next =
        "界".repeat(triples) + "é".repeat(double) + "r".repeat(bytes - triples * 3 - double * 2);
      expect(Buffer.byteLength(next, "utf8")).toBe(bytes);
      const updated = { ...entry.definition, revision: next };
      expect(
        store.save(updated, [
          {
            profileId: revision.profileId,
            status: "available",
            revision: entry.definition.revision,
          },
        ]),
      ).toEqual([]);
      remaining -= delta;
    }
    expect(remaining).toBe(0);
    const exact = await peer.openWorkspace();
    expect(exact.savedSidebar).toMatchObject({ state: { status: "ready" } });
    expect(Buffer.byteLength(JSON.stringify(exact.savedSidebar), "utf8")).toBe(16_384);
    const boundaryEntry = bounded.savedSidebar.state.basis.revisions
      .map((revision) => store.loadProfile(revision.profileId))
      .find(
        (entry) =>
          entry?.status === "available" &&
          entry.definition.id !== "p01" &&
          Buffer.byteLength(entry.definition.revision, "utf8") < 768,
      );
    if (boundaryEntry?.status !== "available") throw new Error("boundary dependency missing");
    const lastChanged = boundaryEntry.definition;
    const tooLong =
      lastChanged.revision.length < 256
        ? `${lastChanged.revision}r`
        : lastChanged.revision.replace("r", "é");
    expect(
      Buffer.byteLength(tooLong, "utf8") - Buffer.byteLength(lastChanged.revision, "utf8"),
    ).toBe(1);
    expect(
      store.save({ ...lastChanged, revision: tooLong }, [
        { profileId: lastChanged.id, status: "available", revision: lastChanged.revision },
      ]),
    ).toEqual([]);
    expect((await peer.openWorkspace()).savedSidebar).toMatchObject({
      state: { status: "unavailable", reason: "projection-too-large" },
    });
    await peer.selectProfile("p32");
    const request = encodeRpcRequest("client.runtime.open", "frame-boundary", {});
    const baseline = await connection.sendFrame(request);
    const current = store.loadProfile("p32");
    if (current?.status !== "available") throw new Error("frame root missing");
    const labelLength = current.definition.displayName.length + 1_048_576 - baseline.byteLength;
    expect(
      store.save({ ...current.definition, displayName: "L".repeat(labelLength) }, [
        { profileId: "p32", status: "available", revision: current.definition.revision },
      ]),
    ).toEqual([]);
    const exactFrame = await connection.sendFrame(request);
    expect(exactFrame.byteLength).toBe(1_048_576);
    const exactResult = object(result(parseRpcEnvelope(exactFrame)));
    expect(exactResult["savedSidebar"]).toMatchObject({ state: { status: "ready" } });
    expect(
      store.save({ ...current.definition, displayName: "L".repeat(labelLength + 1) }, [
        { profileId: "p32", status: "available", revision: current.definition.revision },
      ]),
    ).toEqual([]);
    expect(result(parseRpcEnvelope(await connection.sendFrame(request)))).toMatchObject({
      savedSidebar: { state: { status: "unavailable", reason: "projection-too-large" } },
    });
    expect(
      store.save({ ...current.definition, displayName: "L".repeat(labelLength + 2048) }, [
        { profileId: "p32", status: "available", revision: current.definition.revision },
      ]),
    ).toEqual([]);
    expect(parseRpcEnvelope(await connection.sendFrame(request))).toMatchObject({
      kind: "response",
      error: { code: -32010 },
    });
  } finally {
    await connection.close();
    await application.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("saved sidebar committed publications survive recipient and later response failures", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-saved-commit-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const startService = localService.startPrivateLocalService;
  let channels = 0;
  const senderFailure = vi
    .spyOn(localService, "startPrivateLocalService")
    .mockImplementation((input) =>
      startService({
        ...input,
        onUserNoticeChannel: (id, sender) => {
          const channel = ++channels;
          input.onUserNoticeChannel?.(id, (frame) => {
            if (channel !== 2 && channel % 2 === 1) return false;
            if (channel !== 2) throw new Error("recipient failed");
            return sender(frame);
          });
        },
      }),
    );
  const application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  const clients: PrivateLocalConnection[] = [];
  try {
    for (let index = 0; index < 2; index++)
      clients.push(
        await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
        }),
      );
    const first = clients[0];
    const second = clients[1];
    if (!first || !second) throw new Error("clients missing");
    const writer = createRemoteProfilePeer(first);
    const observer = createRemoteProfilePeer(second);
    const initial = await writer.openWorkspace();
    await observer.openWorkspace();
    let notices = 0;
    let changed!: () => void;
    observer.subscribeSavedSidebarChanges?.(() => {
      notices++;
      changed?.();
    });
    let noticed = new Promise<void>((resolve) => {
      changed = resolve;
    });
    const created = await writer.createProfile("Known created despite false recipient");
    expect(created.status).toBe("created");
    await noticed;
    if (created.status !== "created") throw new Error("created control missing");
    expect(notices).toBe(1);
    const third = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    clients.push(third);
    await createRemoteProfilePeer(third).openWorkspace();
    noticed = new Promise<void>((resolve) => {
      changed = resolve;
    });
    await writer.openProfileEditor(created.profile.id);
    const guard = writer.getProfileEditorState(created.profile.id)?.guard;
    if (!guard) throw new Error("save guard missing");
    expect(await writer.saveProfileEditor(created.profile.id, guard)).toMatchObject({
      result: { status: "saved" },
    });
    await noticed;
    expect(notices).toBe(2);
    const fourth = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    clients.push(fourth);
    await createRemoteProfilePeer(fourth).openWorkspace();
    noticed = new Promise<void>((resolve) => {
      changed = resolve;
    });
    await writer.deleteProfile(created.profile.id);
    await noticed;
    const beforeDelete = notices;
    const beforeDeleteRead = await observer.openWorkspace();
    if (!("producer" in beforeDeleteRead.savedSidebar)) throw new Error("delete baseline missing");
    noticed = new Promise<void>((resolve) => {
      changed = resolve;
    });
    const create = vi
      .spyOn(ProfileDraftCatalog.prototype, "createProfile")
      .mockImplementationOnce(() => {
        throw new Error("fallback unavailable");
      });
    try {
      const reply = await rpc(first, "client.profile.delete", {
        profileId: initial.runtime.profile.id,
      });
      expect(reply).toMatchObject({ kind: "response", error: { code: -32010 } });
      await noticed;
      expect(
        openPrivateProfileStore({ stateDirectory, workspaceDirectory }).loadProfile(
          initial.runtime.profile.id,
        ),
      ).toEqual({ status: "deleted" });
      expect(notices).toBeGreaterThan(beforeDelete);
      expect(observer.getSavedSidebar?.(initial.runtime.profile.id)).toBeUndefined();
      const afterDelete = await observer.openWorkspace();
      if (!("producer" in afterDelete.savedSidebar))
        throw new Error("committed delete read missing");
      expect(afterDelete.savedSidebar.producer.sequence).toBe(
        beforeDeleteRead.savedSidebar.producer.sequence + 1,
      );
    } finally {
      create.mockRestore();
    }
    const recovered = await writer.createProfile("Explicit recovery");
    expect(recovered.status).toBe("created");
    expect(
      openPrivateProfileStore({ stateDirectory, workspaceDirectory }).listProfiles(),
    ).toHaveLength(1);
    if (recovered.status !== "created") throw new Error("recovery missing");
    await writer.selectProfile(recovered.profile.id);
    const beforeFallback = await observer.openWorkspace();
    if (!("producer" in beforeFallback.savedSidebar)) throw new Error("fallback baseline missing");
    const loadFailure = vi
      .spyOn(PrivateProfileCatalog.prototype, "loadProfile")
      .mockImplementationOnce(() => {
        throw new Error("post-fallback view unavailable");
      });
    try {
      const expectedNotices = notices + 2;
      const bothNoticed = new Promise<void>((resolve) => {
        changed = () => {
          if (notices >= expectedNotices) resolve();
        };
      });
      const reply = await rpc(first, "client.profile.delete", { profileId: recovered.profile.id });
      expect(reply).toMatchObject({ kind: "response", error: { code: -32010 } });
      const stored = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
      expect(stored.loadProfile(recovered.profile.id)).toEqual({ status: "deleted" });
      expect(stored.listProfiles()).toHaveLength(1);
      await bothNoticed;
      const read = await observer.openWorkspace();
      expect(read.savedSidebar).toMatchObject({
        state: { status: "unavailable", reason: "profile-deleted" },
      });
      if (!("producer" in read.savedSidebar)) throw new Error("fallback publication read missing");
      expect(read.savedSidebar.producer.sequence).toBe(
        beforeFallback.savedSidebar.producer.sequence + 2,
      );
    } finally {
      loadFailure.mockRestore();
    }
  } finally {
    senderFailure.mockRestore();
    for (const client of clients) await client.close();
    await application.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("sidebar guarded whole profile save and discard disclose instructions name and layout scope", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-sidebar-editor-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(
    store.create({ id: "layout", displayName: "Original", revision: "layout:1", sections: {} }, []),
  ).toEqual([]);
  let application: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(connection);
    const opened = await peer.openProfileEditor("layout");
    expect(opened).toMatchObject({
      result: { status: "opened", editorState: { changedSections: [], nameChanged: false } },
    });
    const original = peer.getProfileEditorState("layout")?.guard;
    if (!original) throw new Error("opened profile guard unavailable");
    expect(
      result(
        await rpc(connection, "client.profile.appearance.settings.set", {
          profileId: "layout",
          updates: { sidebar: { version: 1, modules: [] } },
        }),
      ),
    ).toMatchObject({ result: { status: "invalid", reason: "invalid-input" } });
    await peer.updateDraftName("layout", "Saved name");
    await peer.setInstructionsText("layout", "Saved instructions");
    const beforeSidebar = peer.getProfileEditorState("layout")?.guard;
    if (!beforeSidebar) throw new Error("edited profile guard unavailable");
    expect(
      await peer.setSidebarLayout("layout", original, { version: 1, modules: [] }),
    ).toMatchObject({ result: { status: "conflict", reason: "draft-changed" } });
    expect(
      await peer.setSidebarLayout("layout", beforeSidebar, {
        version: 1,
        modules: [
          {
            key: "core.runtime-context",
            visible: true,
            side: "right",
            position: 0,
            expanded: false,
          },
        ],
      }),
    ).toMatchObject({
      result: {
        status: "updated",
        editorState: { changedSections: ["appearance", "instructions"], nameChanged: true },
      },
    });
    const saveGuard = peer.getProfileEditorState("layout")?.guard;
    if (!saveGuard) throw new Error("profile save guard unavailable");
    const saved = await peer.saveProfileEditor("layout", saveGuard);
    expect(saved).toMatchObject({
      result: {
        status: "saved",
        editorState: { guard: null, changedSections: [], nameChanged: false },
      },
      view: {
        draftName: "Saved name",
        profile: {
          sections: {
            instructions: { values: { text: "Saved instructions" } },
            appearance: { values: { sidebar: { version: 1 } } },
          },
        },
      },
    });
    expect(await peer.discardProfileEditor("layout", saveGuard)).toMatchObject({
      result: { status: "unavailable", reason: "draft-missing" },
    });
    await peer.openProfileEditor("layout");
    const reopenedGuard = peer.getProfileEditorState("layout")?.guard;
    if (!reopenedGuard) throw new Error("reopened profile guard unavailable");
    expect(reopenedGuard.lifetime).not.toBe(original.lifetime);
    await peer.updateDraftName("layout", "Discarded name");
    await peer.setInstructionsText("layout", "Discarded instructions");
    const beforeClear = peer.getProfileEditorState("layout")?.guard;
    if (!beforeClear) throw new Error("profile clear guard unavailable");
    await peer.setSidebarLayout("layout", beforeClear, null);
    const discardGuard = peer.getProfileEditorState("layout")?.guard;
    if (!discardGuard) throw new Error("profile discard guard unavailable");
    expect(peer.getProfileEditorState("layout")).toMatchObject({
      changedSections: ["appearance", "instructions"],
      nameChanged: true,
    });
    expect(await peer.discardProfileEditor("layout", discardGuard)).toMatchObject({
      result: {
        status: "discarded",
        editorState: { guard: null, changedSections: [], nameChanged: false },
      },
      view: {
        draftName: "Saved name",
        profile: {
          sections: {
            instructions: { values: { text: "Saved instructions" } },
            appearance: { values: { sidebar: { version: 1 } } },
          },
        },
      },
    });
    expect(await peer.discardProfileEditor("layout", discardGuard)).toMatchObject({
      result: { status: "unavailable", reason: "draft-missing" },
    });
  } finally {
    await connection?.close();
    await application?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("sidebar unsupported saved layout blocks unrelated save but permits guarded reset", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-sidebar-invalid-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(
    store.create(
      {
        id: "unsupported-layout",
        displayName: "Original",
        revision: "unsupported:1",
        sections: { appearance: { local: { sidebar: { version: 2, modules: [] } } } },
      },
      [],
    ),
  ).toEqual([]);
  expect(
    store.create(
      {
        id: "default-control",
        displayName: "A valid default",
        revision: "default:1",
        sections: {},
      },
      [],
    ),
  ).toEqual([]);
  const storedPath = join(
    stateDirectory,
    "profiles",
    `${createHash("sha256").update("unsupported-layout").digest("hex")}.json`,
  );
  const original = readFileSync(storedPath);
  let application: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const opened = object(
      result(await rpc(connection, "client.profile.open", { profileId: "unsupported-layout" })),
    );
    expect(opened).toMatchObject({
      result: {
        status: "invalid",
        reason: "unsupported-sidebar-version",
        editorState: { guard: expect.any(Object) },
      },
    });
    expect(opened["profile"]).toBeUndefined();
    expect(opened["nextDestination"]).toBeUndefined();
    expect(opened["selectionRevision"]).toBeUndefined();
    for (const [method, params] of [
      ["client.profile.name.set", { displayName: "Do not save" }],
      ["client.profile.theme.set", { theme: "dark" }],
      ["client.profile.save", {}],
    ] as const) {
      const reply = await rpc(connection, method, { profileId: "unsupported-layout", ...params });
      expect(result(reply)).toMatchObject({
        result: {
          status: "invalid",
          reason: "unsupported-sidebar-version",
          editorState: { guard: expect.any(Object) },
        },
      });
      expect(readFileSync(storedPath)).toEqual(original);
    }
    expect(
      result(await rpc(connection, "client.profile.open", { profileId: "unsupported-layout" })),
    ).toEqual(opened);
    const created = object(
      result(await rpc(connection, "client.profile.create", { displayName: "Valid control" })),
    );
    expect(created).toMatchObject({ result: { status: "created" } });
    const controlId = object(object(created["result"])["profile"])["id"];
    if (typeof controlId !== "string") throw new Error("control profile unavailable");
    result(await rpc(connection, "client.profile.open", { profileId: controlId }));
    result(
      await rpc(connection, "client.profile.name.set", {
        profileId: controlId,
        displayName: "Saved control",
      }),
    );
    expect(
      result(await rpc(connection, "client.profile.save", { profileId: controlId })),
    ).toMatchObject({ result: { status: "saved", profile: { displayName: "Saved control" } } });
    const guard = object(object(opened["result"])["editorState"])["guard"];
    const reset = object(
      result(
        await rpc(connection, "client.profile.appearance.settings.set", {
          profileId: "unsupported-layout",
          expectedGuard: guard,
          clear: ["sidebar"],
        }),
      ),
    );
    expect(reset).toMatchObject({
      result: { status: "updated", editorState: { sidebar: { status: "ready", value: null } } },
    });
    const resetGuard = object(object(reset["result"])["editorState"])["guard"];
    expect(
      result(
        await rpc(connection, "client.profile.save", {
          profileId: "unsupported-layout",
          expectedGuard: resetGuard,
        }),
      ),
    ).toMatchObject({ result: { status: "saved" } });
    expect(
      openPrivateProfileStore({ stateDirectory, workspaceDirectory }).loadProfile(
        "unsupported-layout",
      ),
    ).toMatchObject({
      status: "available",
      definition: { displayName: "Original", sections: { appearance: { local: {} } } },
    });
  } finally {
    await connection?.close();
    await application?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
type Format = "responses" | "messages" | "generate-content";
type Turn = "read" | "edit" | "final";
type Notification = Extract<RpcEnvelope, { readonly kind: "notification" }>;

interface HeldResponse {
  readonly response: Response;
  readonly released: boolean;
  release(): void;
}

interface CapturedRequest {
  readonly url: string;
  readonly method: string | undefined;
  readonly headers: Headers;
  readonly body: ControlObject;
}

interface ControlledStream {
  readonly response: Response;
  readonly ready: Promise<void>;
  readonly aborted: Promise<void>;
  readonly signalAborted: boolean;
  bind(signal: AbortSignal): void;
  finishAbort(): void;
  finish(rest: string): void;
}

function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected an object");
  return value as ControlObject;
}

function requestRecordIndex(history: unknown, expected: ControlObject): number {
  if (!Array.isArray(history)) return -1;
  const expectedJson = JSON.stringify(expected);
  return history.findIndex((record) => JSON.stringify(record) === expectedJson);
}

function event(type: string, fields: ControlObject): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}

function data(value: ControlObject): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function response(body: string | ReadableStream<Uint8Array>): Response {
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function hold(first: string, rest: string): HeldResponse {
  let open!: () => void;
  let released = false;
  let finished = false;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(first));
    },
    async pull(controller) {
      if (finished) return;
      await gate;
      if (finished) return;
      finished = true;
      controller.enqueue(encoder.encode(rest));
      controller.close();
    },
    cancel() {
      finished = true;
      open();
    },
  });
  return {
    response: response(body),
    get released() {
      return released;
    },
    release() {
      released = true;
      open();
    },
  };
}

function holdForStop(first: string): ControlledStream {
  let ready!: () => void;
  let aborted!: () => void;
  let release!: () => void;
  let signalAborted = false;
  let pulling = false;
  let finished = false;
  let ending: "abort" | "complete" | undefined;
  let rest = "";
  const readyPromise = new Promise<void>((resolve) => (ready = resolve));
  const abortedPromise = new Promise<void>((resolve) => (aborted = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(first));
    },
    async pull(controller) {
      if (pulling || finished) return;
      pulling = true;
      ready();
      await gate;
      if (finished) return;
      finished = true;
      if (ending === "abort") controller.error(new Error("controlled provider stream stopped"));
      else {
        if (rest !== "") controller.enqueue(encoder.encode(rest));
        controller.close();
      }
    },
    cancel() {
      finished = true;
      release();
    },
  });
  return {
    response: response(body),
    ready: readyPromise,
    aborted: abortedPromise,
    get signalAborted() {
      return signalAborted;
    },
    bind(signal) {
      const markAborted = () => {
        signalAborted = true;
        aborted();
      };
      if (signal.aborted) markAborted();
      else signal.addEventListener("abort", markAborted, { once: true });
    },
    finishAbort() {
      ending = "abort";
      release();
    },
    finish(value) {
      ending = "complete";
      rest = value;
      release();
    },
  };
}

function textItem(id: string, text: string): ControlObject {
  return {
    id,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text }],
  };
}

function functionItem(
  id: string,
  callId: string,
  name: string,
  args: ControlObject,
): ControlObject {
  return { id, type: "function_call", call_id: callId, name, arguments: JSON.stringify(args) };
}

function responsesText(id: string, index: number, itemId: string, text: string): string {
  const item = textItem(itemId, text);
  return (
    event("response.output_item.added", {
      response_id: id,
      output_index: index,
      item: { id: itemId, type: "message", role: "assistant", content: [] },
    }) +
    event("response.output_text.delta", {
      response_id: id,
      output_index: index,
      content_index: 0,
      item_id: itemId,
      delta: text,
    }) +
    event("response.output_text.done", {
      response_id: id,
      output_index: index,
      content_index: 0,
      item_id: itemId,
      text,
    }) +
    event("response.output_item.done", { response_id: id, output_index: index, item })
  );
}

function responsesCall(id: string, index: number, item: ControlObject): string {
  const itemId = item["id"];
  const args = item["arguments"];
  if (typeof itemId !== "string" || typeof args !== "string")
    throw new Error("synthetic function call omitted its identity or arguments");
  return (
    event("response.output_item.added", {
      response_id: id,
      output_index: index,
      item: { ...item, arguments: "" },
    }) +
    event("response.function_call_arguments.delta", {
      response_id: id,
      output_index: index,
      item_id: itemId,
      delta: args,
    }) +
    event("response.function_call_arguments.done", {
      response_id: id,
      output_index: index,
      item_id: itemId,
      arguments: args,
    }) +
    event("response.output_item.done", { response_id: id, output_index: index, item })
  );
}

function responsesDone(
  id: string,
  output: readonly ControlObject[],
  usage?: ControlObject | null,
): string {
  return event("response.completed", {
    response_id: id,
    response: {
      id,
      status: "completed",
      output,
      ...(usage === undefined || usage === null ? {} : { usage }),
    },
  });
}

function messagesStart(id: string, usage?: ControlObject | null): string {
  const actualUsage = usage === undefined ? { input_tokens: 1, output_tokens: 0 } : usage;
  return event("message_start", {
    message: {
      type: "message",
      id,
      model: "synthetic-model",
      role: "assistant",
      content: [],
      ...(actualUsage === null ? {} : { usage: actualUsage }),
    },
  });
}

function messagesBlock(index: number, contentBlock: ControlObject): string {
  return (
    event("content_block_start", { index, content_block: contentBlock }) +
    event("content_block_stop", { index })
  );
}

function messagesEnd(hasTool: boolean, usage?: ControlObject | null): string {
  const actualUsage = usage === undefined ? { output_tokens: 2 } : usage;
  return (
    event("message_delta", {
      delta: { stop_reason: hasTool ? "tool_use" : "end_turn", stop_sequence: null },
      ...(actualUsage === null ? {} : { usage: actualUsage }),
    }) + event("message_stop", {})
  );
}

function messagesResponse(id: string, block: ControlObject, usage?: ControlObject | null): string {
  return (
    messagesStart(id, usage) +
    messagesBlock(0, block) +
    messagesEnd(block["type"] === "tool_use", usage)
  );
}

function generateEvent(
  parts: readonly ControlObject[],
  finish = true,
  usageMetadata?: ControlObject | null,
): string {
  return data({
    candidates: [
      {
        index: 0,
        content: { role: "model", parts },
        ...(finish ? { finishReason: "STOP" } : {}),
      },
    ],
    ...(usageMetadata === undefined || usageMetadata === null ? {} : { usageMetadata }),
  });
}

function toolArgs(turn: Turn, path = filePath): ControlObject {
  return turn === "read"
    ? { path }
    : {
        path,
        expectedRevision: `sha256:${createHash("sha256").update(before).digest("hex")}`,
        replacement: after,
      };
}

function providerEvents(
  format: Format,
  turn: Turn,
  path = filePath,
  usage?: ControlObject | null,
): readonly string[] {
  const id = `${format}-${turn}`;
  if (format === "responses") {
    if (turn === "read") {
      const text = textItem(`${id}-text`, progress);
      const call = functionItem(`${id}-item`, "read-call", "read", toolArgs(turn, path));
      return [
        event("response.output_item.added", {
          response_id: id,
          output_index: 0,
          item: { id: `${id}-text`, type: "message", role: "assistant", content: [] },
        }) +
          event("response.output_text.delta", {
            response_id: id,
            output_index: 0,
            content_index: 0,
            item_id: `${id}-text`,
            delta: progress,
          }),
        event("response.output_text.done", {
          response_id: id,
          output_index: 0,
          content_index: 0,
          item_id: `${id}-text`,
          text: progress,
        }) +
          event("response.output_item.done", { response_id: id, output_index: 0, item: text }) +
          responsesCall(id, 1, call) +
          responsesDone(id, [text, call], usage),
      ];
    }
    if (turn === "edit") {
      const call = functionItem(`${id}-item`, "edit-call", "edit", toolArgs(turn, path));
      return [responsesCall(id, 0, call) + responsesDone(id, [call])];
    }
    return [
      responsesText(id, 0, `${id}-text`, finalText) +
        responsesDone(id, [textItem(`${id}-text`, finalText)], usage),
    ];
  }
  if (format === "messages") {
    const block: ControlObject =
      turn === "final"
        ? { type: "text", text: finalText }
        : { type: "tool_use", id: `${id}-call`, name: turn, input: toolArgs(turn, path) };
    if (turn === "read") {
      return [
        messagesStart(id, usage) +
          event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
          event("content_block_delta", {
            index: 0,
            delta: { type: "text_delta", text: progress },
          }),
        event("content_block_stop", { index: 0 }) +
          messagesBlock(1, block) +
          messagesEnd(true, usage),
      ];
    }
    return [messagesResponse(id, block, usage)];
  }
  if (turn === "read") {
    return [
      generateEvent([{ text: progress }], false),
      generateEvent(
        [{ functionCall: { id: `${id}-call`, name: "read", args: toolArgs(turn, path) } }],
        true,
        usage,
      ),
    ];
  }
  return [
    generateEvent(
      [
        turn === "final"
          ? { text: finalText }
          : { functionCall: { name: "edit", args: toolArgs(turn, path) } },
      ],
      true,
      usage,
    ),
  ];
}

function reportedProviderUsage(format: Format): ControlObject {
  switch (format) {
    case "responses":
      return {
        input_tokens: 9,
        output_tokens: 0,
        total_tokens: 9,
        input_tokens_details: { cached_tokens: 0, debug_extension: "discard this field" },
        output_tokens_details: { reasoning_tokens: -1 },
        debug_extension: "discard this field",
      };
    case "messages":
      return {
        input_tokens: 9,
        output_tokens: 0,
        cache_creation_input_tokens: "malformed",
        cache_read_input_tokens: 0,
        debug_extension: "discard this field",
      };
    case "generate-content":
      return {
        promptTokenCount: 9,
        candidatesTokenCount: 0,
        totalTokenCount: 9,
        cachedContentTokenCount: 0,
        thoughtsTokenCount: -1,
        toolUsePromptTokenCount: "malformed",
        debug_extension: "discard this field",
      };
  }
}

function createProvider(
  format: Format,
  selectedFetcher: typeof fetch,
  toolDescriptions: FileToolDescriptions,
): PrivateRuntimeProvider {
  const base = {
    label: `Synthetic ${format}`,
    credentialReference: `credential-${format}`,
    modelReference: `model-${format}`,
    selection: {
      accountId: `account-${format}`,
      apiKey: `synthetic-key-${format}`,
      model: `model-${format}`,
    },
    fetcher: selectedFetcher,
    toolDescriptions,
  };
  if (format === "messages") return { ...base, kind: format, maxOutputTokens };
  if (format === "generate-content") return { ...base, kind: format, maxOutputTokens };
  return base;
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function captureRequest(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): CapturedRequest {
  if (typeof init?.body !== "string") throw new Error("provider request body was not serialized");
  const parsed: unknown = JSON.parse(init.body);
  return {
    url: requestUrl(input),
    method: init.method,
    headers: new Headers(init.headers),
    body: object(parsed),
  };
}

function fetcher(format: Format, first: HeldResponse, requests: CapturedRequest[]): typeof fetch {
  return async (input, init) => {
    requests.push(captureRequest(input, init));
    if (requests.length === 1) return first.response;
    const turn = requests.length === 2 ? "edit" : "final";
    if (requests.length > 3) throw new Error("provider request limit was exceeded");
    return response(providerEvents(format, turn).join(""));
  };
}

function notificationReader(client: PrivateLocalConnection) {
  const queue: Notification[] = [];
  const waiting: {
    method: string;
    resolve: (value: Notification) => void;
    timer: ReturnType<typeof setTimeout>;
  }[] = [];
  const unsubscribe = client.onFrame((frame) => {
    const parsed = parseRpcEnvelope(frame);
    if (parsed.kind !== "notification") return;
    const index = waiting.findIndex((item) => item.method === parsed.method);
    if (index < 0) queue.push(parsed);
    else {
      const [item] = waiting.splice(index, 1);
      if (item) {
        clearTimeout(item.timer);
        item.resolve(parsed);
      }
    }
  });
  return {
    wait(method: string): Promise<Notification> {
      const index = queue.findIndex((item) => item.method === method);
      if (index >= 0) return Promise.resolve(queue.splice(index, 1)[0] as Notification);
      return new Promise((resolve, reject) => {
        const entry = {
          method,
          resolve,
          timer: setTimeout(() => {
            const waitingIndex = waiting.findIndex((item) => item.resolve === resolve);
            if (waitingIndex >= 0) waiting.splice(waitingIndex, 1);
            reject(new Error(`timed out waiting for ${method}`));
          }, 4_000),
        };
        waiting.push(entry);
      });
    },
    close(): void {
      unsubscribe();
      for (const item of waiting) clearTimeout(item.timer);
      waiting.splice(0);
      queue.splice(0);
    },
  };
}

let requestId = 0;

async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `application-test-${++requestId}`, params)),
  );
}

function result(envelope: RpcEnvelope): ControlValue {
  if (envelope.kind !== "response" || "error" in envelope)
    throw new Error(`private runtime request failed: ${JSON.stringify(envelope)}`);
  return envelope.result;
}

async function waitForBarrier(promise: Promise<void>, name: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${name} barrier was not reached`)), 5_000);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function executionOf(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = parseControlFrame(new TextEncoder().encode(frame)).value;
  const snapshotProjection = object(projection);
  const state = object(snapshotProjection["state"]);
  const submissions = state["submissions"];
  if (!Array.isArray(submissions) || submissions.length === 0)
    throw new Error("runtime snapshot omitted the active execution");
  const recent = snapshotProjection["recent"];
  if (!Array.isArray(recent) || recent.length === 0)
    throw new Error("runtime snapshot omitted its latest event");
  const lastEvent = object(object(recent.at(-1))["event"]);
  if (
    lastEvent["kind"] !== "submission.accepted" ||
    lastEvent["disposition"] !== "started" ||
    lastEvent["execution"] === null
  ) {
    throw new Error("runtime snapshot did not end with a ready execution");
  }
  const submission = submissions
    .map(object)
    .find((item) => item["submissionId"] === lastEvent["submissionId"]);
  if (
    !submission ||
    submission["disposition"] !== "started" ||
    submission["terminal"] !== null ||
    submission["execution"] === null
  ) {
    throw new Error("runtime snapshot omitted its latest ready submission");
  }
  const execution = object(submission["execution"]);
  const offeredExecution = object(lastEvent["execution"]);
  if (
    !["profileId", "runId", "generation", "configRevision"].every(
      (key) => execution[key] === offeredExecution[key],
    )
  ) {
    throw new Error("runtime snapshot ready execution differs from its latest acceptance");
  }
  if (execution["profileId"] !== object(snapshot["profile"])["id"])
    throw new Error("runtime execution does not match its selected profile");
  return execution;
}

function sessionProjection(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  return object(parseControlFrame(new TextEncoder().encode(frame)).value);
}

async function waitForAdmittedTarget(
  notifications: ReturnType<typeof notificationReader>,
  submissionId: string,
): Promise<ControlObject> {
  for (;;) {
    const notice = await notifications.wait("runtime.session.event");
    const frame = object(notice.params)["frame"];
    if (typeof frame !== "string") throw new Error("runtime event omitted its frame");
    const envelope = object(parseControlFrame(new TextEncoder().encode(frame)).value);
    const lifecycle = object(envelope["event"]);
    if (lifecycle["kind"] !== "submission.accepted" || lifecycle["submissionId"] !== submissionId)
      continue;
    const execution = lifecycle["execution"];
    if (
      (lifecycle["disposition"] !== "started" && lifecycle["disposition"] !== "queued") ||
      execution === null ||
      typeof execution !== "object" ||
      Array.isArray(execution)
    ) {
      throw new Error("accepted submission omitted its execution identity");
    }
    return { identity: object(envelope["identity"]), submissionId, execution };
  }
}

const forbiddenFetcher: typeof fetch = async () => {
  throw new Error("mutated bootstrap fetcher must not be used");
};

function mutate(provider: PrivateRuntimeProvider, kind: Format): void {
  Reflect.set(provider, "kind", kind);
  Reflect.set(provider, "credentialReference", "mutated-credential");
  Reflect.set(provider, "modelReference", "mutated-model-reference");
  Reflect.set(provider, "maxOutputTokens", 1);
  Reflect.set(provider, "fetcher", forbiddenFetcher);
  Reflect.set(provider.selection, "accountId", "mutated-account");
  Reflect.set(provider.selection, "apiKey", "mutated-key");
  Reflect.set(provider.selection, "model", "mutated-model");
}

function assertRequests(format: Format, requests: readonly CapturedRequest[]): void {
  expect(requests).toHaveLength(3);
  const key = `synthetic-key-${format}`;
  const model = `model-${format}`;
  const endpoint =
    format === "responses"
      ? "https://api.openai.com/v1/responses"
      : format === "messages"
        ? "https://api.anthropic.com/v1/messages"
        : `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`;
  const header =
    format === "responses"
      ? "authorization"
      : format === "messages"
        ? "x-api-key"
        : "x-goog-api-key";
  const headerValue = format === "responses" ? `Bearer ${key}` : key;
  const limitField = format === "messages" ? "max_tokens" : "generationConfig";
  const limit = format === "messages" ? maxOutputTokens : { candidateCount: 1, maxOutputTokens };
  expect(requests.map((item) => item.url)).toEqual(Array.from({ length: 3 }, () => endpoint));
  expect(requests.map((item) => item.headers.get(header))).toEqual(
    Array.from({ length: 3 }, () => headerValue),
  );
  expect(requests.map((item) => item.method)).toEqual(Array.from({ length: 3 }, () => "POST"));
  expect(requests.map((item) => item.body["model"])).toEqual(
    Array.from({ length: 3 }, () => (format === "generate-content" ? undefined : model)),
  );
  expect(requests.map((item) => item.body[limitField])).toEqual(
    Array.from({ length: 3 }, () => (format === "responses" ? undefined : limit)),
  );
  for (const item of requests) {
    expect(item.body).not.toHaveProperty("provider");
    expect(item.body).not.toHaveProperty("accountId");
  }
  const nativeDescriptions = requests.map(({ body }) => {
    const tools = body["tools"];
    if (!Array.isArray(tools)) throw new Error("native request omitted its file tools");
    const definitions =
      format === "generate-content" ? object(tools[0])["functionDeclarations"] : tools;
    if (!Array.isArray(definitions))
      throw new Error("native request omitted its tool declarations");
    return definitions.map((definition) => {
      const tool = object(definition);
      return { name: tool["name"], description: tool["description"] };
    });
  });
  expect(nativeDescriptions).toEqual(
    Array.from({ length: 3 }, () => [
      { name: "read", description: "Read only the permitted project file." },
      {
        name: "edit",
        description: "Replace an authorized text file after user approval and revision checking.",
      },
      ...(format === "responses"
        ? [
            {
              name: "search",
              description:
                "Search a bounded byte range of an authorized UTF-8 file for a literal query.",
            },
          ]
        : []),
      {
        name: "command",
        description:
          "Request a direct command using an exact executable path, argument list, workspace-relative directory, and rationale. A trusted command grant is required; the runtime does not invoke a shell.",
      },
      {
        name: "workspace_search",
        description: expect.stringContaining("authorized workspace files"),
      },
      { name: "glob", description: expect.stringContaining("glob pattern") },
      {
        name: "todo",
        description: expect.stringMatching(/phased todo list/iu),
      },
      { name: "har", description: expect.stringContaining("HAR capture") },
      // An interactive client's root run may ask the person a question.
      { name: "ask", description: expect.stringContaining("Ask the user a question") },
      // Offered beside the command tool, for background jobs.
      { name: "wait", description: expect.stringContaining("Wait for background commands") },
    ]),
  );
}

function transcript(snapshot: ControlObject): readonly ControlValue[] {
  const value = snapshot["transcript"];
  if (!Array.isArray(value)) throw new Error("runtime view omitted its transcript");
  return value;
}

function expectTranscriptTurn(
  snapshot: ControlObject,
  userContent: string,
  assistantContent: string,
  assistantStatus: "completed" | "cancelled" = "completed",
  // Retained tool results are shown between the user message and the reply.
  toolResults = 0,
  // Text the model wrote before its tool calls stands ahead of them, as its own rows.
  spoken: readonly string[] = [],
): void {
  const entries = transcript(snapshot);
  expect(entries.map((entry) => object(entry)["kind"])).toEqual([
    "user",
    ...spoken.map(() => "assistant"),
    ...Array.from({ length: toolResults }, () => "tool"),
    "assistant",
  ]);
  expect(entries.slice(1, 1 + spoken.length).map((entry) => object(entry)["content"])).toEqual(
    spoken,
  );
  expect(entries).toContainEqual(
    expect.objectContaining({ kind: "user", status: "completed", content: userContent }),
  );
  expect(entries).toContainEqual(
    expect.objectContaining({
      kind: "assistant",
      status: assistantStatus,
      content: assistantContent,
    }),
  );
}

function recoveryTranscriptId(submissionId: string): string {
  return `interrupted-${createHash("sha256").update(submissionId).digest("hex")}`;
}

function uncheckedProvider(value: unknown): PrivateRuntimeProvider {
  return value as PrivateRuntimeProvider;
}

async function closeRuntime(
  client: PrivateLocalConnection | undefined,
  approvalClient: PrivateLocalConnection | undefined,
  notifications: ReturnType<typeof notificationReader> | undefined,
  application: PrivateRuntimeApplication | undefined,
): Promise<void> {
  notifications?.close();
  await client?.close().catch(() => undefined);
  await approvalClient?.close().catch(() => undefined);
  if (application) {
    await application.waitForActiveDispatches();
    await application.close();
  }
}

async function closeRuntimeApplication(
  application: PrivateRuntimeApplication | undefined,
): Promise<void> {
  if (!application) return;
  await application.waitForActiveDispatches();
  await application.close();
}

function pluginConfigurationValuesAt(view: unknown): ControlObject {
  const profile = object(object(view)["profile"]);
  const sections = object(profile["sections"]);
  return object(object(sections["pluginConfiguration"])["values"]);
}

function profileAt(view: unknown): ControlObject {
  return object(object(view)["profile"]);
}

function valuesAt(profile: ControlObject, section: string): ControlObject {
  return object(object(object(profile["sections"])[section])["values"]);
}

function provenanceAt(profile: ControlObject, section: string, path: string): ControlObject {
  return object(object(object(profile["sections"])[section])["provenance"])[path] as ControlObject;
}

const skillDocument = (instructions: string) =>
  `---\nname: reader\ndescription: metadata stays out of the prompt\nallowed-tools: edit\n---\n${instructions}\n`;

it("selected Skills retain admitted bytes and live file authority", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-selected-skill-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  const skillDirectory = join(workspaceDirectory, "allowed", "reader");
  const skillFile = join(skillDirectory, "SKILL.md");
  const originalInstructions = "Use the captured reader guidance.";
  const changedInstructions = "Use the later replacement guidance.";
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(skillDirectory, { recursive: true });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true });
  writeFileSync(skillFile, skillDocument(originalInstructions));
  writeFileSync(join(workspaceDirectory, "allowed", "notes.txt"), before);

  const requests: CapturedRequest[] = [];
  let releaseRevokedResponse!: () => void;
  const revokedResponse = new Promise<void>((resolve) => {
    releaseRevokedResponse = resolve;
  });
  let markRevocationRequestStarted!: () => void;
  const revocationRequestStarted = new Promise<void>((resolve) => {
    markRevocationRequestStarted = resolve;
  });
  const selectedFetcher: typeof fetch = async (input, init) => {
    requests.push(captureRequest(input, init));
    if (requests.length === 1) {
      writeFileSync(skillFile, skillDocument(changedInstructions));
      return response(providerEvents("messages", "read").join(""));
    }
    if (requests.length === 2) return response(providerEvents("messages", "final").join(""));
    if (requests.length === 3) {
      markRevocationRequestStarted();
      await revokedResponse;
      return response(providerEvents("messages", "read").join(""));
    }
    throw new Error("provider request continued after Skill grant revocation");
  };
  const provider = createProvider("messages", selectedFetcher, {
    read: "Read only the permitted project file.",
  });
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let revocationClient: PrivateLocalConnection | undefined;
  let observedSubmission:
    | Promise<{ frame: Awaited<ReturnType<typeof rpc>> } | { error: unknown }>
    | undefined;
  let notifications: ReturnType<typeof notificationReader> | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      grants: [{ id: "workspace-read", directory: "allowed", operations: ["read"] }],
      selectedSkillIds: ["reader"],
    });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    revocationClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    notifications = notificationReader(client);
    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    await confirmReadConsent(
      stateDirectory,
      workspaceDirectory,
      object(opened["profile"])["id"] as string,
    );
    const terminalNotice = notifications.wait("runtime.session.terminal");
    const submitted = await rpc(client, "client.session.submit", {
      sequenceId: "selected-skill-provider-rounds",
      payload: { text: "Read the selected file." },
      selectionRevision: opened["selectionRevision"],
    });
    expect(result(submitted)).toMatchObject({ status: "admitted" });
    expect(object((await terminalNotice).params)).toMatchObject({ status: "completed" });
    expect(requests).toHaveLength(2);
    const firstSystem = requests[0]?.body["system"];
    const secondSystem = requests[1]?.body["system"];
    // Selected Skill guidance rides in the per-request context at the end of the history, so the system prompt stays byte-stable.
    const firstContext = JSON.stringify(requests[0]?.body["messages"]);
    const secondContext = JSON.stringify(requests[1]?.body["messages"]);
    expect(firstSystem).not.toContain(originalInstructions);
    expect(firstContext).toContain(originalInstructions);
    expect(firstContext).not.toContain(changedInstructions);
    expect(firstContext).not.toContain("metadata stays out of the prompt");
    expect(secondContext).toContain(originalInstructions);
    expect(secondContext).not.toContain(changedInstructions);
    expect(secondSystem).toBe(firstSystem);
    const readMessages = requests[1]?.body["messages"];
    expect(Array.isArray(readMessages)).toBe(true);
    const readBlocks = Array.isArray(readMessages)
      ? readMessages.flatMap((message) => {
          const content = object(message)["content"];
          return Array.isArray(content) ? content : [];
        })
      : [];
    const readBlock = readBlocks
      .map(object)
      .find(
        (block) => block["type"] === "tool_result" && block["tool_use_id"] === "messages-read-call",
      );
    expect(readBlock).toBeDefined();
    expect(readBlock?.["is_error"]).not.toBe(true);
    expect(typeof readBlock?.["content"]).toBe("string");
    const completedRead = object(JSON.parse(readBlock?.["content"] as string));
    expect(completedRead).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
      revision: `sha256:${createHash("sha256").update(before).digest("hex")}`,
    });

    const revokedTerminal = notifications.wait("runtime.session.terminal");
    const reopened = object(result(await rpc(client, "client.runtime.open", {})));
    observedSubmission = rpc(client, "client.session.submit", {
      sequenceId: "selected-skill-revocation-round",
      payload: { text: "Continue with the selected reader." },
      selectionRevision: reopened["selectionRevision"],
    }).then(
      (frame) => {
        return { frame };
      },
      (error: unknown) => {
        return { error };
      },
    );
    await revocationRequestStarted;
    const admittedRevocation = await observedSubmission;
    if ("error" in admittedRevocation) throw admittedRevocation.error;
    expect(result(admittedRevocation.frame)).toMatchObject({ status: "admitted" });
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[2]?.body["messages"])).toContain(changedInstructions);
    expect(
      result(
        await rpc(revocationClient, "client.file.grant.revoke", { grantId: "workspace-read" }),
      ),
    ).toEqual({ revoked: true });
    releaseRevokedResponse();
    const submissionOutcome = await observedSubmission;
    if ("error" in submissionOutcome) throw submissionOutcome.error;
    expect(result(submissionOutcome.frame)).toMatchObject({ status: "admitted" });
    expect(object((await revokedTerminal).params)["status"]).toBe("failed");
    expect(requests).toHaveLength(3);
  } finally {
    releaseRevokedResponse();
    await observedSubmission;
    await closeRuntime(client, revocationClient, notifications, application);
    rmSync(stateDirectory, { recursive: true, force: true });
    rmSync(workspaceDirectory, { recursive: true, force: true });
  }

  const authorityWorkspace = join(temporary, "authority-workspace");
  const authoritySkillDirectory = join(authorityWorkspace, "allowed", "reader");
  const authoritySkillFile = join(authoritySkillDirectory, "SKILL.md");
  const duplicateSkillFile = join(authorityWorkspace, "alternate", "reader", "SKILL.md");
  const malformedSkillFile = join(authorityWorkspace, "allowed", "malformed", "SKILL.md");
  const specialSkillFile = join(authorityWorkspace, "allowed", "special", "SKILL.md");
  const authorityState = join(temporary, "authority-state");
  mkdirSync(authorityState, { mode: 0o700 });
  mkdirSync(authoritySkillDirectory, { recursive: true });
  mkdirSync(join(authorityWorkspace, "alternate", "reader"), { recursive: true });
  mkdirSync(join(authorityWorkspace, "allowed", "malformed"), { recursive: true });
  mkdirSync(specialSkillFile, { recursive: true });
  writeFileSync(authoritySkillFile, skillDocument(originalInstructions));
  writeFileSync(duplicateSkillFile, skillDocument("Ambiguous second source."));
  writeFileSync(malformedSkillFile, "---\nname: malformed\ndescription: [invalid\n---\nignored");
  const profile: ProfileDefinition = {
    id: "skill-profile",
    displayName: "Skill profile",
    revision: "saved:1",
    sections: { instructions: { local: { text: "" } } },
  };
  const catalog = new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [profile.id, { status: "available", definition: profile }],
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
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  const revokedGrants = new Set<string>();
  const owner: ManagedFileOwnerPort = {
    requestEdit: async () => undefined,
    isRevoked: async (grantId) => revokedGrants.has(grantId),
    isRevokedNow: (...grantIds) => grantIds.some((grantId) => revokedGrants.has(grantId)),
  };
  const journal = await openJournal(join(authorityState, "journal.sqlite"));
  try {
    const assertRefusedSkill = async (
      skillId: string,
      submissionId: string,
      grants: ManagedFileUserPolicy["grants"] = [
        { id: "workspace-read", directory: "allowed", operations: ["read"] },
      ],
    ) => {
      const runtime = new RuntimeFileExecutionOwner({
        workspaceRoot: authorityWorkspace,
        policy: { grants },
        owner,
        profiles: catalog,
        journal,
        selectedSkillIds: [skillId],
      });
      const refused = await runtime.submit({
        scope: {
          identity: {
            runtimeId: `skill-runtime-${submissionId}`,
            historyId: `skill-history-${submissionId}`,
            sessionId: `skill-session-${submissionId}`,
          },
          clientId: "private-user",
          submissionId,
        },
        profileId: profile.id,
        message: { text: "Use the selected Skill." },
      });
      if (refused.status !== "admitted") throw new Error("selected Skill admission failed");
      expect(refused.skillInstructions.status).toBe("unavailable");
      await expect(
        captureProviderRequestContext({
          journal,
          admitted: refused,
          requestId: submissionId,
          provider: "messages",
          accountBindingId: "synthetic-account",
          apiKey: "synthetic-key",
        }),
      ).rejects.toBeInstanceOf(ProviderRequestContextError);
    };
    await assertRefusedSkill("reader", "skill-ambiguous-source", [
      { id: "workspace-read", directory: "allowed", operations: ["read"] },
      { id: "alternate-read", directory: "alternate", operations: ["read"] },
    ]);
    await assertRefusedSkill("malformed", "skill-malformed-metadata");
    await assertRefusedSkill("special", "skill-special-file");

    const unselectedRuntime = new RuntimeFileExecutionOwner({
      workspaceRoot: authorityWorkspace,
      policy: {
        grants: [{ id: "workspace-read", directory: "allowed", operations: ["read"] }],
      },
      owner,
      profiles: catalog,
      journal,
    });
    const unselected = await unselectedRuntime.submit({
      scope: {
        identity: {
          runtimeId: "skill-runtime-default",
          historyId: "skill-history-default",
          sessionId: "skill-session-default",
        },
        clientId: "private-user",
        submissionId: "skill-default-empty",
      },
      profileId: profile.id,
      message: { text: "Do not load unselected Skills." },
    });
    if (unselected.status !== "admitted") throw new Error("default-empty admission failed");
    await appendAdmittedUserMessage(journal, unselected);
    const defaultContext = await captureProviderRequestContext({
      journal,
      admitted: unselected,
      requestId: "skill-default-empty-round",
      provider: "messages",
      accountBindingId: "synthetic-account",
      apiKey: "synthetic-key",
    });
    expect(JSON.stringify(defaultContext.fields)).not.toContain(originalInstructions);

    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: authorityWorkspace,
      policy: {
        grants: [{ id: "workspace-read", directory: "allowed", operations: ["read"] }],
      },
      owner,
      profiles: catalog,
      journal,
      selectedSkillIds: ["reader"],
    });
    const selectedScope = {
      identity: {
        runtimeId: "skill-runtime",
        historyId: "skill-history",
        sessionId: "skill-session",
      },
      clientId: "private-user",
      submissionId: "skill-revocation-check",
    };
    const admission = await runtime.submit({
      scope: selectedScope,
      profileId: profile.id,
      message: { text: "Use the selected reader." },
    });
    if (admission.status !== "admitted") throw new Error("selected Skill admission failed");
    const captured = admission.skillInstructions.skills[0];
    if (!captured) throw new Error("selected Skill snapshot was missing");
    expect(captured.source).toMatchObject({
      rootDirectory: join(authorityWorkspace, "allowed"),
      skillDirectory: authoritySkillDirectory,
      skillFile: authoritySkillFile,
      grantId: "workspace-read",
    });
    expect(captured.execution).toEqual(admission.execution);
    expect(
      await admission.tools.edit({
        callId: "skill-allowed-tools-is-not-a-grant",
        path: "allowed/reader/SKILL.md",
        expectedRevision: `sha256:${"0".repeat(64)}`,
        replacement: "not allowed",
      }),
    ).toEqual({ status: "denied", reason: "policy" });
    await appendAdmittedUserMessage(journal, admission);
    const request = (providerRequestId: string) =>
      captureProviderRequestContext({
        journal,
        admitted: admission,
        requestId: providerRequestId,
        provider: "messages",
        accountBindingId: "synthetic-account",
        apiKey: "synthetic-key",
      });
    const firstContext = await request("skill-authority-round-1");
    writeFileSync(authoritySkillFile, skillDocument(changedInstructions));
    const laterContext = await request("skill-authority-round-2");
    expect(laterContext.fields["system"]).toBe(firstContext.fields["system"]);
    expect(JSON.stringify(laterContext.fields)).toContain(originalInstructions);
    expect(JSON.stringify(laterContext.fields)).not.toContain(changedInstructions);
    expect((await journal.readSubmission(selectedScope))?.effects).toEqual([]);

    revokedGrants.add("workspace-read");
    await expect(request("skill-authority-revoked")).rejects.toMatchObject({
      name: "ProviderRequestContextError",
      message:
        "Selected Skill instructions are unavailable or their read authority was revoked; this message was not sent.",
    });
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);

it("live Skill settings govern future admissions without rewriting captured work", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-live-skill-settings-"));
  const workspaceA = join(temporary, "workspace-a");
  const workspaceB = join(temporary, "workspace-b");
  const stateA = join(temporary, "state-a");
  const stateB = join(temporary, "state-b");
  const sharedRoot = join(temporary, "shared-settings");
  for (const directory of [workspaceA, workspaceB, stateA, stateB, sharedRoot])
    mkdirSync(directory, { mode: 0o700 });
  for (const [workspace, instructions] of [
    [workspaceA, "Workspace A reader instructions."],
    [workspaceB, "Workspace B reader instructions."],
  ] as const) {
    const directory = join(workspace, "allowed", "reader");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(join(directory, "SKILL.md"), skillDocument(instructions));
    writeFileSync(join(workspace, "allowed", "notes.txt"), `${instructions}\n`);
  }

  const requestsA: CapturedRequest[] = [];
  let releaseFirstRequest!: () => void;
  const firstRequestGate = new Promise<void>((resolve) => (releaseFirstRequest = resolve));
  let markFirstRequestStarted!: () => void;
  const firstRequestStarted = new Promise<void>((resolve) => (markFirstRequestStarted = resolve));
  const fetcherA: typeof fetch = async (input, init) => {
    requestsA.push(captureRequest(input, init));
    if (requestsA.length === 1) {
      markFirstRequestStarted();
      await firstRequestGate;
      return response(providerEvents("messages", "final").join(""));
    }
    return response(providerEvents("messages", "final").join(""));
  };
  const fetcherB: typeof fetch = async () => response(providerEvents("messages", "final").join(""));
  const providerA = createProvider("messages", fetcherA, {
    read: "Read only the permitted project file.",
  });
  const providerB = createProvider("messages", fetcherB, {
    read: "Read only the permitted project file.",
  });
  let applicationA: PrivateRuntimeApplication | undefined;
  let applicationB: PrivateRuntimeApplication | undefined;
  let clientA: PrivateLocalConnection | undefined;
  let clientB: PrivateLocalConnection | undefined;
  let modelClient: PrivateLocalConnection | undefined;
  let pluginClient: PrivateLocalConnection | undefined;
  let notificationsA: ReturnType<typeof notificationReader> | undefined;
  let notificationsB: ReturnType<typeof notificationReader> | undefined;
  const pendingSubmissions: Promise<Uint8Array>[] = [];
  let pendingMetadata: Promise<RpcEnvelope> | undefined;
  const pendingTerminalWaits: Promise<{ notification: Notification } | { error: unknown }>[] = [];
  let releaseMetadata!: () => void;
  const metadataGate = new Promise<void>((resolve) => (releaseMetadata = resolve));
  let markMetadataStarted!: () => void;
  const metadataStarted = new Promise<void>((resolve) => (markMetadataStarted = resolve));
  let bodyError: unknown;
  let bodyFailed = false;
  try {
    const grantsA = [
      { id: "workspace-read-a", directory: "allowed", operations: ["read"] as const },
    ];
    const grantsB = [
      { id: "workspace-read-b", directory: "allowed", operations: ["read"] as const },
    ];
    const startedA = await startPrivateRuntimeApplication({
      stateDirectory: stateA,
      workspaceDirectory: workspaceA,
      skillsSettingsRootDirectory: sharedRoot,
      provider: providerA,
      grants: grantsA,
    });
    applicationA = startedA;
    const startedB = await startPrivateRuntimeApplication({
      stateDirectory: stateB,
      workspaceDirectory: workspaceB,
      skillsSettingsRootDirectory: sharedRoot,
      provider: providerB,
      grants: grantsB,
    });
    applicationB = startedB;
    const connectedA = await connectPrivateLocalService({
      socketPath: startedA.socketPath,
      credentialPath: startedA.credentialPaths.user,
    });
    clientA = connectedA;
    const connectedB = await connectPrivateLocalService({
      socketPath: startedB.socketPath,
      credentialPath: startedB.credentialPaths.user,
    });
    clientB = connectedB;
    const connectedModel = await connectPrivateLocalService({
      socketPath: startedA.socketPath,
      credentialPath: startedA.credentialPaths.model,
    });
    modelClient = connectedModel;
    const connectedPlugin = await connectPrivateLocalService({
      socketPath: startedA.socketPath,
      credentialPath: startedA.credentialPaths.plugin,
    });
    pluginClient = connectedPlugin;
    if (!applicationA || !applicationB || !clientA || !clientB || !modelClient || !pluginClient)
      throw new Error("live Skills runtime clients were not connected");
    const activeApplicationA = applicationA;
    const activeApplicationB = applicationB;
    const activeClientA = clientA;
    const activeClientB = clientB;
    const activeModelClient = modelClient;
    const activePluginClient = pluginClient;
    const activeNotificationsA = notificationReader(activeClientA);
    const activeNotificationsB = notificationReader(activeClientB);
    notificationsA = activeNotificationsA;
    notificationsB = activeNotificationsB;

    const socketA = activeApplicationA.socketPath;
    const socketB = activeApplicationB.socketPath;
    const openedA = object(result(await rpc(activeClientA, "client.runtime.open", {})));
    const openedB = object(result(await rpc(activeClientB, "client.runtime.open", {})));
    const profileA = object(openedA["profile"])["id"];
    const profileB = object(openedB["profile"])["id"];
    if (typeof profileA !== "string" || typeof profileB !== "string")
      throw new Error("runtime omitted its profile identity");
    await confirmReadConsent(stateA, workspaceA, profileA);
    await confirmReadConsent(stateB, workspaceB, profileB);
    const settingRead = async (client: PrivateLocalConnection, profileId: string) =>
      object(
        result(
          await rpc(client, "client.skills.settings.get", {
            profileId,
            discoverSkillIds: ["reader"],
          }),
        ),
      );

    const globalEnabled = object(
      result(
        await rpc(activeClientA, "client.skills.settings.set", {
          scope: "global",
          expectedRevision: 0,
          selectedSkillIds: ["reader"],
          enabled: { reader: true },
        }),
      ),
    );
    expect(globalEnabled).toMatchObject({ status: "updated", revision: 1 });
    const initialA = await settingRead(activeClientA, profileA);
    const initialB = await settingRead(activeClientB, profileB);
    expect(initialA["projectIdentity"]).toBe(realpathSync(workspaceA));
    expect(initialB["projectIdentity"]).toBe(realpathSync(workspaceB));
    expect(object(initialA["effective"])["selectionSource"]).toEqual({ kind: "global" });
    expect(object(initialB["effective"])["selectedSkillIds"]).toEqual(["reader"]);
    const metadataA = object((initialA["skills"] as ControlValue[])[0]);
    const metadataB = object((initialB["skills"] as ControlValue[])[0]);
    expect(object(metadataA["source"])["rootDirectory"]).toBe(join(workspaceA, "allowed"));
    expect(object(metadataB["source"])["rootDirectory"]).toBe(join(workspaceB, "allowed"));

    const deniedModelUpdate = await rpc(activeModelClient, "client.skills.settings.set", {
      scope: "project",
      expectedRevision: 1,
      enabled: { reader: false },
    });
    const deniedPluginUpdate = await rpc(activePluginClient, "client.skills.settings.set", {
      scope: "global",
      expectedRevision: 1,
      selectedSkillIds: [],
    });
    expect(deniedModelUpdate).toMatchObject({ kind: "response", error: { code: -32001 } });
    expect(deniedPluginUpdate).toMatchObject({ kind: "response", error: { code: -32001 } });
    expect(
      object(
        result(
          await rpc(activeClientA, "client.skills.settings.set", {
            scope: "project",
            expectedRevision: 1,
            enabled: { reader: false },
          }),
        ),
      ),
    ).toMatchObject({ status: "updated", revision: 2 });
    const disabledA = await settingRead(activeClientA, profileA);
    const stillEnabledB = await settingRead(activeClientB, profileB);
    expect(object(disabledA["effective"])["disabledSkillIds"]).toEqual(["reader"]);
    expect(disabledA["skills"]).toEqual([]);
    expect(object(stillEnabledB["effective"])["enabledSkillIds"]).toEqual(["reader"]);
    expect((stillEnabledB["skills"] as ControlValue[]).length).toBe(1);

    expect(
      object(
        result(
          await rpc(activeClientA, "client.skills.settings.clear", {
            scope: "project",
            expectedRevision: 2,
            enabledSkillIds: ["reader"],
          }),
        ),
      ),
    ).toMatchObject({ status: "updated", revision: 3 });
    expect(
      object((await settingRead(activeClientA, profileA))["effective"])["enabledSkillIds"],
    ).toEqual(["reader"]);

    fileGrantStatBarrier.path = join(workspaceA, "allowed");
    fileGrantStatBarrier.started = markMetadataStarted;
    fileGrantStatBarrier.gate = metadataGate;
    pendingMetadata = rpc(activeClientA, "client.skills.settings.get", {
      profileId: profileA,
      discoverSkillIds: ["reader"],
    });
    await waitForBarrier(metadataStarted, "Skill metadata discovery");
    expect(
      object(
        result(
          await rpc(activeClientB, "client.skills.settings.set", {
            scope: "global",
            expectedRevision: 3,
            enabled: { reader: false },
          }),
        ),
      ),
    ).toMatchObject({ status: "updated", revision: 4 });
    releaseMetadata();
    expect(await pendingMetadata).toMatchObject({ kind: "response", error: { code: -32008 } });
    fileGrantStatBarrier.path = undefined;
    fileGrantStatBarrier.started = undefined;
    fileGrantStatBarrier.gate = undefined;

    const disabledB = await settingRead(activeClientB, profileB);
    expect(object(disabledB["effective"])["enablement"]).toMatchObject({
      reader: { enabled: false, source: "global" },
    });
    expect(disabledB["skills"]).toEqual([]);
    expect(
      object(
        result(
          await rpc(activeClientA, "client.skills.settings.set", {
            scope: "project",
            expectedRevision: 4,
            enabled: { reader: true },
          }),
        ),
      ),
    ).toMatchObject({ status: "updated", revision: 5 });
    expect(
      object((await settingRead(activeClientA, profileA))["effective"])["enabledSkillIds"],
    ).toEqual(["reader"]);
    expect(
      object((await settingRead(activeClientB, profileB))["effective"])["disabledSkillIds"],
    ).toEqual(["reader"]);
    expect(
      object(
        result(
          await rpc(activeClientA, "client.skills.settings.clear", {
            scope: "project",
            expectedRevision: 5,
            enabledSkillIds: ["reader"],
          }),
        ),
      ),
    ).toMatchObject({ status: "updated", revision: 6 });
    expect(
      object((await settingRead(activeClientA, profileA))["effective"])["disabledSkillIds"],
    ).toEqual(["reader"]);
    expect(
      object(
        result(
          await rpc(activeClientB, "client.skills.settings.set", {
            scope: "global",
            expectedRevision: 6,
            enabled: { reader: true },
          }),
        ),
      ),
    ).toMatchObject({ status: "updated", revision: 7 });

    const terminalBeforeDisable = activeNotificationsA.wait("runtime.session.terminal").then(
      (notification) => ({ notification }),
      (error: unknown) => ({ error }),
    );
    pendingTerminalWaits.push(terminalBeforeDisable);
    const readyA = object(result(await rpc(activeClientA, "client.runtime.open", {})));
    const submissionId = "skill-captured-before-disable";
    const accepted = waitForAdmittedTarget(activeNotificationsA, submissionId);
    const firstSubmission = activeClientA.sendFrame(
      encodeRpcRequest("client.session.submit", "skill-captured-before-disable-rpc", {
        sequenceId: submissionId,
        payload: { text: "Use the selected reader." },
        selectionRevision: readyA["selectionRevision"],
      }),
    );
    pendingSubmissions.push(firstSubmission);
    await accepted;
    await waitForBarrier(firstRequestStarted, "admitted provider request");
    expect(JSON.stringify(requestsA[0]?.body)).toContain("Workspace A reader instructions.");
    expect(
      object(
        result(
          await rpc(activeClientB, "client.skills.settings.set", {
            scope: "global",
            expectedRevision: 7,
            enabled: { reader: false },
          }),
        ),
      ),
    ).toMatchObject({ status: "updated", revision: 8 });
    releaseFirstRequest();
    expect(result(parseRpcEnvelope(await firstSubmission))).toMatchObject({ status: "admitted" });
    const completedTerminal = await terminalBeforeDisable;
    if ("error" in completedTerminal) throw completedTerminal.error;
    expect(object(completedTerminal.notification.params)["status"]).toBe("completed");
    expect(
      object((await settingRead(activeClientA, profileA))["effective"])["disabledSkillIds"],
    ).toEqual(["reader"]);
    expect(requestsA).toHaveLength(1);

    const terminalWhileDisabled = activeNotificationsA.wait("runtime.session.terminal").then(
      (notification) => ({ notification }),
      (error: unknown) => ({ error }),
    );
    pendingTerminalWaits.push(terminalWhileDisabled);
    const readyWhileDisabled = object(result(await rpc(activeClientA, "client.runtime.open", {})));
    const disabledId = "skill-disabled-future-admission";
    const disabledAccepted = waitForAdmittedTarget(activeNotificationsA, disabledId);
    const disabledSubmission = activeClientA.sendFrame(
      encodeRpcRequest("client.session.submit", "skill-disabled-future-admission-rpc", {
        sequenceId: disabledId,
        payload: { text: "The disabled Skill must not be sent." },
        selectionRevision: readyWhileDisabled["selectionRevision"],
      }),
    );
    pendingSubmissions.push(disabledSubmission);
    await disabledAccepted;
    expect(result(parseRpcEnvelope(await disabledSubmission))).toMatchObject({
      status: "admitted",
    });
    const failedTerminal = await terminalWhileDisabled;
    if ("error" in failedTerminal) throw failedTerminal.error;
    expect(object(failedTerminal.notification.params)["status"]).toBe("failed");
    expect(requestsA).toHaveLength(1);

    const profileList = object(result(await rpc(activeClientA, "client.profile.list", {})))[
      "profiles"
    ];
    expect(Array.isArray(profileList)).toBe(true);
    expect((profileList as ControlValue[]).map((profile) => object(profile)["id"])).toEqual([
      profileA,
    ]);
    expect(activeApplicationA.socketPath).toBe(socketA);
    expect(activeApplicationB.socketPath).toBe(socketB);
  } catch (error) {
    bodyFailed = true;
    bodyError = error;
  }
  releaseFirstRequest();
  releaseMetadata();
  const cleanupErrors: unknown[] = [];
  const pendingResults = await Promise.allSettled([
    ...(pendingMetadata ? [pendingMetadata] : []),
    ...pendingSubmissions,
    ...pendingTerminalWaits,
  ]);
  for (const pending of pendingResults) {
    if (pending.status === "rejected" && pending.reason !== bodyError)
      cleanupErrors.push(pending.reason);
  }
  for (const terminalWait of pendingTerminalWaits) {
    const terminal = await terminalWait;
    if ("error" in terminal && terminal.error !== bodyError) cleanupErrors.push(terminal.error);
  }
  fileGrantStatBarrier.path = undefined;
  fileGrantStatBarrier.started = undefined;
  fileGrantStatBarrier.gate = undefined;
  for (const notifications of [notificationsA, notificationsB]) {
    try {
      notifications?.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  const clientResultsA = await Promise.allSettled([
    clientA?.close(),
    modelClient?.close(),
    pluginClient?.close(),
  ]);
  const clientResultsB = await Promise.allSettled([clientB?.close()]);
  let resourcesClosed = true;
  for (const closeOutcome of [...clientResultsA, ...clientResultsB]) {
    if (closeOutcome.status === "rejected") {
      resourcesClosed = false;
      cleanupErrors.push(closeOutcome.reason);
    }
  }
  const applicationResults = await Promise.allSettled([
    closeRuntimeApplication(applicationA),
    closeRuntimeApplication(applicationB),
  ]);
  for (const closeOutcome of applicationResults) {
    if (closeOutcome.status === "rejected") {
      resourcesClosed = false;
      cleanupErrors.push(closeOutcome.reason);
    }
  }
  if (resourcesClosed) {
    try {
      rmSync(temporary, { recursive: true, force: true });
    } catch (error) {
      cleanupErrors.push(error);
    }
  } else {
    cleanupErrors.push(new Error("runtime resources did not close; temporary state was retained"));
  }
  if (cleanupErrors.length > 0) {
    if (bodyFailed) cleanupErrors.unshift(bodyError);
    throw new AggregateError(cleanupErrors, "live Skill settings case cleanup failed");
  }
  if (bodyFailed) throw bodyError;
}, 20_000);

it("admitted requests publish only transient reported usage", async () => {
  for (const format of ["responses", "messages", "generate-content"] as const) {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-usage-"));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    const file = join(workspaceDirectory, filePath);
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
    writeFileSync(file, before);

    const requests: CapturedRequest[] = [];
    const usage = reportedProviderUsage(format);
    const selectedFetcher: typeof fetch = async (input, init) => {
      requests.push(captureRequest(input, init));
      if (requests.length === 1)
        return response(providerEvents(format, "read", filePath, usage).join(""));
      if (requests.length === 2)
        return response(providerEvents(format, "final", filePath, null).join(""));
      throw new Error("provider request limit was exceeded");
    };
    const provider = createProvider(format, selectedFetcher, {
      read: "Read the selected project file.",
    });
    let application: PrivateRuntimeApplication | undefined;
    let client: PrivateLocalConnection | undefined;
    let notifications: ReturnType<typeof notificationReader> | undefined;
    try {
      application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
        provider,
        grants: [{ id: "workspace", directory: "allowed", operations: ["read"] }],
      });
      client = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      notifications = notificationReader(client);
      const opened = object(result(await rpc(client, "client.runtime.open", {})));
      await confirmReadConsent(
        stateDirectory,
        workspaceDirectory,
        object(opened["profile"])["id"] as string,
      );
      const submissionId = `usage-${format}`;
      const admittedTarget = waitForAdmittedTarget(notifications, submissionId);
      const usageNotice = notifications.wait("runtime.session.usage");
      const terminalNotice = notifications.wait("runtime.session.terminal");
      const submitted = client.sendFrame(
        encodeRpcRequest("client.session.submit", `submit-${submissionId}`, {
          sequenceId: submissionId,
          payload: { text: "Show the selected response." },
          selectionRevision: opened["selectionRevision"],
        }),
      );

      const [target, notice] = await Promise.all([admittedTarget, usageNotice]);
      const params = object(notice.params);
      expect(params).toMatchObject({
        identity: target["identity"],
        submissionId,
        execution: target["execution"],
      });
      expect(params).not.toHaveProperty("debug_extension");
      expect(JSON.stringify(params)).not.toContain("discard this field");
      expect(JSON.stringify(params)).not.toContain(`synthetic-key-${format}`);
      expect(params["calls"]).toHaveLength(2);

      const expectedCall =
        format === "responses"
          ? {
              request: 1,
              provider: format,
              inputTokens: 9,
              outputTokens: 0,
              totalTokens: 9,
              cachedInputTokens: 0,
              reasoningOutputTokens: null,
            }
          : format === "messages"
            ? {
                request: 1,
                provider: format,
                inputTokens: 9,
                outputTokens: 0,
                cacheCreationInputTokens: null,
                cacheReadInputTokens: 0,
              }
            : {
                request: 1,
                provider: format,
                promptTokens: 9,
                candidateTokens: 0,
                totalTokens: 9,
                cachedContentTokens: 0,
                thoughtTokens: null,
                toolUsePromptTokens: null,
              };
      const missingCall =
        format === "responses"
          ? {
              request: 2,
              provider: format,
              inputTokens: null,
              outputTokens: null,
              totalTokens: null,
              cachedInputTokens: null,
              reasoningOutputTokens: null,
            }
          : format === "messages"
            ? {
                request: 2,
                provider: format,
                inputTokens: null,
                outputTokens: null,
                cacheCreationInputTokens: null,
                cacheReadInputTokens: null,
              }
            : {
                request: 2,
                provider: format,
                promptTokens: null,
                candidateTokens: null,
                totalTokens: null,
                cachedContentTokens: null,
                thoughtTokens: null,
                toolUsePromptTokens: null,
              };
      expect(params["calls"]).toEqual([expectedCall, missingCall]);

      const terminal = object((await terminalNotice).params);
      expect(terminal["status"]).toBe("completed");
      expect(terminal["snapshot"]).not.toHaveProperty("usage");
      expect(JSON.stringify(terminal["snapshot"])).not.toContain("discard this field");
      expect(requests).toHaveLength(2);
      expect(requests[1]?.body).not.toHaveProperty("usage");
      expect(JSON.stringify(requests[1]?.body)).not.toContain("inputTokens");
      expect(JSON.stringify(requests[1]?.body)).not.toContain("debug_extension");
      expect(result(parseRpcEnvelope(await submitted))).toMatchObject({ status: "admitted" });
    } finally {
      await closeRuntime(client, undefined, notifications, application);
      rmSync(temporary, { recursive: true, force: true });
    }
  }
});

it("private runtime binds selected native provider and approved file continuation", async () => {
  for (const format of ["responses", "messages", "generate-content"] as const) {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-provider-"));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    const file = join(workspaceDirectory, filePath);
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
    writeFileSync(file, before);

    const requests: CapturedRequest[] = [];
    const read = providerEvents(format, "read");
    const [firstChunk, rest] = read;
    if (firstChunk === undefined || rest === undefined)
      throw new Error("native read fixture must include a gated continuation");
    const held = hold(firstChunk, rest);
    const selectedFetcher = fetcher(format, held, requests);
    const toolDescriptions = { read: "Read only the permitted project file." };
    const provider = createProvider(format, selectedFetcher, toolDescriptions);
    let application: PrivateRuntimeApplication | undefined;
    let client: PrivateLocalConnection | undefined;
    let approvalClient: PrivateLocalConnection | undefined;
    let notifications: ReturnType<typeof notificationReader> | undefined;
    let submit: Promise<Uint8Array> | undefined;
    let settled = false;
    let approval: ControlObject | undefined;

    try {
      application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
        provider,
        commandPolicy: { grants: [] },
        grants: [{ id: "workspace", directory: "allowed", operations: ["read", "edit"] }],
      });
      toolDescriptions.read = "Late bootstrap mutation must not affect an admitted request.";
      client = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      approvalClient = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      notifications = notificationReader(client);
      const opened = object(result(await rpc(client, "client.runtime.open", {})));
      const profileId = object(opened["profile"])["id"];
      if (typeof profileId !== "string") throw new Error("runtime profile id was missing");

      const override = await rpc(client, "client.session.submit", {
        sequenceId: `override-${format}`,
        payload: { text: "attempt provider override" },
        selectionRevision: opened["selectionRevision"],
        provider: "messages",
        accountId: "untrusted-account",
      });
      expect(override).toMatchObject({ kind: "response", error: { code: -32602 } });
      expect(requests).toHaveLength(0);

      mutate(provider, format === "messages" ? "generate-content" : "messages");
      const progressPromise = notifications.wait("runtime.session.progress");
      void progressPromise.catch(() => undefined);
      submit = client.sendFrame(
        encodeRpcRequest("client.session.submit", `submit-${format}`, {
          sequenceId: `submission-${format}`,
          payload: { text: "Read and update the selected file." },
          selectionRevision: opened["selectionRevision"],
        }),
      );
      void submit.then(
        () => (settled = true),
        () => (settled = true),
      );
      const progressNotice = await progressPromise;
      const progressText = object(progressNotice.params)["text"];
      expect(progressText).toContain(progress);
      expect(progressText).not.toContain(`synthetic-key-${format}`);
      expect(held.released).toBe(false);
      expect(result(parseRpcEnvelope(await submit))).toMatchObject({ status: "admitted" });

      mutate(provider, format === "messages" ? "responses" : "messages");
      held.release();
      const readApproval = object((await notifications.wait("runtime.approval.pending")).params);
      expect(readApproval).toMatchObject({ operation: "read", path: filePath });
      expect(
        await rpc(approvalClient, "client.approval.decide", {
          approval: readApproval,
          decision: "allow-once",
        }),
      ).toMatchObject({ kind: "response", result: { decision: "allow-once" } });
      approval = object((await notifications.wait("runtime.approval.pending")).params);
      expect(approval).toMatchObject({
        path: filePath,
        expectedRevision: `sha256:${createHash("sha256").update(before).digest("hex")}`,
        replacement: after,
      });
      expect(
        await rpc(approvalClient, "client.approval.decide", {
          approval: { ...approval, path: "allowed/other.txt" },
          decision: "allow-once",
        }),
      ).toMatchObject({ kind: "response", error: { code: -32007 } });
      expect(
        object(result(await rpc(approvalClient, "client.runtime.open", {})))["pendingApproval"],
      ).toMatchObject({ path: filePath });
      expect(
        await rpc(approvalClient, "client.approval.decide", { approval, decision: "allow-once" }),
      ).toMatchObject({ kind: "response", result: { decision: "allow-once" } });

      const terminal = object((await notifications.wait("runtime.session.terminal")).params);
      expect(terminal).toMatchObject({ status: "completed", text: finalText });
      expectTranscriptTurn(
        object(terminal["snapshot"]),
        "Read and update the selected file.",
        finalText,
        "completed",
        2,
        [progress],
      );
      expect(readFileSync(file, "utf8")).toBe(after);
      expect(result(parseRpcEnvelope(await submit))).toMatchObject({ status: "admitted" });
      assertRequests(format, requests);

      expect(
        result(await rpc(approvalClient, "client.profile.open", { profileId })),
      ).toHaveProperty("profile");
      expectTranscriptTurn(
        object(result(await rpc(approvalClient, "client.runtime.open", {}))),
        "Read and update the selected file.",
        finalText,
        "completed",
        2,
        [progress],
      );
      expect(requests).toHaveLength(3);
    } finally {
      held.release();
      if (submit && !settled && approvalClient) {
        try {
          const pending =
            approval ??
            object(
              object(result(await rpc(approvalClient, "client.runtime.open", {})))[
                "pendingApproval"
              ],
            );
          await rpc(approvalClient, "client.approval.decide", {
            approval: pending,
            decision: "deny",
          });
        } catch {
          // Keep cleanup bounded after a failed provider or approval wait.
        }
        await Promise.race([
          submit.then(
            () => undefined,
            () => undefined,
          ),
          new Promise<void>((resolve) => setTimeout(resolve, 4_000)),
        ]);
      }
      await closeRuntime(client, approvalClient, notifications, application);
      rmSync(temporary, { recursive: true, force: true });
    }
  }

  const temp = mkdtempSync(join(realpathSync(tmpdir()), "sypi-invalid-provider-"));
  const paths = {
    stateDirectory: join(temp, "state-not-created"),
    workspaceDirectory: join(temp, "workspace-not-created"),
  };
  const base = {
    label: "Synthetic invalid",
    credentialReference: "credential-invalid",
    modelReference: "model-invalid",
    selection: { accountId: "account-invalid", apiKey: "key-invalid", model: "model-invalid" },
    fetcher: forbiddenFetcher,
  };
  try {
    await expect(
      startPrivateRuntimeApplication({
        ...paths,
        provider: uncheckedProvider({ ...base, kind: "unknown" }),
      }),
    ).rejects.toThrow("private runtime provider kind is unsupported");
    for (const limit of [undefined, 0, 1.5]) {
      await expect(
        startPrivateRuntimeApplication({
          ...paths,
          provider: uncheckedProvider({
            ...base,
            kind: "messages",
            ...(limit === undefined ? {} : { maxOutputTokens: limit }),
          }),
        }),
      ).rejects.toThrow("native provider requires a positive safe output token limit");
    }
    for (const toolDescriptions of [
      { remove: "not an executable tool" },
      { read: 42 },
      { read: base.selection.apiKey },
    ]) {
      let error: unknown;
      try {
        await startPrivateRuntimeApplication({
          ...paths,
          provider: uncheckedProvider({ ...base, toolDescriptions }),
        });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(TypeError);
      expect(String(error)).not.toContain(base.selection.apiKey);
      expect(existsSync(paths.stateDirectory)).toBe(false);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 15_000);

function capturedFileToolResult(
  requests: readonly CapturedRequest[],
  callId: string,
): ControlObject {
  const outputs = requests.flatMap(({ body }) => {
    const input = body["input"];
    if (!Array.isArray(input)) throw new Error("provider request omitted input history");
    return input
      .map((value) => object(value))
      .filter((entry) => entry["type"] === "function_call_output" && entry["call_id"] === callId)
      .map((entry) => entry["output"]);
  });
  expect(outputs.length, `tool output for ${callId}`).toBeGreaterThan(0);
  // Later requests may carry the same history, but must not rewrite an earlier result.
  expect(new Set(outputs).size, `stable tool output for ${callId}`).toBe(1);
  const output = outputs[0];
  if (typeof output !== "string")
    throw new Error("provider request omitted serialized tool output");
  return object(parseControlFrame(new TextEncoder().encode(`${output}\n`)).value);
}

it("private file grant revocation is user-owned and isolates admitted work", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-file-grant-revocation-"));
  const stateDirectory = join(temporary, "state");
  const otherStateDirectory = join(temporary, "other-state");
  const workspaceDirectory = join(temporary, "workspace");
  const note = join(workspaceDirectory, filePath);
  const otherNote = join(workspaceDirectory, "other/notes.txt");
  const createdBeforeRevoke = join(workspaceDirectory, "allowed/created.txt");
  const pendingPath = join(workspaceDirectory, "allowed/pending.txt");
  const blockedPath = join(workspaceDirectory, "allowed/blocked.txt");
  const registrationRacePath = join(workspaceDirectory, "allowed/registration-race.txt");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(otherStateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "other"), { recursive: true, mode: 0o700 });
  writeFileSync(note, before);
  writeFileSync(otherNote, "unrelated grant data\n");

  const mainGrant = {
    id: "main",
    directory: "allowed",
    operations: ["read", "edit", "write"] as const,
  };
  const grants = [
    mainGrant,
    { id: "unrelated", directory: "other", operations: ["read"] as const },
  ];
  const requests: CapturedRequest[] = [];
  const otherRequests: CapturedRequest[] = [];
  const toolDescriptions = {
    read: "Read only the permitted project file.",
    edit: "Replace the permitted text file after approval.",
    write: "Create or replace the selected permitted file after approval.",
  };
  const callResponse = (
    id: string,
    calls: readonly {
      readonly callId: string;
      readonly name: "read" | "edit" | "write";
      readonly args: ControlObject;
    }[],
  ): Response => {
    const items = calls.map((call, index) =>
      functionItem(`${id}-item-${index}`, call.callId, call.name, call.args),
    );
    return response(
      items.map((item, index) => responsesCall(id, index, item)).join("") +
        responsesDone(id, items),
    );
  };
  const finalResponse = (id: string): Response => {
    const item = textItem(`${id}-text`, finalText);
    return response(responsesText(id, 0, `${id}-text`, finalText) + responsesDone(id, [item]));
  };
  const pendingFinalId = "grant-pending-final";
  const pendingFinalText = "The pending write was denied.";
  const pendingFinalItem = textItem(`${pendingFinalId}-text`, pendingFinalText);
  const heldRevokedFinal = hold(
    responsesText(pendingFinalId, 0, `${pendingFinalId}-text`, pendingFinalText),
    responsesDone(pendingFinalId, [pendingFinalItem]),
  );
  let releaseRevokedFinalStarted!: () => void;
  const revokedFinalStarted = new Promise<void>((resolve) => {
    releaseRevokedFinalStarted = resolve;
  });
  let releaseTargetStat!: () => void;
  let targetStatStarted!: () => void;
  const heldTargetStat = new Promise<void>((resolve) => {
    releaseTargetStat = resolve;
  });
  const targetStatReached = new Promise<void>((resolve) => {
    targetStatStarted = resolve;
  });
  const primaryFetcher: typeof fetch = async (input, init) => {
    requests.push(captureRequest(input, init));
    switch (requests.length) {
      case 1:
        return callResponse("grant-before", [
          { callId: "read-before", name: "read", args: { path: filePath } },
          {
            callId: "write-before",
            name: "write",
            args: {
              path: "allowed/created.txt",
              mode: "create",
              expectedRevision: "target-absent",
              content: "created before revocation\n",
            },
          },
          {
            callId: "edit-before-revoke",
            name: "edit",
            args: {
              path: filePath,
              expectedRevision: `sha256:${createHash("sha256").update(before).digest("hex")}`,
              replacement: after,
            },
          },
        ]);
      case 2:
        return finalResponse("grant-before-final");
      case 3:
        return callResponse("grant-pending", [
          {
            callId: "write-pending-revoke",
            name: "write",
            args: {
              path: "allowed/pending.txt",
              mode: "create",
              expectedRevision: "target-absent",
              content: "must not be created\n",
            },
          },
        ]);
      case 4:
        releaseRevokedFinalStarted();
        return heldRevokedFinal.response;
      case 5:
        return callResponse("grant-blocked", [
          {
            callId: "write-after-revoke",
            name: "write",
            args: {
              path: "allowed/blocked.txt",
              mode: "create",
              expectedRevision: "target-absent",
              content: "must remain absent\n",
            },
          },
        ]);
      case 6:
        return finalResponse("grant-blocked-final");
      case 7:
        return callResponse("grant-unrelated", [
          {
            callId: "read-unrelated-grant",
            name: "read",
            args: { path: "other/notes.txt" },
          },
        ]);
      case 8:
        return finalResponse("grant-unrelated-final");
      default:
        throw new Error("file grant revocation provider request limit exceeded");
    }
  };
  const otherFetcher: typeof fetch = async (input, init) => {
    otherRequests.push(captureRequest(input, init));
    if (otherRequests.length === 1) {
      return callResponse("other-runtime-read", [
        { callId: "read-other-runtime", name: "read", args: { path: filePath } },
      ]);
    }
    if (otherRequests.length === 2) return finalResponse("other-runtime-final");
    if (otherRequests.length === 3) {
      return callResponse("other-runtime-registration-race", [
        {
          callId: "write-before-approval-registration",
          name: "write",
          args: {
            path: "allowed/registration-race.txt",
            mode: "create",
            expectedRevision: "target-absent",
            content: "must not be created before approval registration\n",
          },
        },
      ]);
    }
    if (otherRequests.length === 4) return finalResponse("other-runtime-race-final");
    throw new Error("second runtime provider request limit exceeded");
  };
  let application: PrivateRuntimeApplication | undefined;
  let otherApplication: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let approvalClient: PrivateLocalConnection | undefined;
  let modelClient: PrivateLocalConnection | undefined;
  let pluginClient: PrivateLocalConnection | undefined;
  let otherClient: PrivateLocalConnection | undefined;
  let otherApprovalClient: PrivateLocalConnection | undefined;
  let notifications: ReturnType<typeof notificationReader> | undefined;
  let otherNotifications: ReturnType<typeof notificationReader> | undefined;
  const submissions: Promise<Uint8Array>[] = [];
  let pendingApproval: ControlObject | undefined;
  let testFailure: unknown;
  let testFailed = false;

  try {
    const startingApplication = startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: createProvider("responses", primaryFetcher, toolDescriptions),
      grants,
    });
    Reflect.set(mainGrant, "id", "mutated-after-start");
    Reflect.set(mainGrant, "operations", ["read"]);
    application = await startingApplication;
    otherApplication = await startPrivateRuntimeApplication({
      stateDirectory: otherStateDirectory,
      workspaceDirectory,
      provider: createProvider("responses", otherFetcher, toolDescriptions),
      grants: [
        { id: "main", directory: "allowed", operations: ["read", "edit", "write"] },
        { id: "foreign-only", directory: "other", operations: ["read"] },
      ],
    });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
      clientInstanceId: "private-user",
    });
    approvalClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    modelClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.model,
    });
    pluginClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.plugin,
    });
    otherClient = await connectPrivateLocalService({
      socketPath: otherApplication.socketPath,
      credentialPath: otherApplication.credentialPaths.user,
    });
    otherApprovalClient = await connectPrivateLocalService({
      socketPath: otherApplication.socketPath,
      credentialPath: otherApplication.credentialPaths.user,
    });
    notifications = notificationReader(client);
    otherNotifications = notificationReader(otherClient);

    const submitTurn = async (
      connection: PrivateLocalConnection,
      reader: ReturnType<typeof notificationReader>,
      id: string,
      text: string,
    ) => {
      const snapshot = object(result(await rpc(connection, "client.runtime.open", {})));
      const target = waitForAdmittedTarget(reader, id);
      const terminal = reader.wait("runtime.session.terminal");
      const submission = connection.sendFrame(
        encodeRpcRequest("client.session.submit", `${id}-rpc`, {
          sequenceId: id,
          payload: { text },
          selectionRevision: snapshot["selectionRevision"],
        }),
      );
      submissions.push(submission);
      return { target: await target, terminal, submission };
    };

    const firstId = "grant-revoke-before";
    const firstTurn = await submitTurn(
      client,
      notifications,
      firstId,
      "Read and update the selected file, then create another one.",
    );
    const firstTarget = firstTurn.target;

    const readApproval = object((await notifications.wait("runtime.approval.pending")).params);
    expect(readApproval).toMatchObject({ operation: "read", path: filePath });
    expect(
      await rpc(approvalClient, "client.approval.decide", {
        approval: readApproval,
        decision: "allow-once",
      }),
    ).toMatchObject({ kind: "response", result: { decision: "allow-once" } });
    pendingApproval = object((await notifications.wait("runtime.approval.pending")).params);
    expect(pendingApproval).toMatchObject({
      operation: "create",
      grantId: `consent:sha256:${createHash("sha256")
        .update(JSON.stringify(["write", "write-before", createdBeforeRevoke]))
        .digest("hex")}`,
      path: "allowed/created.txt",
    });
    for (const nonUser of [modelClient, pluginClient]) {
      if (!nonUser) throw new Error("non-user test connection is missing");
      expect(await rpc(nonUser, "client.file.grant.revoke", { grantId: "main" })).toMatchObject({
        kind: "response",
        error: { code: -32001, message: "user principal required" },
      });
    }
    expect(
      await rpc(approvalClient, "client.file.grant.revoke", { grantId: "bad\0id" }),
    ).toMatchObject({ kind: "response", error: { code: -32602 } });
    expect(
      await rpc(approvalClient, "client.file.grant.revoke", { grantId: "foreign-only" }),
    ).toMatchObject({ kind: "response", error: { code: -32004 } });
    expect(
      await rpc(approvalClient, "client.file.grant.revoke", {
        grantId: "main",
        principal: "user",
        operations: ["write"],
      }),
    ).toMatchObject({ kind: "response", error: { code: -32602 } });
    const pendingSnapshot = object(result(await rpc(approvalClient, "client.runtime.open", {})));
    expect(pendingSnapshot["pendingApproval"]).toEqual(pendingApproval);
    expect(pendingSnapshot["activeStop"]).toEqual({ ...firstTarget, status: "active" });
    expect(existsSync(createdBeforeRevoke)).toBe(false);
    expect(
      await rpc(approvalClient, "client.approval.decide", {
        approval: pendingApproval,
        decision: "allow-once",
      }),
    ).toMatchObject({ kind: "response", result: { decision: "allow-once" } });

    pendingApproval = object((await notifications.wait("runtime.approval.pending")).params);
    expect(pendingApproval).toMatchObject({
      operation: "edit",
      grantId: `consent:sha256:${createHash("sha256")
        .update(JSON.stringify(["edit", "edit-before-revoke", note]))
        .digest("hex")}`,
      path: filePath,
    });
    expect(
      await rpc(approvalClient, "client.approval.decide", {
        approval: pendingApproval,
        decision: "allow-once",
      }),
    ).toMatchObject({ kind: "response", result: { decision: "allow-once" } });
    const firstTerminal = object((await firstTurn.terminal).params);
    expect(firstTerminal).toMatchObject({ status: "completed", text: finalText });
    expect(result(parseRpcEnvelope(await firstTurn.submission))).toMatchObject({
      status: "admitted",
    });
    expect(readFileSync(note, "utf8")).toBe(after);
    expect(readFileSync(createdBeforeRevoke, "utf8")).toBe("created before revocation\n");
    expect(capturedFileToolResult(requests, "read-before")).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    const firstJournal = await openJournal(join(stateDirectory, "journal.sqlite"));
    try {
      const entry = await firstJournal.readSubmission({
        identity: firstTarget["identity"] as unknown as EventHistoryIdentity,
        clientId: "private-user",
        submissionId: firstId,
      });
      const fileCallIds = new Set(["read-before", "write-before", "edit-before-revoke"]);
      expect(
        entry?.effects
          .filter((effect) => fileCallIds.has(effect.effectId))
          .map(({ effectId, outcome }) => ({ effectId, outcome }))
          .toSorted((left, right) => left.effectId.localeCompare(right.effectId)),
      ).toEqual([
        { effectId: "edit-before-revoke", outcome: "completed" },
        { effectId: "read-before", outcome: "completed" },
        { effectId: "write-before", outcome: "completed" },
      ]);
    } finally {
      await firstJournal.close();
    }

    const pendingId = "grant-revoke-pending";
    const pendingTurn = await submitTurn(
      client,
      notifications,
      pendingId,
      "Create a file that still needs approval.",
    );
    const pendingTarget = pendingTurn.target;
    pendingApproval = object((await notifications.wait("runtime.approval.pending")).params);
    expect(pendingApproval).toMatchObject({
      operation: "create",
      grantId: `consent:sha256:${createHash("sha256")
        .update(JSON.stringify(["write", "write-pending-revoke", pendingPath]))
        .digest("hex")}`,
      path: "allowed/pending.txt",
    });
    expect(
      await rpc(approvalClient, "client.file.grant.revoke", { grantId: "main" }),
    ).toMatchObject({ kind: "response", result: { revoked: true } });
    await revokedFinalStarted;
    expect(
      await rpc(approvalClient, "client.file.grant.revoke", { grantId: "main" }),
    ).toMatchObject({ kind: "response", result: { revoked: true } });
    expect(
      await rpc(approvalClient, "client.approval.decide", {
        approval: pendingApproval,
        decision: "allow-once",
      }),
    ).toMatchObject({ kind: "response", error: { code: -32007 } });
    const revokedSnapshot = object(result(await rpc(approvalClient, "client.runtime.open", {})));
    expect(revokedSnapshot).not.toHaveProperty("pendingApproval");
    expect(revokedSnapshot["activeStop"]).toEqual({ ...pendingTarget, status: "active" });
    expect(existsSync(pendingPath)).toBe(false);
    expect(capturedFileToolResult(requests, "write-pending-revoke")).toMatchObject({
      status: "denied",
      reason: "approval",
    });
    heldRevokedFinal?.release();
    expect(object((await pendingTurn.terminal).params)).toMatchObject({
      status: "completed",
      text: "The pending write was denied.",
    });
    expect(result(parseRpcEnvelope(await pendingTurn.submission))).toMatchObject({
      status: "admitted",
    });
    expect(readFileSync(note, "utf8")).toBe(after);
    expect(readFileSync(createdBeforeRevoke, "utf8")).toBe("created before revocation\n");

    const blockedId = "grant-revoke-blocked";
    const blockedTurn = await submitTurn(
      client,
      notifications,
      blockedId,
      "Create a file under the revoked grant.",
    );
    expect(object((await blockedTurn.terminal).params)).toMatchObject({ status: "completed" });
    expect(result(parseRpcEnvelope(await blockedTurn.submission))).toMatchObject({
      status: "admitted",
    });
    expect(existsSync(blockedPath)).toBe(false);
    expect(capturedFileToolResult(requests, "write-after-revoke")).toMatchObject({
      status: "denied",
      reason: "revoked",
    });
    expect(object(result(await rpc(client, "client.runtime.open", {})))).not.toHaveProperty(
      "pendingApproval",
    );

    const unrelatedId = "grant-revoke-unrelated";
    const unrelatedTurn = await submitTurn(
      client,
      notifications,
      unrelatedId,
      "Read using the unrelated grant.",
    );
    const unrelatedRead = object((await notifications.wait("runtime.approval.pending")).params);
    expect(unrelatedRead).toMatchObject({ operation: "read", path: "other/notes.txt" });
    expect(
      await rpc(approvalClient, "client.approval.decide", {
        approval: unrelatedRead,
        decision: "allow-once",
      }),
    ).toMatchObject({ kind: "response", result: { decision: "allow-once" } });
    expect(object((await unrelatedTurn.terminal).params)).toMatchObject({ status: "completed" });
    expect(result(parseRpcEnvelope(await unrelatedTurn.submission))).toMatchObject({
      status: "admitted",
    });
    expect(capturedFileToolResult(requests, "read-unrelated-grant")).toMatchObject({
      status: "completed",
      operation: "read",
      text: "unrelated grant data\n",
    });

    const otherId = "grant-revoke-other-runtime";
    const otherTurn = await submitTurn(
      otherClient,
      otherNotifications,
      otherId,
      "Read the selected file from this separate runtime.",
    );
    const otherRead = object((await otherNotifications.wait("runtime.approval.pending")).params);
    expect(otherRead).toMatchObject({ operation: "read", path: filePath });
    expect(
      await rpc(otherApprovalClient, "client.approval.decide", {
        approval: otherRead,
        decision: "allow-once",
      }),
    ).toMatchObject({ kind: "response", result: { decision: "allow-once" } });
    expect(object((await otherTurn.terminal).params)).toMatchObject({ status: "completed" });
    expect(result(parseRpcEnvelope(await otherTurn.submission))).toMatchObject({
      status: "admitted",
    });
    expect(capturedFileToolResult(otherRequests, "read-other-runtime")).toMatchObject({
      status: "completed",
      operation: "read",
      text: after,
    });

    // Hold the real target-existence syscall after authority checks, before approval registration.
    fileGrantStatBarrier.path = registrationRacePath;
    fileGrantStatBarrier.started = targetStatStarted;
    fileGrantStatBarrier.gate = heldTargetStat;
    const raceTurn = await submitTurn(
      otherClient,
      otherNotifications,
      "grant-revoke-registration-race",
      "Create a file whose approval has not yet been registered.",
    );
    await targetStatReached;
    const beforeRegistration = object(
      result(await rpc(otherApprovalClient, "client.runtime.open", {})),
    );
    expect(beforeRegistration).not.toHaveProperty("pendingApproval");
    expect(beforeRegistration["activeStop"]).toEqual({ ...raceTurn.target, status: "active" });
    expect(
      await rpc(otherApprovalClient, "client.file.grant.revoke", { grantId: "main" }),
    ).toMatchObject({ kind: "response", result: { revoked: true } });
    releaseTargetStat();
    expect(object((await raceTurn.terminal).params)).toMatchObject({ status: "completed" });
    expect(result(parseRpcEnvelope(await raceTurn.submission))).toMatchObject({
      status: "admitted",
    });
    expect(
      capturedFileToolResult(otherRequests, "write-before-approval-registration"),
    ).toMatchObject({
      status: "denied",
      reason: "approval",
    });
    expect(
      object(result(await rpc(otherApprovalClient, "client.runtime.open", {}))),
    ).not.toHaveProperty("pendingApproval");
    expect(existsSync(registrationRacePath)).toBe(false);
    expect(readFileSync(note, "utf8")).toBe(after);
    expect(readFileSync(createdBeforeRevoke, "utf8")).toBe("created before revocation\n");
    expect(requests).toHaveLength(8);
    expect(otherRequests).toHaveLength(4);
  } catch (error) {
    testFailure = error;
    testFailed = true;
  }

  const cleanupFailures: unknown[] = [];
  const cleanupDeadline = process.hrtime.bigint() + 4_000_000_000n;
  type CleanupOutcome<T> =
    | { readonly kind: "completed"; readonly value: T }
    | { readonly kind: "rejected"; readonly error: unknown }
    | { readonly kind: "timeout" };
  const withinCleanupDeadline = async <T>(operation: Promise<T>): Promise<CleanupOutcome<T>> => {
    const remainingMs = Number(cleanupDeadline - process.hrtime.bigint()) / 1_000_000;
    if (remainingMs <= 0) return { kind: "timeout" };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation.then(
          (value) => ({ kind: "completed" as const, value }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        ),
        new Promise<{ readonly kind: "timeout" }>((resolve) => {
          timer = setTimeout(() => resolve({ kind: "timeout" }), remainingMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  try {
    heldRevokedFinal.release();
    releaseTargetStat();
    fileGrantStatBarrier.path = undefined;
    fileGrantStatBarrier.started = undefined;
    fileGrantStatBarrier.gate = undefined;
  } catch (error) {
    cleanupFailures.push(error);
  }
  for (const connection of [
    application && approvalClient,
    otherApplication && otherApprovalClient,
  ]) {
    if (!connection) continue;
    const revoke = await withinCleanupDeadline(
      Promise.resolve().then(() =>
        rpc(connection, "client.file.grant.revoke", { grantId: "main" }),
      ),
    );
    if (revoke.kind === "timeout") {
      cleanupFailures.push(new Error("file grant revoke exceeded cleanup deadline"));
    } else if (revoke.kind === "rejected") {
      cleanupFailures.push(revoke.error);
    } else {
      try {
        if (object(result(revoke.value))["revoked"] !== true)
          cleanupFailures.push(new Error("cleanup did not revoke the pending file grant"));
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
  }

  const settledSubmissions = await withinCleanupDeadline(Promise.allSettled(submissions));
  let submissionsQuiescent = false;
  if (settledSubmissions.kind === "timeout") {
    cleanupFailures.push(new Error("test submissions did not settle before cleanup deadline"));
  } else if (settledSubmissions.kind === "rejected") {
    cleanupFailures.push(settledSubmissions.error);
  } else {
    submissionsQuiescent = true;
    for (const submission of settledSubmissions.value) {
      if (submission.status === "rejected") cleanupFailures.push(submission.reason);
    }
  }

  try {
    notifications?.close();
  } catch (error) {
    cleanupFailures.push(error);
  }
  try {
    otherNotifications?.close();
  } catch (error) {
    cleanupFailures.push(error);
  }

  const clientClosures = [
    client,
    approvalClient,
    modelClient,
    pluginClient,
    otherClient,
    otherApprovalClient,
  ].map((connection) => Promise.resolve().then(() => connection?.close()));
  const closedClients = await withinCleanupDeadline(Promise.allSettled(clientClosures));
  let clientsQuiescent = false;
  if (closedClients.kind === "timeout") {
    cleanupFailures.push(new Error("client cleanup exceeded cleanup deadline"));
  } else if (closedClients.kind === "rejected") {
    cleanupFailures.push(closedClients.error);
  } else {
    clientsQuiescent = true;
    for (const closed of closedClients.value) {
      if (closed.status === "rejected") {
        clientsQuiescent = false;
        cleanupFailures.push(closed.reason);
      }
    }
  }

  const runtimeDrains = [application, otherApplication].map((runtime) =>
    Promise.resolve().then(() => runtime?.waitForActiveDispatches()),
  );
  const drainedRuntimes = await withinCleanupDeadline(Promise.allSettled(runtimeDrains));
  let runtimesQuiescent = false;
  if (drainedRuntimes.kind === "timeout") {
    cleanupFailures.push(new Error("runtime dispatches did not settle before cleanup deadline"));
  } else if (drainedRuntimes.kind === "rejected") {
    cleanupFailures.push(drainedRuntimes.error);
  } else {
    runtimesQuiescent = true;
    for (const drain of drainedRuntimes.value) {
      if (drain.status === "rejected") {
        runtimesQuiescent = false;
        cleanupFailures.push(drain.reason);
      }
    }
  }

  const runtimeClosures = [application, otherApplication].map((runtime) =>
    Promise.resolve().then(() => runtime?.close()),
  );
  const closedRuntimes = await withinCleanupDeadline(Promise.allSettled(runtimeClosures));
  let runtimesClosed = false;
  if (closedRuntimes.kind === "timeout") {
    cleanupFailures.push(new Error("runtime shutdown exceeded cleanup deadline"));
  } else if (closedRuntimes.kind === "rejected") {
    cleanupFailures.push(closedRuntimes.error);
  } else {
    runtimesClosed = true;
    for (const closed of closedRuntimes.value) {
      if (closed.status === "rejected") {
        runtimesClosed = false;
        cleanupFailures.push(closed.reason);
      }
    }
  }

  if (submissionsQuiescent && clientsQuiescent && runtimesQuiescent && runtimesClosed) {
    try {
      rmSync(temporary, { recursive: true, force: true });
    } catch (error) {
      cleanupFailures.push(error);
    }
  } else {
    cleanupFailures.push(new Error(`cleanup incomplete; retained test directory ${temporary}`));
  }

  if (testFailed) {
    if (cleanupFailures.length > 0)
      throw new AggregateError([testFailure, ...cleanupFailures], "test and cleanup failed");
    throw testFailure;
  }
  if (cleanupFailures.length > 0)
    throw new AggregateError(cleanupFailures, "test cleanup did not complete");
}, 30_000);

it("deleting an active profile preserves fallback stopped text after late settlement", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-delete-active-display-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const fallbackText = "Original stopped fallback reply.";
  const deletedText = "Late reply belonging only to the deleted profile.";
  const streams = [
    holdForStop(responsesText("fallback-response", 0, "fallback-message", fallbackText)),
    holdForStop(responsesText("deleted-response", 0, "deleted-message", deletedText)),
  ];
  const requests: CapturedRequest[] = [];
  const provider = createProvider(
    "responses",
    async (input, init) => {
      requests.push(captureRequest(input, init));
      const stream = streams[requests.length - 1];
      if (!stream || !init?.signal)
        throw new Error("unexpected provider request in profile deletion control");
      stream.bind(init.signal);
      return stream.response;
    },
    {},
  );
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let controlClient: PrivateLocalConnection | undefined;
  let bystander: PrivateLocalConnection | undefined;
  let notices: ReturnType<typeof notificationReader> | undefined;
  const submissions: Promise<Uint8Array>[] = [];

  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    controlClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    notices = notificationReader(client);
    const original = object(result(await rpc(client, "client.runtime.open", {})));
    const profileA = object(original["profile"])["id"];
    const created = object(
      object(
        result(
          await rpc(controlClient, "client.profile.create", { displayName: "Fallback display" }),
        ),
      )["result"],
    );
    expect(created["status"]).toBe("created");
    const profileB = object(created["profile"])["id"];
    if (typeof profileA !== "string" || typeof profileB !== "string")
      throw new Error("profile control did not create both identities");
    // New profiles do not inherit a credential binding; choose one explicitly.
    result(
      await rpc(controlClient, "client.profile.authReferences.select", {
        profileId: profileB,
        credentialReference: provider.credentialReference,
        modelReference: provider.modelReference,
      }),
    );
    result(await rpc(controlClient, "client.profile.save", { profileId: profileB }));
    const selectedB = object(
      result(await rpc(client, "client.profile.select", { profileId: profileB })),
    );
    const bAccepted = waitForAdmittedTarget(notices, "fallback-stopped");
    const bTerminal = notices.wait("runtime.session.terminal");
    const bSubmit = client.sendFrame(
      encodeRpcRequest("client.session.submit", "fallback-rpc", {
        sequenceId: "fallback-stopped",
        payload: { text: "receive fallback text before Stop" },
        selectionRevision: selectedB["selectionRevision"],
      }),
    );
    submissions.push(bSubmit);
    const bTarget = await bAccepted;
    const bStream = streams[0];
    if (!bStream) throw new Error("fallback stream missing");
    await bStream.ready;
    expect(result(await rpc(controlClient, "client.session.stop", bTarget))).toMatchObject({
      status: "pending",
    });
    await bStream.aborted;
    bStream.finish(
      responsesDone("fallback-response", [textItem("fallback-message", fallbackText)]),
    );
    await bSubmit;
    const bNotice = object((await bTerminal).params);
    expect(bNotice).toMatchObject({
      identity: bTarget["identity"],
      execution: bTarget["execution"],
      status: "stopped",
      text: fallbackText,
    });
    const viewStore = openSessionViewStore({ stateDirectory, workspaceDirectory });
    const bView = viewStore
      .loadSessionView(bTarget["identity"] as unknown as EventHistoryIdentity)
      .find((view) => view.submissionId === "fallback-stopped");
    expect(bView).toMatchObject({ status: "stopped", text: fallbackText });
    expect(transcript(object(bNotice["snapshot"]))).toContainEqual(
      expect.objectContaining({ content: fallbackText }),
    );
    result(await rpc(controlClient, "client.queue.continue", {}));

    const selectedA = object(
      result(await rpc(client, "client.profile.select", { profileId: profileA })),
    );
    const aAccepted = waitForAdmittedTarget(notices, "deleted-active");
    const moved = notices.wait("runtime.window.moved");
    const aSubmit = client.sendFrame(
      encodeRpcRequest("client.session.submit", "deleted-active-rpc", {
        sequenceId: "deleted-active",
        payload: { text: "retain this admitted owner after deletion" },
        selectionRevision: selectedA["selectionRevision"],
      }),
    );
    submissions.push(aSubmit);
    const aTarget = await aAccepted;
    const aStream = streams[1];
    if (!aStream) throw new Error("active profile stream missing");
    await aStream.ready;
    // A window showing another profile is not moved, so it hears nothing.
    bystander = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    result(await rpc(bystander, "client.profile.select", { profileId: profileB }));
    const bystanderMethods: string[] = [];
    bystander.onFrame((frame) => {
      const parsed = parseRpcEnvelope(frame);
      if (parsed.kind === "notification") bystanderMethods.push(parsed.method);
    });
    const deleted = object(
      result(await rpc(controlClient, "client.profile.delete", { profileId: profileA })),
    );
    expect(deleted["deleted"]).toBe(true);
    const fallbackSnapshot = object(deleted["snapshot"]);
    expect(fallbackSnapshot["onboarding"]).toBe("profile-deleted");
    expect(object(fallbackSnapshot["profile"])["id"]).not.toBe(profileA);
    expect(object(fallbackSnapshot["profile"])["id"]).not.toBe(profileB);
    expect(fallbackSnapshot["nextDestination"]).toMatchObject({ status: "unavailable" });
    expect(transcript(fallbackSnapshot)).toEqual([]);
    expect((await moved).params).toEqual({
      reason: "profile-deleted",
      deletedProfileId: profileA,
      profileId: object(fallbackSnapshot["profile"])["id"],
      sessionId: expect.any(String),
    });
    const selectedFallback = object(
      result(await rpc(controlClient, "client.profile.select", { profileId: profileB })),
    );
    expect(object(selectedFallback["profile"])["id"]).toBe(profileB);
    expect(transcript(selectedFallback)).toContainEqual(
      expect.objectContaining({ content: fallbackText }),
    );
    aStream.finish(responsesDone("deleted-response", [textItem("deleted-message", deletedText)]));
    expect(parseRpcEnvelope(await aSubmit)).toMatchObject({ kind: "response" });
    // Admission answers the submit; the settled record outlives the deleted profile's windows.
    const aView = await vi.waitFor(() => {
      const view = viewStore
        .loadSessionView(aTarget["identity"] as unknown as EventHistoryIdentity)
        .find((entry) => entry.submissionId === "deleted-active");
      if (!view) throw new Error("deleted-active view not recorded yet");
      return view;
    });
    expect(aView).toMatchObject({
      identity: aTarget["identity"],
      submissionId: "deleted-active",
      profileId: profileA,
      status: "completed",
      text: deletedText,
    });
    // The moved window chooses B itself; another window's selection never moves it.
    result(await rpc(client, "client.profile.select", { profileId: profileB }));
    for (const connection of [client, controlClient]) {
      const snapshot = object(result(await rpc(connection, "client.runtime.open", {})));
      expect(object(snapshot["profile"])["id"]).toBe(profileB);
      expect(transcript(snapshot)).toContainEqual(
        expect.objectContaining({ status: "cancelled", content: fallbackText }),
      );
      expect(transcript(snapshot).some((entry) => object(entry)["content"] === deletedText)).toBe(
        false,
      );
    }
    expect(bystanderMethods).not.toContain("runtime.window.moved");
    expect(requests).toHaveLength(2);
  } finally {
    for (const stream of streams) stream.finishAbort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(submissions),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("profile deletion submissions did not settle during cleanup")),
            3000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
      notices?.close();
      try {
        await Promise.all([client?.close(), controlClient?.close(), bystander?.close()]);
      } finally {
        await application?.close();
      }
    }
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);

it("targeted Stop halts native turns and preserves completed effects", async () => {
  const pendingPath = "allowed/pending.txt";
  for (const format of ["responses", "messages", "generate-content"] as const) {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), `sypi-stop-${format}-`));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
    writeFileSync(join(workspaceDirectory, filePath), before);
    writeFileSync(join(workspaceDirectory, pendingPath), before);

    const requests: CapturedRequest[] = [];
    const streams: ControlledStream[] = [];
    let stopStream: ControlledStream | undefined;
    let independentStream: ControlledStream | undefined;
    let drainStream: ControlledStream | undefined;
    let releaseStopStream!: () => void;
    let releaseIndependentStream!: () => void;
    let releaseDrainStream!: () => void;
    const stopStreamCreated = new Promise<void>((resolve) => (releaseStopStream = resolve));
    const independentStreamCreated = new Promise<void>(
      (resolve) => (releaseIndependentStream = resolve),
    );
    const drainStreamCreated = new Promise<void>((resolve) => (releaseDrainStream = resolve));
    const stopStreamChunk = providerEvents(format, "read")[0];
    if (stopStreamChunk === undefined)
      throw new Error("provider stop fixture omitted its first chunk");
    const selectedFetcher: typeof fetch = async (input, init) => {
      requests.push(captureRequest(input, init));
      if (requests.length === 1) return response(providerEvents(format, "edit").join(""));
      if (requests.length === 2) {
        stopStream = holdForStop(stopStreamChunk);
        const signal = init?.signal;
        if (!signal) throw new Error("provider stop request omitted its abort signal");
        stopStream.bind(signal);
        streams.push(stopStream);
        releaseStopStream();
        return stopStream.response;
      }
      if (requests.length === 3) {
        return response(providerEvents(format, "edit", pendingPath).join(""));
      }
      if (requests.length === 4) {
        const body = providerEvents(format, "final").join("");
        const split = Math.max(1, Math.floor(body.length / 2));
        independentStream = holdForStop(body.slice(0, split));
        const signal = init?.signal;
        if (!signal) throw new Error("independent request omitted its abort signal");
        independentStream.bind(signal);
        streams.push(independentStream);
        releaseIndependentStream();
        return independentStream.response;
      }
      if (requests.length === 5) {
        drainStream = holdForStop(stopStreamChunk);
        const signal = init?.signal;
        if (!signal) throw new Error("drain request omitted its abort signal");
        drainStream.bind(signal);
        streams.push(drainStream);
        releaseDrainStream();
        return drainStream.response;
      }
      throw new Error("provider request limit was exceeded after Stop");
    };
    const provider = createProvider(format, selectedFetcher, {});
    let application: PrivateRuntimeApplication | undefined;
    let client: PrivateLocalConnection | undefined;
    let controlClient: PrivateLocalConnection | undefined;
    let profileClient: PrivateLocalConnection | undefined;
    let modelClient: PrivateLocalConnection | undefined;
    let pluginClient: PrivateLocalConnection | undefined;
    let notifications: ReturnType<typeof notificationReader> | undefined;
    let controlNotifications: ReturnType<typeof notificationReader> | undefined;
    let activeApproval: ControlObject | undefined;
    const submissions: Promise<Uint8Array>[] = [];
    const stopTargets: ControlObject[] = [];

    const journalSubmission = async (target: ControlObject, submissionId: string) => {
      const identity = target["identity"] as unknown as EventHistoryIdentity;
      if (!controlClient) throw new Error("control client missing");
      const snapshot = object(result(await rpc(controlClient, "client.runtime.open", {})));
      const rows = object(snapshot["queue"])["rows"];
      if (!Array.isArray(rows)) throw new Error("queue rows missing");
      const scope = object(
        object(rows.find((row) => object(object(row)["scope"])["submissionId"] === submissionId))[
          "scope"
        ],
      );
      const clientId = scope["clientId"];
      if (typeof clientId !== "string") throw new Error("queue client identity missing");
      const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
      try {
        return await journal.readSubmission({
          identity,
          clientId,
          submissionId,
        });
      } finally {
        await journal.close();
      }
    };

    try {
      application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
        provider,
        grants: [{ id: "workspace", directory: "allowed", operations: ["read", "edit"] }],
      });
      client = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      controlClient = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      profileClient = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      modelClient = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.model,
      });
      pluginClient = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.plugin,
      });
      if (!client || !profileClient) throw new Error("private runtime user connection is missing");
      const profileConnection = profileClient;
      notifications = notificationReader(client);
      controlNotifications = notificationReader(controlClient);

      const opened = object(result(await rpc(client, "client.runtime.open", {})));
      expect(opened).not.toHaveProperty("activeStop");
      const initialExecution = executionOf(opened);
      const createProfile = async (displayName: string): Promise<string> => {
        const created = object(
          // Copy the bound default profile: new blank profiles do not inherit credentials.
          object(
            result(
              await rpc(profileConnection, "client.profile.copy", {
                profileId: object(opened["profile"])["id"],
                displayName,
              }),
            ),
          )["result"],
        );
        const id = object(created["profile"])["id"];
        if (created["status"] !== "copied" || typeof id !== "string")
          throw new Error("runtime did not create the stop test profile");
        return id;
      };
      const pendingProfileId = await createProfile("Pending Stop");
      const independentProfileId = await createProfile("Independent Stop Control");

      const firstId = `stop-${format}-committed`;
      const firstTerminal = notifications.wait("runtime.session.terminal");
      const firstActiveState = notifications.wait("runtime.session.stop.state");
      const firstAccepted = waitForAdmittedTarget(notifications, firstId);
      const firstSubmit = client.sendFrame(
        encodeRpcRequest("client.session.submit", `${firstId}-rpc`, {
          sequenceId: firstId,
          payload: { text: "edit before the stopped provider request" },
          selectionRevision: opened["selectionRevision"],
        }),
      );
      submissions.push(firstSubmit);
      const firstTarget = await firstAccepted;
      stopTargets.push(firstTarget);
      let firstTerminalSeen = false;
      void firstTerminal.then(
        () => (firstTerminalSeen = true),
        () => undefined,
      );
      const firstLiveSnapshot = object(object((await firstActiveState).params)["snapshot"]);
      expect(firstLiveSnapshot["activeStop"]).toEqual({ ...firstTarget, status: "active" });
      expect(
        object(result(await rpc(controlClient, "client.runtime.open", {})))["activeStop"],
      ).toEqual({ ...firstTarget, status: "active" });
      expect(
        object(
          object((await controlNotifications.wait("runtime.session.stop.state")).params)[
            "snapshot"
          ],
        )["activeStop"],
      ).toEqual({ ...firstTarget, status: "active" });
      activeApproval = object((await notifications.wait("runtime.approval.pending")).params);
      expect(activeApproval).toMatchObject({
        operation: "edit",
        principal: { kind: "model", provider: format, model: `model-${format}` },
        path: filePath,
        replacement: after,
      });
      for (const nonUser of [modelClient, pluginClient]) {
        expect(
          await rpc(nonUser, "client.approval.decide", {
            approval: activeApproval,
            decision: "allow-once",
          }),
        ).toMatchObject({
          kind: "response",
          error: { code: -32001, message: "user principal required" },
        });
      }
      expect(readFileSync(join(workspaceDirectory, filePath), "utf8")).toBe(before);
      expect(
        await rpc(controlClient, "client.approval.decide", {
          approval: activeApproval,
          decision: "allow-once",
        }),
      ).toMatchObject({ kind: "response", result: { decision: "allow-once" } });

      await stopStreamCreated;
      await stopStream?.ready;
      if (!stopStream) throw new Error("provider stop stream was not created");

      expect(
        await rpc(controlClient, "client.session.stop", {
          ...firstTarget,
          identity: { ...object(firstTarget["identity"]), sessionId: "wrong-session" },
        }),
      ).toMatchObject({ kind: "response", error: { code: -32008 } });
      expect(
        await rpc(controlClient, "client.session.stop", {
          ...firstTarget,
          execution: {
            ...object(firstTarget["execution"]),
            generation: "stale-generation",
          },
        }),
      ).toMatchObject({ kind: "response", error: { code: -32008 } });
      expect(await rpc(modelClient, "client.session.stop", firstTarget)).toMatchObject({
        kind: "response",
        error: { code: -32001 },
      });
      expect(await rpc(pluginClient, "client.session.stop", firstTarget)).toMatchObject({
        kind: "response",
        error: { code: -32001 },
      });

      const stoppingState = notifications.wait("runtime.session.stop.state");
      const stoppingControlState = controlNotifications.wait("runtime.session.stop.state");
      const firstStopped = object(
        result(await rpc(controlClient, "client.session.stop", firstTarget)),
      );
      expect(firstStopped).toEqual({ status: "pending", ...firstTarget });
      expect(object(object((await stoppingControlState).params)["snapshot"])["activeStop"]).toEqual(
        { ...firstTarget, status: "stopping" },
      );
      expect(result(await rpc(controlClient, "client.session.stop", firstTarget))).toEqual(
        firstStopped,
      );
      const stoppingSnapshot = object(object((await stoppingState).params)["snapshot"]);
      expect(stoppingSnapshot["activeStop"]).toEqual({ ...firstTarget, status: "stopping" });
      await stopStream.aborted;
      expect(stopStream.signalAborted).toBe(true);
      expect(result(parseRpcEnvelope(await firstSubmit))).toMatchObject({ status: "admitted" });
      expect(firstTerminalSeen).toBe(false);
      stopStream.finishAbort();
      const [firstResponse, firstTerminalNotice] = await Promise.all([firstSubmit, firstTerminal]);
      expect(result(parseRpcEnvelope(firstResponse))).toMatchObject({ status: "admitted" });
      expect(firstTerminalNotice.params).toMatchObject({
        identity: firstTarget["identity"],
        submissionId: firstId,
        execution: firstTarget["execution"],
        status: "stopped",
        text: progress,
      });
      expect(object(object(firstTerminalNotice.params)["snapshot"])).not.toHaveProperty(
        "activeStop",
      );
      expect(readFileSync(join(workspaceDirectory, filePath), "utf8")).toBe(after);
      expect(requests).toHaveLength(2);

      const savedViews = openSessionViewStore({ stateDirectory, workspaceDirectory });
      const firstSavedView = savedViews
        .loadSessionView(firstTarget["identity"] as unknown as EventHistoryIdentity)
        .find((view) => view.submissionId === firstId);
      expect(firstSavedView).toMatchObject({ status: "stopped", text: progress });
      const firstJournal = await journalSubmission(firstTarget, firstId);
      expect(firstJournal?.recovery).toBe("outcome-unknown");
      expect(firstJournal?.effects.some((effect) => effect.outcome === "completed")).toBe(true);
      expect(firstJournal?.effects.some((effect) => effect.outcome === null)).toBe(true);
      expect(
        transcript(object(firstTerminalNotice.params)["snapshot"] as ControlObject),
      ).toContainEqual(expect.objectContaining({ status: "cancelled", content: progress }));
      notifications.close();
      controlNotifications.close();
      notifications = notificationReader(client);
      controlNotifications = notificationReader(controlClient);
      result(await rpc(controlClient, "client.queue.continue", {}));

      const pendingSelection = object(
        result(await rpc(controlClient, "client.profile.select", { profileId: pendingProfileId })),
      );
      const secondId = `stop-${format}-pending-approval`;
      const secondTerminal = controlNotifications.wait("runtime.session.terminal");
      const secondActiveState = controlNotifications.wait("runtime.session.stop.state");
      const secondAccepted = waitForAdmittedTarget(controlNotifications, secondId);
      const secondSubmit = controlClient.sendFrame(
        encodeRpcRequest("client.session.submit", `${secondId}-rpc`, {
          sequenceId: secondId,
          payload: { text: "hold the unrelated approval until Stop" },
          selectionRevision: pendingSelection["selectionRevision"],
        }),
      );
      submissions.push(secondSubmit);
      const secondTarget = await secondAccepted;
      stopTargets.push(secondTarget);
      expect(object(object((await secondActiveState).params)["snapshot"])["activeStop"]).toEqual({
        ...secondTarget,
        status: "active",
      });
      expect(
        object(object((await notifications.wait("runtime.session.stop.state")).params)["snapshot"])[
          "activeStop"
        ],
      ).toEqual({ ...secondTarget, status: "active" });
      activeApproval = object((await controlNotifications.wait("runtime.approval.pending")).params);
      expect(activeApproval).toMatchObject({ path: pendingPath, replacement: after });
      const secondStoppingState = controlNotifications.wait("runtime.session.stop.state");
      const secondCallerStopState = notifications.wait("runtime.session.stop.state");
      expect(result(await rpc(client, "client.session.stop", secondTarget))).toEqual({
        status: "pending",
        ...secondTarget,
      });
      expect(object(object((await secondStoppingState).params)["snapshot"])["activeStop"]).toEqual({
        ...secondTarget,
        status: "stopping",
      });
      expect(
        object(object((await secondCallerStopState).params)["snapshot"])["activeStop"],
      ).toEqual({ ...secondTarget, status: "stopping" });
      expect(object(result(await rpc(client, "client.runtime.open", {})))).not.toHaveProperty(
        "pendingApproval",
      );
      const [secondResponse, secondTerminalNotice] = await Promise.all([
        secondSubmit,
        secondTerminal,
      ]);
      expect(result(parseRpcEnvelope(secondResponse))).toMatchObject({ status: "admitted" });
      expect(secondTerminalNotice.params).toMatchObject({
        identity: secondTarget["identity"],
        submissionId: secondId,
        execution: secondTarget["execution"],
        status: "stopped",
      });
      expect(readFileSync(join(workspaceDirectory, pendingPath), "utf8")).toBe(before);
      expect(
        await rpc(client, "client.approval.decide", {
          approval: activeApproval,
          decision: "allow-once",
        }),
      ).toMatchObject({ kind: "response", error: { code: -32007 } });
      expect(requests).toHaveLength(3);
      const secondJournal = await journalSubmission(secondTarget, secondId);
      expect(secondJournal?.effects.some((effect) => effect.outcome === "cancelled")).toBe(true);
      notifications.close();
      controlNotifications.close();
      notifications = notificationReader(client);
      controlNotifications = notificationReader(controlClient);
      result(await rpc(controlClient, "client.queue.continue", {}));

      const independentSelection = object(
        result(
          await rpc(controlClient, "client.profile.select", { profileId: independentProfileId }),
        ),
      );
      const independentId = `stop-${format}-independent`;
      const independentTerminal = controlNotifications.wait("runtime.session.terminal");
      const independentActiveState = controlNotifications.wait("runtime.session.stop.state");
      const independentAccepted = waitForAdmittedTarget(controlNotifications, independentId);
      const independentSubmit = controlClient.sendFrame(
        encodeRpcRequest("client.session.submit", `${independentId}-rpc`, {
          sequenceId: independentId,
          payload: { text: "complete an independent session" },
          selectionRevision: independentSelection["selectionRevision"],
        }),
      );
      submissions.push(independentSubmit);
      const independentTarget = await independentAccepted;
      stopTargets.push(independentTarget);
      expect(
        object(object((await independentActiveState).params)["snapshot"])["activeStop"],
      ).toEqual({ ...independentTarget, status: "active" });
      await independentStreamCreated;
      await independentStream?.ready;
      if (!independentStream) throw new Error("independent provider stream was not created");
      expect(await rpc(client, "client.session.stop", secondTarget)).toMatchObject({
        kind: "response",
        error: { code: -32008 },
      });
      expect(independentStream.signalAborted).toBe(false);
      const independentBody = providerEvents(format, "final").join("");
      const independentSplit = Math.max(1, Math.floor(independentBody.length / 2));
      independentStream.finish(independentBody.slice(independentSplit));
      const [independentResponse, independentTerminalNotice] = await Promise.all([
        independentSubmit,
        independentTerminal,
      ]);
      expect(result(parseRpcEnvelope(independentResponse))).toMatchObject({ status: "admitted" });
      expect(independentTerminalNotice.params).toMatchObject({
        submissionId: independentId,
        status: "completed",
        text: finalText,
      });
      expect(requests).toHaveLength(4);
      notifications.close();
      controlNotifications.close();
      notifications = notificationReader(client);
      controlNotifications = notificationReader(controlClient);

      // A window that opens the profile already shown in another window joins that session.
      const nextReady = object(
        result(await rpc(client, "client.profile.select", { profileId: independentProfileId })),
      );
      const nextExecution = executionOf(nextReady);
      const completedRunId = object(independentTarget["execution"])["runId"];
      expect(nextExecution["runId"]).not.toBe(completedRunId);
      expect(await rpc(client, "client.session.stop", independentTarget)).toMatchObject({
        kind: "response",
        error: { code: -32008 },
      });
      const controlReady = object(result(await rpc(controlClient, "client.runtime.open", {})));
      expect(executionOf(controlReady)).toEqual(nextExecution);

      const stopDuringDrain = async (): Promise<void> => {
        if (!client || !controlClient || !notifications || !controlNotifications)
          throw new Error("runtime drain test connections are missing");
        const stopClient = client;
        const submitClient = controlClient;
        const stopNotifications = notifications;
        const submitNotifications = controlNotifications;
        const drainId = `stop-${format}-runtime-drain`;
        const drainTerminal = submitNotifications.wait("runtime.session.terminal");
        const drainActiveState = submitNotifications.wait("runtime.session.stop.state");
        const drainAccepted = waitForAdmittedTarget(submitNotifications, drainId);
        const drainSubmit = submitClient.sendFrame(
          encodeRpcRequest("client.session.submit", `${drainId}-rpc`, {
            sequenceId: drainId,
            payload: { text: "stop this request while draining" },
            selectionRevision: controlReady["selectionRevision"],
          }),
        );
        submissions.push(drainSubmit);
        const drainTarget = await drainAccepted;
        stopTargets.push(drainTarget);
        expect(object(object((await drainActiveState).params)["snapshot"])["activeStop"]).toEqual({
          ...drainTarget,
          status: "active",
        });
        expect(
          object(
            object((await stopNotifications.wait("runtime.session.stop.state")).params)["snapshot"],
          )["activeStop"],
        ).toEqual({ ...drainTarget, status: "active" });
        await drainStreamCreated;
        await drainStream?.ready;
        if (!drainStream) throw new Error("drain provider stream was not created");

        const runtime = application;
        if (!runtime) throw new Error("private runtime is unavailable");
        const draining = runtime.waitForActiveDispatches();
        const drainOwnerStopState = submitNotifications.wait("runtime.session.stop.state");
        const drainCallerStopState = stopNotifications.wait("runtime.session.stop.state");
        expect(result(await rpc(stopClient, "client.session.stop", drainTarget))).toEqual({
          status: "pending",
          ...drainTarget,
        });
        expect(
          object(object((await drainOwnerStopState).params)["snapshot"])["activeStop"],
        ).toEqual({ ...drainTarget, status: "stopping" });
        expect(
          object(object((await drainCallerStopState).params)["snapshot"])["activeStop"],
        ).toEqual({ ...drainTarget, status: "stopping" });
        await drainStream.aborted;
        drainStream.finishAbort();
        const [drainResponse, drainTerminalNotice] = await Promise.all([
          drainSubmit,
          drainTerminal,
          draining,
        ]);
        expect(result(parseRpcEnvelope(drainResponse))).toMatchObject({ status: "admitted" });
        expect(drainTerminalNotice.params).toMatchObject({
          identity: drainTarget["identity"],
          submissionId: drainId,
          execution: drainTarget["execution"],
          status: "stopped",
        });
        expect(object(object(drainTerminalNotice.params)["snapshot"])).not.toHaveProperty(
          "activeStop",
        );
        expect(requests).toHaveLength(5);
      };
      if (format === "responses") await stopDuringDrain();
      const finalRequestCount = format === "responses" ? 5 : 4;

      notifications.close();
      controlNotifications.close();
      await Promise.all([
        client.close(),
        controlClient.close(),
        profileClient.close(),
        modelClient.close(),
        pluginClient.close(),
      ]);
      client = undefined;
      controlClient = undefined;
      profileClient = undefined;
      modelClient = undefined;
      pluginClient = undefined;
      notifications = undefined;
      controlNotifications = undefined;
      await application.waitForActiveDispatches();
      await application.close();
      application = undefined;

      application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
        provider,
        grants: [{ id: "workspace", directory: "allowed", operations: ["read", "edit"] }],
      });
      client = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      const reopened = object(result(await rpc(client, "client.runtime.open", {})));
      expect(reopened).not.toHaveProperty("activeStop");
      expect(requests).toHaveLength(finalRequestCount);
      expect(await rpc(client, "client.session.stop", secondTarget)).toMatchObject({
        kind: "response",
        error: { code: -32008 },
      });
      const reopenedOriginal = object(
        result(
          await rpc(client, "client.profile.select", { profileId: initialExecution["profileId"] }),
        ),
      );
      expectTranscriptTurn(
        reopenedOriginal,
        "edit before the stopped provider request",
        progress,
        "cancelled",
        // The completed edit stays visible after the stop.
        1,
      );
      expect(
        savedViews
          .loadSessionView(firstTarget["identity"] as unknown as EventHistoryIdentity)
          .find((view) => view.submissionId === firstId),
      ).toMatchObject({ status: "stopped", text: progress });
      const reopenedPending = object(
        result(await rpc(client, "client.profile.select", { profileId: pendingProfileId })),
      );
      expect(transcript(reopenedPending)).toContainEqual(
        expect.objectContaining({ status: "cancelled", content: "Stopped before any reply" }),
      );
      const reopenedIndependent = object(
        result(await rpc(client, "client.profile.select", { profileId: independentProfileId })),
      );
      expect(transcript(reopenedIndependent)).toContainEqual(
        expect.objectContaining({ status: "completed", content: finalText }),
      );
      // Another profile's user text must never appear in this profile's history.
      expect(JSON.stringify(transcript(reopenedIndependent))).toContain(
        "complete an independent session",
      );
      expect(JSON.stringify(transcript(reopenedIndependent))).not.toContain(
        "edit before the stopped provider request",
      );
      expect(JSON.stringify(transcript(reopenedPending))).not.toContain(
        "complete an independent session",
      );
      expect(requests).toHaveLength(finalRequestCount);
    } finally {
      for (const stream of streams) stream.finishAbort();
      if (profileClient) {
        for (const target of stopTargets) {
          await rpc(profileClient, "client.session.stop", target).catch(() => undefined);
        }
        if (activeApproval) {
          await rpc(profileClient, "client.approval.decide", {
            approval: activeApproval,
            decision: "deny",
          }).catch(() => undefined);
        }
      }
      await Promise.all(
        submissions.map((submission) =>
          Promise.race([
            submission.then(
              () => undefined,
              () => undefined,
            ),
            new Promise<void>((resolve) => setTimeout(resolve, 4_000)),
          ]),
        ),
      );
      notifications?.close();
      controlNotifications?.close();
      await Promise.all(
        [client, controlClient, profileClient, modelClient, pluginClient]
          .filter((connection): connection is PrivateLocalConnection => connection !== undefined)
          .map((connection) => connection.close().catch(() => undefined)),
      );
      if (application) {
        await application.waitForActiveDispatches();
        await application.close();
      }
      rmSync(temporary, { recursive: true, force: true });
    }
  }
}, 20_000);

it("private detach policy preserves work ownership across user reconnect", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-detach-policy-"));
  const defaultState = join(temporary, "default-state");
  const defaultWorkspace = join(temporary, "default-workspace");
  const stopState = join(temporary, "stop-state");
  const stopWorkspace = join(temporary, "stop-workspace");
  for (const state of [defaultState, stopState]) mkdirSync(state, { mode: 0o700 });
  for (const workspace of [defaultWorkspace, stopWorkspace]) mkdirSync(workspace, { mode: 0o700 });

  const heldResponse = (id: string) => {
    const textId = `${id}-text`;
    return {
      stream: holdForStop(responsesText(id, 0, textId, finalText)),
      remainder: responsesDone(id, [textItem(textId, finalText)]),
    };
  };
  const defaultResponse = heldResponse("detach-default");
  const stopResponse = heldResponse("detach-reconnect");
  const defaultRequests: CapturedRequest[] = [];
  const stopRequests: CapturedRequest[] = [];
  const defaultFetcher: typeof fetch = async (input, init) => {
    defaultRequests.push(captureRequest(input, init));
    if (!init?.signal) throw new Error("default continuation omitted its abort signal");
    defaultResponse.stream.bind(init.signal);
    return defaultResponse.stream.response;
  };
  const stopFetcher: typeof fetch = async (input, init) => {
    stopRequests.push(captureRequest(input, init));
    if (!init?.signal) throw new Error("detach stop omitted its abort signal");
    if (stopRequests.length > 1) throw new Error("detach test request limit exceeded");
    stopResponse.stream.bind(init.signal);
    return stopResponse.stream.response;
  };
  const defaultProvider = createProvider("responses", defaultFetcher, {});
  const stopProvider = createProvider("responses", stopFetcher, {});
  const graceMs = 1_000;
  let defaultApplication: PrivateRuntimeApplication | undefined;
  let defaultUser: PrivateLocalConnection | undefined;
  let defaultReconnect: PrivateLocalConnection | undefined;
  let stopApplication: PrivateRuntimeApplication | undefined;
  let stopUserA: PrivateLocalConnection | undefined;
  let stopUserB: PrivateLocalConnection | undefined;
  let stopReconnect: PrivateLocalConnection | undefined;
  let modelClient: PrivateLocalConnection | undefined;
  let pluginClient: PrivateLocalConnection | undefined;
  let defaultSubmission: Promise<Uint8Array> | undefined;
  let reconnectSubmission: Promise<Uint8Array> | undefined;
  let fakeTimers = false;

  try {
    defaultApplication = await startPrivateRuntimeApplication({
      stateDirectory: defaultState,
      workspaceDirectory: defaultWorkspace,
      provider: defaultProvider,
    });
    defaultUser = await connectPrivateLocalService({
      socketPath: defaultApplication.socketPath,
      credentialPath: defaultApplication.credentialPaths.user,
    });
    const defaultReady = object(result(await rpc(defaultUser, "client.runtime.open", {})));
    defaultSubmission = defaultUser.sendFrame(
      encodeRpcRequest("client.session.submit", "detach-default-submit", {
        sequenceId: "detach-default-submit",
        payload: { text: "continue after user disconnect" },
        selectionRevision: defaultReady["selectionRevision"],
      }),
    );
    void defaultSubmission.catch(() => undefined);
    await defaultResponse.stream.ready;
    await defaultUser.close();
    defaultUser = undefined;
    expect(defaultResponse.stream.signalAborted).toBe(false);

    defaultReconnect = await connectPrivateLocalService({
      socketPath: defaultApplication.socketPath,
      credentialPath: defaultApplication.credentialPaths.user,
    });
    defaultResponse.stream.finish(defaultResponse.remainder);
    await defaultApplication.waitForActiveDispatches();
    await defaultApplication.close();
    defaultApplication = undefined;
    await defaultReconnect.close();
    defaultReconnect = undefined;

    defaultApplication = await startPrivateRuntimeApplication({
      stateDirectory: defaultState,
      workspaceDirectory: defaultWorkspace,
      provider: defaultProvider,
    });
    defaultReconnect = await connectPrivateLocalService({
      socketPath: defaultApplication.socketPath,
      credentialPath: defaultApplication.credentialPaths.user,
    });
    const defaultCompleted = object(result(await rpc(defaultReconnect, "client.runtime.open", {})));
    expectTranscriptTurn(defaultCompleted, "continue after user disconnect", finalText);
    expect(defaultRequests).toHaveLength(1);
    await defaultReconnect.close();
    defaultReconnect = undefined;
    await defaultApplication.close();
    defaultApplication = undefined;

    stopApplication = await startPrivateRuntimeApplication({
      stateDirectory: stopState,
      workspaceDirectory: stopWorkspace,
      provider: stopProvider,
      lastUserDetach: "stop",
      lastUserDetachGraceMs: graceMs,
    });
    stopUserA = await connectPrivateLocalService({
      socketPath: stopApplication.socketPath,
      credentialPath: stopApplication.credentialPaths.user,
    });
    stopUserB = await connectPrivateLocalService({
      socketPath: stopApplication.socketPath,
      credentialPath: stopApplication.credentialPaths.user,
    });
    modelClient = await connectPrivateLocalService({
      socketPath: stopApplication.socketPath,
      credentialPath: stopApplication.credentialPaths.model,
    });
    pluginClient = await connectPrivateLocalService({
      socketPath: stopApplication.socketPath,
      credentialPath: stopApplication.credentialPaths.plugin,
    });
    const stopReady = object(result(await rpc(stopUserA, "client.runtime.open", {})));
    reconnectSubmission = stopUserA.sendFrame(
      encodeRpcRequest("client.session.submit", "detach-reconnect-submit", {
        sequenceId: "detach-reconnect-submit",
        payload: { text: "keep admitted work on the same runtime" },
        selectionRevision: stopReady["selectionRevision"],
      }),
    );
    void reconnectSubmission.catch(() => undefined);
    await stopResponse.stream.ready;

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fakeTimers = true;
    await stopUserA.close();
    stopUserA = undefined;
    await new Promise<void>((resolveTurn) => setImmediate(resolveTurn));
    await vi.advanceTimersByTimeAsync(graceMs);
    expect(stopResponse.stream.signalAborted).toBe(false);

    await stopUserB.close();
    stopUserB = undefined;
    await new Promise<void>((resolveTurn) => setImmediate(resolveTurn));
    stopReconnect = await connectPrivateLocalService({
      socketPath: stopApplication.socketPath,
      credentialPath: stopApplication.credentialPaths.user,
    });
    await vi.advanceTimersByTimeAsync(graceMs);
    expect(stopResponse.stream.signalAborted).toBe(false);

    await stopReconnect.close();
    stopReconnect = undefined;
    await new Promise<void>((resolveTurn) => setImmediate(resolveTurn));
    await vi.advanceTimersByTimeAsync(graceMs);
    await stopResponse.stream.aborted;
    expect(stopResponse.stream.signalAborted).toBe(true);
    stopResponse.stream.finishAbort();
    expect(stopRequests).toHaveLength(1);
    await stopApplication.waitForActiveDispatches();
  } finally {
    if (fakeTimers) {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
    defaultResponse.stream.finish(defaultResponse.remainder);
    stopResponse.stream.finish(stopResponse.remainder);
    await Promise.all([
      defaultSubmission?.catch(() => undefined),
      reconnectSubmission?.catch(() => undefined),
      defaultUser?.close().catch(() => undefined),
      defaultReconnect?.close().catch(() => undefined),
      stopUserA?.close().catch(() => undefined),
      stopUserB?.close().catch(() => undefined),
      stopReconnect?.close().catch(() => undefined),
      modelClient?.close().catch(() => undefined),
      pluginClient?.close().catch(() => undefined),
    ]);
    for (const application of [defaultApplication, stopApplication]) {
      if (!application) continue;
      await application.waitForActiveDispatches();
      await application.close().catch(() => undefined);
    }
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("private profile copies and save conflicts survive runtime reopen", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-copy-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const initialProfile: ProfileDefinition = {
    id: "profile-copy-source",
    displayName: "Profile copy source",
    revision: "saved:profile-copy-source",
    // Built-in credentials are not inherited; this fixture submits work, so bind it.
    sections: {
      authReferences: {
        local: { credentialReference: "credential-responses", modelReference: "model-responses" },
      },
      appearance: { local: { theme: "sepia" } },
    },
  };
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(initialProfile, []),
  ).toEqual([]);

  const requests: CapturedRequest[] = [];
  const selectedFetcher: typeof fetch = async (input, init) => {
    requests.push(captureRequest(input, init));
    return response(providerEvents("responses", "final").join(""));
  };
  const provider = createProvider("responses", selectedFetcher, {});
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let secondClient: PrivateLocalConnection | undefined;
  let notifications: ReturnType<typeof notificationReader> | undefined;
  let secondNotifications: ReturnType<typeof notificationReader> | undefined;
  let reopenedApplication: PrivateRuntimeApplication | undefined;
  let reopenedClient: PrivateLocalConnection | undefined;

  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    secondClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    notifications = notificationReader(client);
    secondNotifications = notificationReader(secondClient);

    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("runtime profile id was missing");
    result(await rpc(client, "client.profile.open", { profileId }));
    result(await rpc(secondClient, "client.profile.open", { profileId }));
    result(await rpc(client, "client.profile.theme.set", { profileId, theme: "dark" }));
    result(await rpc(secondClient, "client.profile.theme.set", { profileId, theme: "light" }));

    const submitDraft = async (
      submitClient: PrivateLocalConnection,
      clientNotifications: ReturnType<typeof notificationReader>,
      sequenceId: string,
    ): Promise<string> => {
      const session = object(result(await rpc(submitClient, "client.runtime.open", {})));
      const admitted = (async () => {
        for (;;) {
          const notice = await clientNotifications.wait("runtime.session.event");
          const frame = object(notice.params)["frame"];
          if (typeof frame !== "string") throw new Error("runtime event omitted its frame");
          const envelope = object(parseControlFrame(new TextEncoder().encode(frame)).value);
          const lifecycle = object(envelope["event"]);
          if (
            lifecycle["kind"] !== "submission.accepted" ||
            lifecycle["submissionId"] !== sequenceId
          ) {
            continue;
          }
          const revision = object(lifecycle["execution"])["configRevision"];
          if (typeof revision !== "string")
            throw new Error("accepted submission omitted its configuration revision");
          return revision;
        }
      })();
      const terminal = (async () => {
        for (;;) {
          const notice = await clientNotifications.wait("runtime.session.terminal");
          if (object(notice.params)["submissionId"] === sequenceId) return notice;
        }
      })();
      expect(
        result(
          await rpc(submitClient, "client.session.submit", {
            sequenceId,
            payload: { text: "record completed work" },
            selectionRevision: session["selectionRevision"],
          }),
        ),
      ).toMatchObject({ status: "admitted" });
      const [revision, completed] = await Promise.all([admitted, terminal]);
      expect(completed).toMatchObject({
        kind: "notification",
        method: "runtime.session.terminal",
        params: { status: "completed", submissionId: sequenceId, text: finalText },
      });
      return revision;
    };
    const firstDraftRevision = await submitDraft(client, notifications, "draft-client-one");
    const secondDraftRevision = await submitDraft(
      secondClient,
      secondNotifications,
      "draft-client-two",
    );
    expect(firstDraftRevision).not.toBe(secondDraftRevision);
    expect(requests).toHaveLength(2);

    const firstSave = object(result(await rpc(client, "client.profile.save", { profileId })));
    expect(firstSave["result"]).toMatchObject({ status: "saved" });
    const secondSave = object(
      result(await rpc(secondClient, "client.profile.save", { profileId })),
    );
    expect(secondSave["result"]).toEqual({ status: "conflict", changedProfileIds: [profileId] });

    const themeAt = (view: unknown): unknown => {
      const profile = object(object(view)["profile"]);
      const sections = object(profile["sections"]);
      return object(object(sections["appearance"])["values"])["theme"];
    };
    const staleDraft = object(
      result(await rpc(secondClient, "client.profile.open", { profileId })),
    );
    expect(staleDraft).toMatchObject({ hasUnsavedChanges: true });
    expect(themeAt(staleDraft)).toBe("light");
    expect(
      object(
        result(
          await rpc(secondClient, "client.profile.copy", {
            profileId,
            displayName: "Stale copy",
          }),
        ),
      )["result"],
    ).toEqual({ status: "conflict", changedProfileIds: [profileId] });
    expect(themeAt(result(await rpc(secondClient, "client.profile.open", { profileId })))).toBe(
      "light",
    );

    expect(result(await rpc(secondClient, "client.profile.discard", { profileId }))).toMatchObject({
      discarded: true,
    });
    result(await rpc(secondClient, "client.profile.theme.set", { profileId, theme: "light" }));
    const copyResponse = object(
      result(
        await rpc(secondClient, "client.profile.copy", {
          profileId,
          displayName: "Private copy",
        }),
      ),
    );
    const copyResult = object(copyResponse["result"]);
    expect(copyResult["status"]).toBe("copied");
    const copiedProfile = object(copyResult["profile"]);
    const copyId = copiedProfile["id"];
    if (typeof copyId !== "string") throw new Error("copied profile id was missing");
    expect(themeAt(result(await rpc(client, "client.profile.open", { profileId })))).toBe("dark");
    expect(
      themeAt(result(await rpc(secondClient, "client.profile.open", { profileId: copyId }))),
    ).toBe("light");

    await closeRuntime(client, secondClient, notifications, application);
    client = undefined;
    secondClient = undefined;
    notifications = undefined;
    secondNotifications = undefined;
    application = undefined;

    reopenedApplication = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    reopenedClient = await connectPrivateLocalService({
      socketPath: reopenedApplication.socketPath,
      credentialPath: reopenedApplication.credentialPaths.user,
    });
    const reopened = object(result(await rpc(reopenedClient, "client.runtime.open", {})));
    const profiles = reopened["profiles"];
    expect(Array.isArray(profiles)).toBe(true);
    expect((profiles as ControlValue[]).map((value) => object(value)["id"])).toEqual(
      expect.arrayContaining([profileId, copyId]),
    );
    expect(themeAt(result(await rpc(reopenedClient, "client.profile.open", { profileId })))).toBe(
      "dark",
    );
    expect(
      themeAt(result(await rpc(reopenedClient, "client.profile.open", { profileId: copyId }))),
    ).toBe("light");
    expect(requests).toHaveLength(2);
  } finally {
    await closeRuntime(client, secondClient, notifications, application);
    await closeRuntime(reopenedClient, undefined, undefined, reopenedApplication);
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);

it("an attached client with no edits follows a profile saved by a second client", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-follow-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const provider = createProvider("responses", async () => response(""), {});
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let secondClient: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    const connect = () =>
      connectPrivateLocalService({
        socketPath: (application as PrivateRuntimeApplication).socketPath,
        credentialPath: (application as PrivateRuntimeApplication).credentialPaths.user,
      });
    client = await connect();
    secondClient = await connect();
    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("runtime profile id was missing");
    result(await rpc(client, "client.profile.open", { profileId }));
    result(await rpc(secondClient, "client.profile.open", { profileId }));
    result(await rpc(secondClient, "client.profile.theme.set", { profileId, theme: "dark" }));
    expect(
      object(result(await rpc(secondClient, "client.profile.save", { profileId })))["result"],
    ).toMatchObject({ status: "saved" });
    // The first client never edited: reading the profile again works, with no restart.
    const skills = await rpc(client, "client.skills.settings.get", { profileId });
    expect(skills).not.toMatchObject({ error: { code: -32008 } });
    expect(result(skills)).toMatchObject({ profileId });
  } finally {
    await closeRuntime(client, secondClient, undefined, application);
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);

it("profile rename drafts preserve identity and concurrent edits", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-rename-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const profileId = "profile-rename-work";
  const sections: ProfileDefinition["sections"] = {
    appearance: { local: { theme: "neutral" } },
    pluginConfiguration: {
      local: { "optional-workflow": { enabled: true, retained: "opaque setting" } },
    },
  };
  const initialProfile: ProfileDefinition = {
    id: profileId,
    displayName: "Work",
    revision: "saved:profile-rename-work",
    sections,
  };
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(initialProfile, []),
  ).toEqual([]);

  let application: PrivateRuntimeApplication | undefined;
  let reopenedApplication: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let secondClient: PrivateLocalConnection | undefined;
  let modelClient: PrivateLocalConnection | undefined;
  let pluginClient: PrivateLocalConnection | undefined;
  let reopenedClient: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    secondClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    modelClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.model,
    });
    pluginClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.plugin,
    });

    const sessionBefore = object(result(await rpc(client, "client.profile.select", { profileId })));
    expect(object(sessionBefore["profile"])).toMatchObject({ id: profileId, label: "Work" });
    result(await rpc(client, "client.profile.open", { profileId }));
    result(await rpc(secondClient, "client.profile.open", { profileId }));

    const firstName = object(
      result(
        await rpc(client, "client.profile.name.set", {
          profileId,
          displayName: "Work renamed",
        }),
      ),
    );
    expect(firstName).toMatchObject({
      result: { status: "updated" },
      draftName: "Work renamed",
      hasUnsavedChanges: true,
    });
    const emptyName = object(
      result(await rpc(client, "client.profile.name.set", { profileId, displayName: "" })),
    );
    expect(emptyName).toMatchObject({
      result: { status: "invalid", error: "profile name is required" },
      draftName: "Work renamed",
      hasUnsavedChanges: true,
    });
    expect(
      await rpc(modelClient, "client.profile.name.set", {
        profileId,
        displayName: "Model must not rename",
      }),
    ).toMatchObject({ kind: "response", error: { code: -32001 } });
    expect(
      await rpc(pluginClient, "client.profile.name.set", {
        profileId,
        displayName: "Plugin must not rename",
      }),
    ).toMatchObject({ kind: "response", error: { code: -32001 } });

    result(await rpc(client, "client.profile.theme.set", { profileId, theme: "dark" }));
    result(
      await rpc(secondClient, "client.profile.name.set", {
        profileId,
        displayName: "Competing rename",
      }),
    );
    result(await rpc(secondClient, "client.profile.theme.set", { profileId, theme: "light" }));

    const saved = object(result(await rpc(client, "client.profile.save", { profileId })));
    const savedResult = object(saved["result"]);
    expect(savedResult["status"]).toBe("saved");
    const savedProfile = object(savedResult["profile"]);
    expect(savedProfile).toMatchObject({
      id: profileId,
      displayName: "Work renamed",
      sections: {
        appearance: { local: { theme: "dark" } },
        pluginConfiguration: sections.pluginConfiguration,
      },
    });
    expect(
      object(object(result(await rpc(client, "client.runtime.open", {})))["profile"]),
    ).toMatchObject({ id: profileId, label: "Work" });

    const conflict = object(result(await rpc(secondClient, "client.profile.save", { profileId })));
    expect(conflict["result"]).toEqual({ status: "conflict", changedProfileIds: [profileId] });
    const competingDraft = object(
      result(await rpc(secondClient, "client.profile.open", { profileId })),
    );
    expect(competingDraft).toMatchObject({
      draftName: "Competing rename",
      hasUnsavedChanges: true,
    });
    const competingProfile = object(competingDraft["profile"]);
    const competingSections = object(competingProfile["sections"]);
    expect(object(object(competingSections["appearance"])["values"])["theme"]).toBe("light");
    expect(
      object(object(competingSections["pluginConfiguration"])["values"])["optional-workflow"],
    ).toEqual({ enabled: true, retained: "opaque setting" });

    await Promise.all(
      [client, secondClient, modelClient, pluginClient]
        .filter((connection): connection is PrivateLocalConnection => connection !== undefined)
        .map((connection) => connection.close()),
    );
    client = undefined;
    secondClient = undefined;
    modelClient = undefined;
    pluginClient = undefined;
    await application.waitForActiveDispatches();
    await application.close();
    application = undefined;

    const stored = openPrivateProfileStore({ stateDirectory, workspaceDirectory }).loadProfile(
      profileId,
    );
    expect(stored?.status).toBe("available");
    if (stored?.status !== "available") throw new Error("renamed profile did not survive reopen");
    expect(stored.definition).toMatchObject({
      id: profileId,
      displayName: "Work renamed",
      sections: {
        appearance: { local: { theme: "dark" } },
        pluginConfiguration: sections.pluginConfiguration,
      },
    });

    reopenedApplication = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
    });
    reopenedClient = await connectPrivateLocalService({
      socketPath: reopenedApplication.socketPath,
      credentialPath: reopenedApplication.credentialPaths.user,
    });
    const reopened = object(
      result(await rpc(reopenedClient, "client.profile.open", { profileId })),
    );
    expect(reopened).toMatchObject({ draftName: "Work renamed" });
    expect(object(reopened["profile"])["profileId"]).toBe(profileId);
  } finally {
    await Promise.all(
      [client, secondClient, modelClient, pluginClient, reopenedClient]
        .filter((connection): connection is PrivateLocalConnection => connection !== undefined)
        .map((connection) => connection.close().catch(() => undefined)),
    );
    for (const runtime of [application, reopenedApplication]) {
      if (runtime) {
        await runtime.waitForActiveDispatches();
        await runtime.close();
      }
    }
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);

it("optional appearance settings remain user owned and save explicitly", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-appearance-settings-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  const profileId = "appearance-child";
  const sourceId = "appearance-source";
  const legacyId = "appearance-theme-only";
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  const source: ProfileDefinition = {
    id: sourceId,
    displayName: "Appearance source",
    revision: "appearance-source-v1",
    sections: {
      appearance: {
        local: {
          theme: "light",
          colors: { canvas: "#101010", surface: "#202020", raised: "#303030" },
          contrast: "high",
          spacing: "comfortable",
          textDisplay: "unicode",
        },
      },
    },
  };
  const profile: ProfileDefinition = {
    id: profileId,
    displayName: "Appearance child",
    revision: "appearance-child-v1",
    sections: {
      appearance: {
        source: { kind: "follow", profileId: sourceId, section: "appearance" },
        local: {
          theme: "dark",
          colors: { canvas: "#404040" },
          contrast: "normal",
          spacing: "compact",
        },
      },
    },
  };
  const legacy: ProfileDefinition = {
    id: legacyId,
    displayName: "Theme only",
    revision: "theme-only-v1",
    sections: { appearance: { local: { theme: "light" } } },
  };
  for (const definition of [source, profile, legacy])
    expect(store.create(definition, [])).toEqual([]);

  const storedPath = (id: string) =>
    join(stateDirectory, "profiles", `${createHash("sha256").update(id).digest("hex")}.json`);
  const originalProfileBytes = readFileSync(storedPath(profileId));
  const originalLegacyBytes = readFileSync(storedPath(legacyId));
  let providerRequests = 0;
  const provider = createProvider(
    "responses",
    async () => {
      providerRequests += 1;
      return response("");
    },
    {},
  );

  let application: PrivateRuntimeApplication | undefined;
  let reopenedApplication: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let secondClient: PrivateLocalConnection | undefined;
  let modelClient: PrivateLocalConnection | undefined;
  let reopenedClient: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    secondClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    modelClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.model,
    });

    const unauthorized = await rpc(modelClient, "client.profile.appearance.settings.set", {
      profileId,
      updates: { contrast: "high" },
    });
    expect(unauthorized).toMatchObject({
      kind: "response",
      error: { code: -32001, message: "user principal required" },
    });

    const legacyPreview = object(
      result(await rpc(client, "client.profile.open", { profileId: legacyId })),
    );
    expect(valuesAt(profileAt(legacyPreview), "appearance")).toEqual({ theme: "light" });
    expect(readFileSync(storedPath(legacyId)).equals(originalLegacyBytes)).toBe(true);
    const legacyEdit = object(
      result(
        await rpc(client, "client.profile.appearance.settings.set", {
          profileId: legacyId,
          updates: { colors: { canvas: "#abcdef" } },
        }),
      ),
    );
    expect(valuesAt(profileAt(legacyEdit), "appearance")).toMatchObject({
      theme: "light",
      colors: { canvas: "#abcdef" },
    });
    result(await rpc(client, "client.profile.discard", { profileId: legacyId }));
    expect(readFileSync(storedPath(legacyId)).equals(originalLegacyBytes)).toBe(true);

    const initial = object(result(await rpc(client, "client.profile.open", { profileId })));
    expect(valuesAt(profileAt(initial), "appearance")).toMatchObject({
      theme: "dark",
      colors: { canvas: "#404040", surface: "#202020", raised: "#303030" },
      contrast: "normal",
      spacing: "compact",
      textDisplay: "unicode",
    });
    result(await rpc(secondClient, "client.profile.open", { profileId }));

    for (const malformed of [
      {
        profileId,
        updates: { colors: { border: "red" }, contrast: "extreme" },
      },
      {
        profileId,
        updates: { textDisplay: "ascii" },
        permissionRequests: { shell: true },
      },
    ]) {
      expect(
        await rpc(client, "client.profile.appearance.settings.set", malformed as ControlObject),
      ).toMatchObject({ kind: "response", error: { code: -32602 } });
    }
    const unchanged = object(result(await rpc(client, "client.profile.open", { profileId })));
    expect(unchanged["hasUnsavedChanges"]).toBe(false);
    expect(valuesAt(profileAt(unchanged), "appearance")).toMatchObject({
      colors: { canvas: "#404040", surface: "#202020", raised: "#303030" },
      contrast: "normal",
      spacing: "compact",
      textDisplay: "unicode",
    });

    const updates = {
      colors: { ink: "#abcdef", raised: "#987654" },
      spacing: "comfortable",
      textDisplay: "ascii",
    };
    const changed = object(
      result(
        await rpc(client, "client.profile.appearance.settings.set", {
          profileId,
          updates,
          clear: ["colors.canvas", "contrast"],
        }),
      ),
    );
    expect(changed["hasUnsavedChanges"]).toBe(true);
    expect(valuesAt(profileAt(changed), "appearance")).toMatchObject({
      theme: "dark",
      colors: { canvas: "#101010", surface: "#202020", raised: "#987654", ink: "#abcdef" },
      contrast: "high",
      spacing: "comfortable",
      textDisplay: "ascii",
    });
    const separateDraft = object(
      result(await rpc(secondClient, "client.profile.open", { profileId })),
    );
    expect(separateDraft["hasUnsavedChanges"]).toBe(false);
    expect(valuesAt(profileAt(separateDraft), "appearance")["textDisplay"]).toBe("unicode");
    expect(readFileSync(storedPath(profileId)).equals(originalProfileBytes)).toBe(true);

    const discarded = object(result(await rpc(client, "client.profile.discard", { profileId })));
    expect(discarded["discarded"]).toBe(true);
    expect(valuesAt(profileAt(discarded), "appearance")).toMatchObject({
      colors: { canvas: "#404040", surface: "#202020", raised: "#303030" },
      contrast: "normal",
      spacing: "compact",
      textDisplay: "unicode",
    });
    expect(readFileSync(storedPath(profileId)).equals(originalProfileBytes)).toBe(true);

    result(
      await rpc(client, "client.profile.appearance.settings.set", {
        profileId,
        updates,
        clear: ["colors.canvas", "contrast"],
      }),
    );
    const saved = object(result(await rpc(client, "client.profile.save", { profileId })));
    expect(object(saved["result"])["status"]).toBe("saved");
    const savedValues = valuesAt(profileAt(saved), "appearance");
    expect(savedValues).toMatchObject({
      colors: { canvas: "#101010", surface: "#202020", raised: "#987654", ink: "#abcdef" },
      contrast: "high",
      spacing: "comfortable",
      textDisplay: "ascii",
    });
    const savedBytes = readFileSync(storedPath(profileId));
    expect(savedBytes.equals(originalProfileBytes)).toBe(false);

    result(
      await rpc(secondClient, "client.profile.appearance.settings.set", {
        profileId,
        updates: { spacing: "comfortable" },
      }),
    );
    const staleSave = object(result(await rpc(secondClient, "client.profile.save", { profileId })));
    expect(staleSave["result"]).toEqual({ status: "conflict", changedProfileIds: [profileId] });
    expect(staleSave["hasUnsavedChanges"]).toBe(true);
    expect(readFileSync(storedPath(profileId)).equals(savedBytes)).toBe(true);

    await Promise.all(
      [client, secondClient, modelClient]
        .filter((connection): connection is PrivateLocalConnection => connection !== undefined)
        .map((connection) => connection.close()),
    );
    client = undefined;
    secondClient = undefined;
    modelClient = undefined;
    await application.waitForActiveDispatches();
    await application.close();
    application = undefined;

    reopenedApplication = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    reopenedClient = await connectPrivateLocalService({
      socketPath: reopenedApplication.socketPath,
      credentialPath: reopenedApplication.credentialPaths.user,
    });
    const reopened = object(
      result(await rpc(reopenedClient, "client.profile.open", { profileId })),
    );
    expect(valuesAt(profileAt(reopened), "appearance")).toMatchObject({
      theme: "dark",
      colors: { canvas: "#101010", surface: "#202020", raised: "#987654", ink: "#abcdef" },
      contrast: "high",
      spacing: "comfortable",
      textDisplay: "ascii",
    });
    expect(readFileSync(storedPath(legacyId)).equals(originalLegacyBytes)).toBe(true);
    expect(providerRequests).toBe(0);
  } finally {
    await Promise.all(
      [client, secondClient, modelClient, reopenedClient]
        .filter((connection): connection is PrivateLocalConnection => connection !== undefined)
        .map((connection) => connection.close().catch(() => undefined)),
    );
    for (const runtime of [application, reopenedApplication]) {
      if (runtime) {
        await runtime.waitForActiveDispatches();
        await runtime.close();
      }
    }
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);

it("instructions draft mutations remain bound to the user", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-instructions-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let modelClient: PrivateLocalConnection | undefined;
  let pluginClient: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    modelClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.model,
    });
    pluginClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.plugin,
    });

    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("runtime omitted its profile identity");
    const profileBefore = object(result(await rpc(client, "client.profile.open", { profileId })));
    const permissionsBefore = valuesAt(profileAt(profileBefore), "permissionRequests");
    const instructionText = "Keep replies concise.\nPreserve the user's terms.";
    if (!modelClient || !pluginClient)
      throw new Error("runtime did not provide the model and plugin client credentials");

    for (const nonUser of [modelClient, pluginClient]) {
      for (const [method, params] of [
        ["client.profile.instructions.set", { profileId, text: "unauthorized" }],
        ["client.profile.instructions.follow", { profileId, sourceProfileId: profileId }],
        ["client.profile.instructions.freeze", { profileId }],
        ["client.profile.instructions.detach", { profileId }],
      ] as const) {
        expect(await rpc(nonUser, method, params)).toMatchObject({
          kind: "response",
          error: { code: -32001, message: "user principal required" },
        });
      }
    }

    const updated = object(
      result(
        await rpc(client, "client.profile.instructions.set", {
          profileId,
          text: instructionText,
        }),
      ),
    );
    expect(valuesAt(profileAt(updated), "instructions")["text"]).toBe(instructionText);
    expect(valuesAt(profileAt(updated), "permissionRequests")).toEqual(permissionsBefore);
    expect(updated["hasUnsavedChanges"]).toBe(true);

    const saved = object(result(await rpc(client, "client.profile.save", { profileId })));
    const savedResult = object(saved["result"]);
    expect(savedResult["status"]).toBe("saved");
    const savedDefinition = object(savedResult["profile"]);
    expect(object(object(savedDefinition["sections"])["instructions"])["local"]).toEqual({
      text: instructionText,
    });
    expect(valuesAt(profileAt(saved), "permissionRequests")).toEqual(permissionsBefore);
    expect(
      valuesAt(
        profileAt(object(result(await rpc(client, "client.profile.open", { profileId })))),
        "instructions",
      )["text"],
    ).toBe(instructionText);
  } finally {
    await Promise.all(
      [client, modelClient, pluginClient]
        .filter((connection): connection is PrivateLocalConnection => connection !== undefined)
        .map((connection) => connection.close().catch(() => undefined)),
    );
    if (application) {
      await application.waitForActiveDispatches();
      await application.close();
    }
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("configured auth inheritance preserves binding authority and section isolation", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-auth-inheritance-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  const profileId = "00-profile-work";
  const authSourceId = "10-auth-source";
  const authBaseId = "11-auth-base";
  const appearanceSourceId = "20-appearance-source";
  const foreignSourceId = "30-foreign-source";
  const cycleSourceId = "40-cycle-source";
  const deletedSourceId = "50-deleted-source";
  const authReferences = {
    local: {
      credentialReference: "credential-responses",
      modelReference: "model-responses",
    },
  };
  const authBaseDefinition: ProfileDefinition = {
    id: authBaseId,
    displayName: "Authentication base",
    revision: "auth-base-1",
    sections: { authReferences, appearance: { local: { theme: "light" } } },
  };
  const definitions: ProfileDefinition[] = [
    {
      id: profileId,
      displayName: "Work",
      revision: "work-1",
      sections: {
        authReferences: { local: { modelReference: "model-responses" } },
      },
    },
    {
      id: authSourceId,
      displayName: "Authentication source",
      revision: "auth-source-1",
      sections: { appearance: { local: { theme: "light" } } },
    },
    authBaseDefinition,
    {
      id: appearanceSourceId,
      displayName: "Appearance source",
      revision: "appearance-1",
      sections: {
        authReferences,
        appearance: { local: { theme: "dark" } },
      },
    },
    {
      id: foreignSourceId,
      displayName: "Foreign binding source",
      revision: "foreign-1",
      sections: {
        authReferences: {
          local: {
            credentialReference: "credential-foreign",
            modelReference: "model-responses",
          },
        },
      },
    },
    {
      id: cycleSourceId,
      displayName: "Cycle source",
      revision: "cycle-1",
      sections: {
        authReferences: {
          source: { kind: "follow", profileId, section: "authReferences" },
        },
      },
    },
    {
      id: deletedSourceId,
      displayName: "Deleted source",
      revision: "deleted-1",
      sections: { authReferences },
    },
  ];
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  for (const definition of definitions) expect(store.create(definition, [])).toEqual([]);

  const requests: CapturedRequest[] = [];
  const selectedFetcher: typeof fetch = async (input, init) => {
    requests.push(captureRequest(input, init));
    return response(providerEvents("responses", "final").join(""));
  };
  const provider = createProvider("responses", selectedFetcher, {});
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let secondClient: PrivateLocalConnection | undefined;
  let modelClient: PrivateLocalConnection | undefined;
  let notifications: ReturnType<typeof notificationReader> | undefined;
  let reopenedApplication: PrivateRuntimeApplication | undefined;
  let reopenedClient: PrivateLocalConnection | undefined;
  let reopenedNotifications: ReturnType<typeof notificationReader> | undefined;

  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    secondClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    modelClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.model,
    });

    result(await rpc(client, "client.profile.select", { profileId }));
    result(await rpc(client, "client.profile.open", { profileId }));
    result(await rpc(secondClient, "client.profile.open", { profileId: authSourceId }));
    expect(
      await rpc(modelClient, "client.profile.authReferences.follow", {
        profileId,
        sourceProfileId: authSourceId,
      }),
    ).toMatchObject({
      kind: "response",
      error: { code: -32001, message: "user principal required" },
    });
    expect(
      await rpc(client, "client.profile.authReferences.follow", {
        profileId,
        sourceProfileId: authSourceId,
        credentialReference: "credential-foreign",
      }),
    ).toMatchObject({ kind: "response", error: { code: -32602 } });

    const initialFollow = object(
      result(
        await rpc(client, "client.profile.authReferences.follow", {
          profileId,
          sourceProfileId: authSourceId,
        }),
      ),
    );
    expect(initialFollow["result"]).toMatchObject({ status: "updated" });
    expect(initialFollow["authReferencesSourceKind"]).toBe("follow");
    expect(initialFollow["authReferencesFollowSourceId"]).toBe(authSourceId);
    expect(initialFollow["appearanceSourceKind"]).toBe("none");
    const initialProfile = profileAt(initialFollow);
    // The source has no binding and built-in credentials are never inherited, so only
    // the local model override remains.
    expect(valuesAt(initialProfile, "authReferences")).toEqual({
      modelReference: "model-responses",
    });

    const appearanceFollow = object(
      result(
        await rpc(client, "client.profile.appearance.follow", {
          profileId,
          sourceProfileId: appearanceSourceId,
        }),
      ),
    );
    expect(appearanceFollow["result"]).toMatchObject({ status: "updated" });
    expect(appearanceFollow["authReferencesFollowSourceId"]).toBe(authSourceId);
    expect(valuesAt(profileAt(appearanceFollow), "appearance")["theme"]).toBe("dark");

    for (const [sourceProfileId, reason] of [
      [foreignSourceId, "invalid-draft"],
      ["missing-auth-source", "missing-source"],
      [cycleSourceId, "cycle"],
    ] as const) {
      const rejected = object(
        result(
          await rpc(client, "client.profile.authReferences.follow", {
            profileId,
            sourceProfileId,
          }),
        ),
      );
      expect(rejected["result"]).toMatchObject({ status: "invalid", reason });
      expect(rejected["authReferencesFollowSourceId"]).toBe(authSourceId);
      expect(valuesAt(profileAt(rejected), "appearance")["theme"]).toBe("dark");
    }

    result(await rpc(client, "client.profile.delete", { profileId: deletedSourceId }));
    const deleted = object(
      result(
        await rpc(client, "client.profile.authReferences.follow", {
          profileId,
          sourceProfileId: deletedSourceId,
        }),
      ),
    );
    expect(deleted["result"]).toMatchObject({ status: "invalid", reason: "deleted-source" });
    expect(deleted["authReferencesFollowSourceId"]).toBe(authSourceId);

    const sourceUpdate = object(
      result(
        await rpc(secondClient, "client.profile.authReferences.follow", {
          profileId: authSourceId,
          sourceProfileId: authBaseId,
        }),
      ),
    );
    expect(sourceUpdate["result"]).toMatchObject({ status: "updated" });
    expect(
      object(result(await rpc(secondClient, "client.profile.save", { profileId: authSourceId })))[
        "result"
      ],
    ).toMatchObject({ status: "saved" });

    const conflict = object(result(await rpc(client, "client.profile.save", { profileId })));
    expect(conflict["result"]).toMatchObject({
      status: "conflict",
      changedProfileIds: [authSourceId],
    });
    const preserved = object(result(await rpc(client, "client.profile.open", { profileId })));
    expect(preserved["hasUnsavedChanges"]).toBe(true);
    expect(preserved["authReferencesFollowSourceId"]).toBe(authSourceId);
    expect(
      provenanceAt(profileAt(preserved), "authReferences", "/credentialReference"),
    ).toMatchObject({ profileId: authBaseId, revision: "auth-base-1", kind: "saved" });
    expect(valuesAt(profileAt(preserved), "appearance")["theme"]).toBe("dark");

    result(await rpc(client, "client.profile.discard", { profileId }));
    const authFollow = object(
      result(
        await rpc(client, "client.profile.authReferences.follow", {
          profileId,
          sourceProfileId: authSourceId,
        }),
      ),
    );
    expect(authFollow["result"]).toMatchObject({ status: "updated" });
    const appearanceFollowAgain = object(
      result(
        await rpc(client, "client.profile.appearance.follow", {
          profileId,
          sourceProfileId: appearanceSourceId,
        }),
      ),
    );
    expect(appearanceFollowAgain["result"]).toMatchObject({ status: "updated" });
    expect(
      object(result(await rpc(client, "client.profile.save", { profileId })))["result"],
    ).toMatchObject({ status: "saved" });

    await modelClient.close();
    modelClient = undefined;
    await closeRuntime(client, secondClient, notifications, application);
    client = undefined;
    secondClient = undefined;
    notifications = undefined;
    application = undefined;

    expect(
      store.save({ ...authBaseDefinition, revision: "auth-base-2" }, [
        { profileId: authBaseId, status: "available", revision: "auth-base-1" },
      ]),
    ).toEqual([]);

    reopenedApplication = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    reopenedClient = await connectPrivateLocalService({
      socketPath: reopenedApplication.socketPath,
      credentialPath: reopenedApplication.credentialPaths.user,
    });
    reopenedNotifications = notificationReader(reopenedClient);
    result(await rpc(reopenedClient, "client.profile.select", { profileId }));
    const reopened = object(
      result(await rpc(reopenedClient, "client.profile.open", { profileId })),
    );
    expect(reopened["authReferencesSourceKind"]).toBe("follow");
    expect(reopened["authReferencesFollowSourceId"]).toBe(authSourceId);
    expect(reopened["appearanceFollowSourceId"]).toBe(appearanceSourceId);
    const reopenedProfile = profileAt(reopened);
    expect(provenanceAt(reopenedProfile, "authReferences", "/credentialReference")).toMatchObject({
      profileId: authBaseId,
      revision: "auth-base-2",
      kind: "saved",
    });
    expect(valuesAt(reopenedProfile, "appearance")["theme"]).toBe("dark");
    expect(requests).toHaveLength(0);

    const session = object(result(await rpc(reopenedClient, "client.runtime.open", {})));
    const terminal = reopenedNotifications.wait("runtime.session.terminal");
    expect(
      result(
        await rpc(reopenedClient, "client.session.submit", {
          sequenceId: "auth-inheritance-run",
          payload: { text: "use the configured profile" },
          selectionRevision: session["selectionRevision"],
        }),
      ),
    ).toMatchObject({ status: "admitted" });
    expect(await terminal).toMatchObject({
      method: "runtime.session.terminal",
      params: { status: "completed", submissionId: "auth-inheritance-run" },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer synthetic-key-responses");
    expect(requests[0]?.body["model"]).toBe("model-responses");

    const frozen = object(
      result(await rpc(reopenedClient, "client.profile.authReferences.freeze", { profileId })),
    );
    expect(frozen["result"]).toMatchObject({ status: "frozen" });
    expect(frozen["authReferencesSourceKind"]).toBe("snapshot");
    expect(frozen["authReferencesFollowSourceId"]).toBeNull();
    expect(frozen["appearanceFollowSourceId"]).toBe(appearanceSourceId);
    expect(valuesAt(profileAt(frozen), "appearance")["theme"]).toBe("dark");

    const detached = object(
      result(await rpc(reopenedClient, "client.profile.authReferences.detach", { profileId })),
    );
    expect(detached["result"]).toMatchObject({ status: "detached" });
    expect(detached["authReferencesSourceKind"]).toBe("none");
    // Detaching keeps only local overrides; no built-in credential fills the gap.
    expect(valuesAt(profileAt(detached), "authReferences")).toEqual({
      modelReference: "model-responses",
    });
    expect(detached["appearanceFollowSourceId"]).toBe(appearanceSourceId);
    expect(valuesAt(profileAt(detached), "appearance")["theme"]).toBe("dark");

    const detachedSave = object(
      result(await rpc(reopenedClient, "client.profile.save", { profileId })),
    );
    const saveResult = object(detachedSave["result"]);
    expect(saveResult["status"]).toBe("saved");
    const savedAuthReferences = object(
      object(object(saveResult["profile"])["sections"])["authReferences"],
    );
    expect(object(savedAuthReferences["local"])["modelReference"]).toBe("model-responses");
    expect(requests).toHaveLength(1);
  } finally {
    await modelClient?.close().catch(() => undefined);
    await closeRuntime(client, secondClient, notifications, application);
    await closeRuntime(reopenedClient, undefined, reopenedNotifications, reopenedApplication);
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);

it("plugin configuration source controls preserve opaque values and identity", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-plugin-inheritance-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  const profileId = "target-profile";
  const sourceProfileId = "saved-plugin-source";
  const cycleProfileId = "cycle-plugin-source";
  const deletedProfileId = "deleted-plugin-source";
  const localConfiguration = {
    "local-workflow": { enabled: true, retained: { nested: ["opaque local value"] } },
    "unavailable-workflow": { futureValue: [1, true, { retained: "unknown namespace" }] },
  };
  const sourceConfiguration = {
    "parent-workflow": { enabled: false, extension: { field: "opaque source value" } },
    "unavailable-parent": { version: 7, flags: [false, "retained"] },
  };
  const definitions: ProfileDefinition[] = [
    {
      id: profileId,
      displayName: "Target",
      revision: "target-1",
      sections: {
        appearance: { local: { theme: "light" } },
        pluginConfiguration: { local: localConfiguration },
      },
    },
    {
      id: sourceProfileId,
      displayName: "Saved source",
      revision: "source-1",
      sections: {
        appearance: { local: { theme: "dark" } },
        pluginConfiguration: { local: sourceConfiguration },
      },
    },
    {
      id: cycleProfileId,
      displayName: "Cycle source",
      revision: "cycle-1",
      sections: {
        pluginConfiguration: {
          source: { kind: "follow", profileId, section: "pluginConfiguration" },
        },
      },
    },
    {
      id: deletedProfileId,
      displayName: "Deleted source",
      revision: "deleted-1",
      sections: { pluginConfiguration: { local: { "deleted-workflow": { enabled: true } } } },
    },
  ];
  const schemas: SectionSchemas = {
    authReferences: {
      kind: "object",
      fields: {
        credentialReference: { kind: "string", binding: "credential" },
        modelReference: { kind: "string", binding: "model" },
      },
    },
    appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
    permissionRequests: { kind: "object", fields: {} },
    pluginConfiguration: { kind: "namespaces" },
  };
  const builtin: ResolutionInput["builtin"] = {
    revision: "private-runtime-v1",
    sections: {
      authReferences: {},
      appearance: { theme: "light" },
      permissionRequests: {},
      pluginConfiguration: {},
    },
  };
  const bindings = { credential: new Set<string>(), model: new Set<string>() };
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  for (const definition of definitions) expect(store.create(definition, [])).toEqual([]);

  const entries = new Map<string, ProfileEntry>(
    definitions.map((definition) => [definition.id, { status: "available", definition }]),
  );
  const admissionCatalog = new ProfileDraftCatalog({
    profiles: entries,
    schemas,
    builtin,
    bindings,
  });
  admissionCatalog.openDraft("admission-reader", profileId);
  expect(
    admissionCatalog.setPluginConfigurationFollowSource(
      "admission-reader",
      profileId,
      sourceProfileId,
    ),
  ).toMatchObject({ status: "updated" });
  const admission = admissionCatalog.admit("admission-reader", profileId);
  expect(admission.status).toBe("admitted");
  if (admission.status !== "admitted") throw new Error("plugin settings were not admitted");
  const admittedValues = admission.snapshot.profile.sections.pluginConfiguration.values;
  expect(admittedValues["parent-workflow"]).toEqual(sourceConfiguration["parent-workflow"]);
  expect(admittedValues["local-workflow"]).toEqual(localConfiguration["local-workflow"]);
  const changedSourceDraft = admissionCatalog.openDraft("admission-writer", sourceProfileId);
  const changedSourceConfiguration = {
    ...sourceConfiguration,
    "parent-workflow": { enabled: true, extension: { field: "changed after admission" } },
  };
  admissionCatalog.updateDraft("admission-writer", sourceProfileId, {
    ...changedSourceDraft.sections,
    pluginConfiguration: { local: changedSourceConfiguration },
  });
  expect(admissionCatalog.saveDraft("admission-writer", sourceProfileId).status).toBe("saved");
  expect(admission.snapshot.profile.sections.pluginConfiguration.values["parent-workflow"]).toEqual(
    sourceConfiguration["parent-workflow"],
  );
  expect(
    admissionCatalog.resolve("admission-reader", profileId).sections.pluginConfiguration.values[
      "parent-workflow"
    ],
  ).toEqual(changedSourceConfiguration["parent-workflow"]);

  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let modelClient: PrivateLocalConnection | undefined;
  let pluginClient: PrivateLocalConnection | undefined;
  let reopenedApplication: PrivateRuntimeApplication | undefined;
  let reopenedClient: PrivateLocalConnection | undefined;
  let externalCatalog: ReturnType<typeof openPrivateProfileCatalog> | undefined;

  try {
    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    modelClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.model,
    });
    pluginClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.plugin,
    });
    result(await rpc(client, "client.profile.select", { profileId }));
    result(await rpc(client, "client.profile.open", { profileId }));

    for (const nonUser of [modelClient, pluginClient])
      expect(
        await rpc(nonUser, "client.profile.pluginConfiguration.follow", {
          profileId,
          sourceProfileId,
        }),
      ).toMatchObject({
        kind: "response",
        error: { code: -32001, message: "user principal required" },
      });

    const followed = object(
      result(
        await rpc(client, "client.profile.pluginConfiguration.follow", {
          profileId,
          sourceProfileId,
        }),
      ),
    );
    expect(followed["result"]).toMatchObject({ status: "updated" });
    expect(followed["pluginConfigurationSourceKind"]).toBe("follow");
    expect(followed["pluginConfigurationFollowSourceId"]).toBe(sourceProfileId);
    const followedProfile = profileAt(followed);
    expect(pluginConfigurationValuesAt(followed)).toMatchObject({
      "parent-workflow": sourceConfiguration["parent-workflow"],
      "local-workflow": localConfiguration["local-workflow"],
      "unavailable-workflow": localConfiguration["unavailable-workflow"],
      "unavailable-parent": sourceConfiguration["unavailable-parent"],
    });
    expect(provenanceAt(followedProfile, "pluginConfiguration", "/parent-workflow")).toMatchObject({
      profileId: sourceProfileId,
      revision: "source-1",
      kind: "saved",
    });
    expect(provenanceAt(followedProfile, "pluginConfiguration", "/local-workflow")).toMatchObject({
      profileId,
      kind: "draft",
    });
    expect(valuesAt(followedProfile, "appearance")["theme"]).toBe("light");

    const savedFollow = object(result(await rpc(client, "client.profile.save", { profileId })));
    expect(object(savedFollow["result"])["status"]).toBe("saved");
    await pluginClient?.close().catch(() => undefined);
    await closeRuntime(client, modelClient, undefined, application);
    application = undefined;
    client = undefined;
    modelClient = undefined;
    pluginClient = undefined;

    reopenedApplication = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
    });
    reopenedClient = await connectPrivateLocalService({
      socketPath: reopenedApplication.socketPath,
      credentialPath: reopenedApplication.credentialPaths.user,
    });
    result(await rpc(reopenedClient, "client.profile.select", { profileId }));
    const reopenedFollow = object(
      result(await rpc(reopenedClient, "client.profile.open", { profileId })),
    );
    expect(reopenedFollow["pluginConfigurationSourceKind"]).toBe("follow");
    expect(reopenedFollow["pluginConfigurationFollowSourceId"]).toBe(sourceProfileId);
    expect(pluginConfigurationValuesAt(reopenedFollow)["parent-workflow"]).toEqual(
      sourceConfiguration["parent-workflow"],
    );

    const frozen = object(
      result(await rpc(reopenedClient, "client.profile.pluginConfiguration.freeze", { profileId })),
    );
    expect(frozen["result"]).toMatchObject({ status: "frozen" });
    expect(frozen["pluginConfigurationSourceKind"]).toBe("snapshot");
    expect(frozen["pluginConfigurationFollowSourceId"]).toBeNull();
    expect(pluginConfigurationValuesAt(frozen)["local-workflow"]).toEqual(
      localConfiguration["local-workflow"],
    );
    expect(valuesAt(profileAt(frozen), "appearance")["theme"]).toBe("light");

    const detached = object(
      result(await rpc(reopenedClient, "client.profile.pluginConfiguration.detach", { profileId })),
    );
    expect(detached["result"]).toMatchObject({ status: "detached" });
    expect(detached["pluginConfigurationSourceKind"]).toBe("none");
    expect(detached["pluginConfigurationFollowSourceId"]).toBeNull();
    expect(pluginConfigurationValuesAt(detached)).toEqual(localConfiguration);
    expect(valuesAt(profileAt(detached), "appearance")["theme"]).toBe("light");

    const detachedSave = object(
      result(await rpc(reopenedClient, "client.profile.save", { profileId })),
    );
    expect(object(detachedSave["result"])["status"]).toBe("saved");
    const savedDefinition = openPrivateProfileStore({
      stateDirectory,
      workspaceDirectory,
    }).loadProfile(profileId);
    expect(savedDefinition?.status).toBe("available");
    if (savedDefinition?.status !== "available") throw new Error("saved profile was unavailable");
    expect(savedDefinition.definition.sections.pluginConfiguration).toEqual({
      source: { kind: "none" },
      local: localConfiguration,
    });

    const cycle = object(
      result(
        await rpc(reopenedClient, "client.profile.pluginConfiguration.follow", {
          profileId,
          sourceProfileId: cycleProfileId,
        }),
      ),
    );
    expect(cycle["result"]).toMatchObject({ status: "invalid", reason: "cycle" });
    expect(cycle["pluginConfigurationFollowSourceId"]).toBeNull();
    result(await rpc(reopenedClient, "client.profile.delete", { profileId: deletedProfileId }));
    const deleted = object(
      result(
        await rpc(reopenedClient, "client.profile.pluginConfiguration.follow", {
          profileId,
          sourceProfileId: deletedProfileId,
        }),
      ),
    );
    expect(deleted["result"]).toMatchObject({ status: "invalid", reason: "deleted-source" });
    expect(deleted["pluginConfigurationFollowSourceId"]).toBeNull();

    const casFollow = object(
      result(
        await rpc(reopenedClient, "client.profile.pluginConfiguration.follow", {
          profileId,
          sourceProfileId,
        }),
      ),
    );
    expect(casFollow["result"]).toMatchObject({ status: "updated" });
    externalCatalog = openPrivateProfileCatalog({
      profiles: new Map(),
      schemas,
      builtin,
      bindings,
      stateDirectory,
      workspaceDirectory,
    });
    const externalDraft = externalCatalog.openDraft("external-writer", sourceProfileId);
    externalCatalog.updateDraft("external-writer", sourceProfileId, {
      ...externalDraft.sections,
      pluginConfiguration: { local: changedSourceConfiguration },
    });
    expect(externalCatalog.saveDraft("external-writer", sourceProfileId).status).toBe("saved");
    const conflict = object(
      result(await rpc(reopenedClient, "client.profile.save", { profileId })),
    );
    expect(conflict["result"]).toMatchObject({
      status: "conflict",
      changedProfileIds: [sourceProfileId],
    });
    const preservedDraft = object(
      result(await rpc(reopenedClient, "client.profile.open", { profileId })),
    );
    expect(preservedDraft["hasUnsavedChanges"]).toBe(true);
    expect(preservedDraft["pluginConfigurationFollowSourceId"]).toBe(sourceProfileId);
    expect(pluginConfigurationValuesAt(preservedDraft)["local-workflow"]).toEqual(
      localConfiguration["local-workflow"],
    );
  } finally {
    await pluginClient?.close().catch(() => undefined);
    await closeRuntime(client, modelClient, undefined, application);
    await closeRuntime(reopenedClient, undefined, undefined, reopenedApplication);
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);

it("next message destination matches configured admission without hidden requests", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-next-destination-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  const profileId = "profile-ready";
  const unavailableProfileId = "profile-unavailable";
  const credentialReference = "credential-destination";
  const modelReference = "model-destination";
  const model = "safe-model-01";
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(
    store.create(
      {
        id: profileId,
        displayName: "Ready",
        revision: "ready-1",
        sections: {
          authReferences: { local: { credentialReference, modelReference } },
          appearance: { local: { theme: "light" } },
        },
      },
      [],
    ),
  ).toEqual([]);
  expect(
    store.create(
      {
        id: unavailableProfileId,
        displayName: "Unavailable",
        revision: "unavailable-1",
        sections: {
          authReferences: {
            local: { credentialReference: REMOVE, modelReference: REMOVE },
          },
          appearance: { local: { theme: "light" } },
        },
      },
      [],
    ),
  ).toEqual([]);

  const requests: CapturedRequest[] = [];
  const provider: PrivateRuntimeProvider = {
    label: "Synthetic destination provider",
    credentialReference,
    modelReference,
    selection: {
      accountId: "synthetic-account-237",
      apiKey: "synthetic-secret-237",
      model,
    },
    fetcher: async (input, init) => {
      requests.push(captureRequest(input, init));
      return response(providerEvents("responses", "final").join(""));
    },
  };
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let secondClient: PrivateLocalConnection | undefined;
  let modelClient: PrivateLocalConnection | undefined;
  let pluginClient: PrivateLocalConnection | undefined;
  let notifications: ReturnType<typeof notificationReader> | undefined;

  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    secondClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    modelClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.model,
    });
    pluginClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.plugin,
    });
    notifications = notificationReader(client);

    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    expect(object(opened["profile"])["id"]).toBe(profileId);
    const expectedDestination = {
      profileId,
      status: "configured",
      family: "responses",
      model,
    };
    expect(opened["nextDestination"]).toEqual(expectedDestination);
    expect(Object.keys(object(opened["nextDestination"])).toSorted()).toEqual([
      "family",
      "model",
      "profileId",
      "status",
    ]);
    const projection = JSON.stringify(opened["nextDestination"]);
    for (const hidden of [
      "credential-destination",
      "model-destination",
      "synthetic-account-237",
      "synthetic-secret-237",
    ])
      expect(projection).not.toContain(hidden);
    expect(requests).toHaveLength(0);

    const profileView = object(result(await rpc(client, "client.profile.open", { profileId })));
    expect(profileView["nextDestination"]).toEqual(expectedDestination);
    expect(requests).toHaveLength(0);
    for (const principal of [modelClient, pluginClient]) {
      expect(await rpc(principal, "client.runtime.open", {})).toMatchObject({
        kind: "response",
        error: { code: -32001 },
      });
    }

    result(await rpc(secondClient, "client.profile.open", { profileId }));
    result(await rpc(secondClient, "client.profile.theme.set", { profileId, theme: "dark" }));
    const saved = object(result(await rpc(secondClient, "client.profile.save", { profileId })));
    expect(object(saved["result"])["status"]).toBe("saved");
    expect(saved["nextDestination"]).toEqual(expectedDestination);
    const conflicted = object(result(await rpc(client, "client.runtime.open", {})));
    expect(conflicted["nextDestination"]).toEqual({
      profileId,
      status: "unavailable",
    });
    const rejected = result(
      await rpc(client, "client.session.submit", {
        sequenceId: "conflicted-next-destination",
        payload: { text: "use the stale profile draft" },
        selectionRevision: conflicted["selectionRevision"],
      }),
    );
    expect(object(rejected)["status"]).toBe("conflict");
    expect(requests).toHaveLength(0);

    const discarded = object(result(await rpc(client, "client.profile.discard", { profileId })));
    expect(discarded["nextDestination"]).toEqual(expectedDestination);
    const current = object(result(await rpc(client, "client.runtime.open", {})));
    expect(current["nextDestination"]).toEqual(expectedDestination);
    expect(requests).toHaveLength(0);

    const accepted = waitForAdmittedTarget(notifications, "configured-next-destination");
    const configuredTerminal = notifications.wait("runtime.session.terminal");
    const submission = object(
      result(
        await rpc(client, "client.session.submit", {
          sequenceId: "configured-next-destination",
          payload: { text: "use the displayed configured model" },
          selectionRevision: current["selectionRevision"],
        }),
      ),
    );
    expect(submission["status"]).toBe("admitted");
    const acceptedTurn = await accepted;
    expect(object(acceptedTurn["execution"])["profileId"]).toBe(profileId);
    expect(object((await configuredTerminal).params)).toMatchObject({
      submissionId: "configured-next-destination",
      status: "completed",
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://api.openai.com/v1/responses");
    expect(requests[0]?.body["model"]).toBe(model);

    const unbound = object(
      result(await rpc(client, "client.profile.select", { profileId: unavailableProfileId })),
    );
    expect(unbound["nextDestination"]).toEqual({
      profileId: unavailableProfileId,
      status: "unavailable",
    });
    const unavailableTerminal = notifications.wait("runtime.session.terminal");
    const unavailableSubmit = object(
      result(
        await rpc(client, "client.session.submit", {
          sequenceId: "unavailable-next-destination",
          payload: { text: "do not fall back to another model" },
          selectionRevision: unbound["selectionRevision"],
        }),
      ),
    );
    expect(unavailableSubmit["status"]).toBe("admitted");
    expect(object((await unavailableTerminal).params)).toMatchObject({
      submissionId: "unavailable-next-destination",
      status: "failed",
    });
    expect(requests).toHaveLength(1);
  } finally {
    notifications?.close();
    await Promise.all(
      [client, secondClient, modelClient, pluginClient]
        .filter((connection): connection is PrivateLocalConnection => connection !== undefined)
        .map((connection) => connection.close().catch(() => undefined)),
    );
    if (application) {
      await application.waitForActiveDispatches();
      await application.close();
    }
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);

it("private profile binding selection preserves admitted requests and saved choices", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-provider-selection-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  const duplicateStateDirectory = join(temporary, "duplicate-state");
  const duplicateWorkspaceDirectory = join(temporary, "duplicate-workspace");
  const metadataStateDirectory = join(temporary, "metadata-state");
  const metadataWorkspaceDirectory = join(temporary, "metadata-workspace");
  const alternateReply = "Alternate binding answer.";
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(metadataWorkspaceDirectory, { mode: 0o700 });

  const firstRequests: CapturedRequest[] = [];
  const alternateRequests: CapturedRequest[] = [];
  const firstBody = providerEvents("responses", "final").join("");
  const split = Math.max(1, Math.floor(firstBody.length / 2));
  const held = hold(firstBody.slice(0, split), firstBody.slice(split));
  let markFirstRequestStarted!: () => void;
  const firstRequestStarted = new Promise<void>((resolve) => {
    markFirstRequestStarted = resolve;
  });
  const firstProvider = createProvider(
    "responses",
    async (input, init) => {
      firstRequests.push(captureRequest(input, init));
      if (firstRequests.length === 1) {
        markFirstRequestStarted();
        return held.response;
      }
      return response(providerEvents("responses", "final").join(""));
    },
    {},
  );
  const alternateProvider = createProvider(
    "messages",
    async (input, init) => {
      alternateRequests.push(captureRequest(input, init));
      return response(messagesResponse("binding-b-final", { type: "text", text: alternateReply }));
    },
    {},
  );

  let application: PrivateRuntimeApplication | undefined;
  let userConnection: PrivateLocalConnection | undefined;
  let profileConnection: PrivateLocalConnection | undefined;
  let modelConnection: PrivateLocalConnection | undefined;
  let pluginConnection: PrivateLocalConnection | undefined;
  let notifications: ReturnType<typeof notificationReader> | undefined;
  let profileNotifications: ReturnType<typeof notificationReader> | undefined;
  let pendingFirstSubmission: Promise<Uint8Array> | undefined;
  let reopenedApplication: PrivateRuntimeApplication | undefined;
  let reopenedConnection: PrivateLocalConnection | undefined;
  let reopenedNotifications: ReturnType<typeof notificationReader> | undefined;

  try {
    await expect(
      startPrivateRuntimeApplication({
        stateDirectory: duplicateStateDirectory,
        workspaceDirectory: duplicateWorkspaceDirectory,
        provider: firstProvider,
        additionalProviders: [firstProvider],
      }),
    ).rejects.toThrow("private runtime provider auth reference pairs must be unique");
    expect(existsSync(duplicateStateDirectory)).toBe(false);
    expect(existsSync(duplicateWorkspaceDirectory)).toBe(false);

    let metadataError: unknown;
    try {
      await startPrivateRuntimeApplication({
        stateDirectory: metadataStateDirectory,
        workspaceDirectory: metadataWorkspaceDirectory,
        provider: firstProvider,
        additionalProviders: [
          { ...alternateProvider, label: `Alternate ${firstProvider.selection.apiKey}` },
        ],
      });
    } catch (error) {
      metadataError = error;
    }
    expect(metadataError).toBeInstanceOf(TypeError);
    const metadataMessage = metadataError instanceof Error ? metadataError.message : "";
    expect(metadataMessage).toBe(
      "private runtime provider metadata must not contain credential bytes",
    );
    expect(metadataMessage).not.toContain(firstProvider.selection.apiKey);
    expect(metadataMessage).not.toContain(alternateProvider.selection.apiKey);
    expect(existsSync(metadataStateDirectory)).toBe(false);
    expect(firstRequests).toHaveLength(0);
    expect(alternateRequests).toHaveLength(0);

    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: firstProvider,
      additionalProviders: [alternateProvider],
    });
    const user = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    userConnection = user;
    const profileClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    profileConnection = profileClient;
    const model = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.model,
    });
    modelConnection = model;
    const plugin = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.plugin,
    });
    pluginConnection = plugin;
    const userNotifications = notificationReader(user);
    notifications = userNotifications;
    const profileClientNotifications = notificationReader(profileClient);
    profileNotifications = profileClientNotifications;
    const peer = createRemoteProfilePeer(profileClient);

    const opened = object(result(await rpc(user, "client.runtime.open", {})));
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("runtime snapshot omitted its profile id");
    const bindings = await peer.listProviderBindings();
    expect(bindings).toEqual([
      {
        label: "Synthetic responses",
        credentialReference: "credential-responses",
        modelReference: "model-responses",
        family: "responses",
        model: "model-responses",
        contextLimits: {
          contextWindow: null,
          maxInputTokens: null,
          maxOutputTokens: null,
          source: "model limits unavailable",
        },
      },
      {
        label: "Synthetic messages",
        credentialReference: "credential-messages",
        modelReference: "model-messages",
        family: "messages",
        model: "model-messages",
        contextLimits: {
          contextWindow: null,
          maxInputTokens: null,
          maxOutputTokens: null,
          source: "model limits unavailable",
        },
      },
    ]);
    const savedProfile = await peer.loadDraft(profileId);
    expect(savedProfile.sections.authReferences.values).toMatchObject({
      credentialReference: "credential-responses",
      modelReference: "model-responses",
    });
    expect(JSON.stringify({ bindings, savedProfile })).not.toContain(
      firstProvider.selection.apiKey,
    );
    expect(JSON.stringify({ bindings, savedProfile })).not.toContain(
      alternateProvider.selection.apiKey,
    );

    for (const nonUser of [model, plugin]) {
      expect(await rpc(nonUser, "client.profile.providerBindings.list", {})).toMatchObject({
        kind: "response",
        error: { code: -32001 },
      });
      expect(
        await rpc(nonUser, "client.profile.authReferences.select", {
          profileId,
          credentialReference: "credential-messages",
          modelReference: "model-messages",
        }),
      ).toMatchObject({ kind: "response", error: { code: -32001 } });
    }

    for (const [credentialReference, modelReference] of [
      ["credential-responses", "model-messages"],
      ["credential-unknown", "model-responses"],
    ]) {
      expect(
        await rpc(user, "client.profile.authReferences.select", {
          profileId,
          credentialReference,
          modelReference,
        }),
      ).toMatchObject({ kind: "response", error: { code: -32004 } });
    }
    const unchangedProfile = await peer.loadDraft(profileId);
    expect(unchangedProfile.sections.authReferences.values).toEqual(
      savedProfile.sections.authReferences.values,
    );
    expect(peer.hasUnsavedChanges(profileId)).toBe(false);
    expect(peer.getNextDestination(profileId)).toMatchObject({
      status: "configured",
      family: "responses",
      model: "model-responses",
    });
    expect(firstRequests).toHaveLength(0);
    expect(alternateRequests).toHaveLength(0);

    const firstSubmissionId = "private-binding-admitted-a";
    const firstTerminal = userNotifications.wait("runtime.session.terminal");
    const acceptedA = waitForAdmittedTarget(userNotifications, firstSubmissionId);
    pendingFirstSubmission = user.sendFrame(
      encodeRpcRequest("client.session.submit", firstSubmissionId, {
        sequenceId: firstSubmissionId,
        payload: { text: "Use the saved provider binding." },
        selectionRevision: opened["selectionRevision"],
      }),
    );
    const admittedTargetA = await acceptedA;
    await firstRequestStarted;
    expect(object(admittedTargetA["execution"])["profileId"]).toBe(profileId);
    expect(firstRequests).toHaveLength(1);
    expect(alternateRequests).toHaveLength(0);

    const selectedAlternate = await peer.selectProviderBinding(
      profileId,
      "credential-messages",
      "model-messages",
    );
    expect(selectedAlternate.sections.authReferences.values).toMatchObject({
      credentialReference: "credential-messages",
      modelReference: "model-messages",
    });
    expect(peer.hasUnsavedChanges(profileId)).toBe(true);
    expect(peer.getNextDestination(profileId)).toMatchObject({
      status: "configured",
      family: "messages",
      model: "model-messages",
    });
    const pendingSnapshot = object(result(await rpc(profileClient, "client.runtime.open", {})));
    expect(pendingSnapshot["providerLabel"]).toBe("Synthetic messages");
    expect(pendingSnapshot["nextDestination"]).toMatchObject({
      status: "configured",
      family: "messages",
      model: "model-messages",
    });
    expect(JSON.stringify(selectedAlternate)).not.toContain(firstProvider.selection.apiKey);
    expect(JSON.stringify(selectedAlternate)).not.toContain(alternateProvider.selection.apiKey);

    held.release();
    const [firstResponse, firstTerminalNotice] = await Promise.all([
      pendingFirstSubmission,
      firstTerminal,
    ]);
    expect(result(parseRpcEnvelope(firstResponse))).toMatchObject({ status: "admitted" });
    expect(firstTerminalNotice.params).toMatchObject({
      submissionId: firstSubmissionId,
      status: "completed",
    });
    expect(JSON.stringify(firstTerminalNotice.params)).not.toContain(
      firstProvider.selection.apiKey,
    );
    expect(JSON.stringify(firstTerminalNotice.params)).not.toContain(
      alternateProvider.selection.apiKey,
    );
    expect(firstRequests[0]?.url).toBe("https://api.openai.com/v1/responses");
    expect(firstRequests[0]?.headers.get("authorization")).toBe("Bearer synthetic-key-responses");
    expect(firstRequests[0]?.body["model"]).toBe("model-responses");
    expect(alternateRequests).toHaveLength(0);

    const submitAndWait = async (
      connection: PrivateLocalConnection,
      reader: ReturnType<typeof notificationReader>,
      submissionId: string,
      message: string,
    ): Promise<void> => {
      const ready = object(result(await rpc(connection, "client.runtime.open", {})));
      const terminal = (async () => {
        for (;;) {
          const notice = await reader.wait("runtime.session.terminal");
          if (object(notice.params)["submissionId"] === submissionId) return notice;
        }
      })();
      const pending = connection.sendFrame(
        encodeRpcRequest("client.session.submit", submissionId, {
          sequenceId: submissionId,
          payload: { text: message },
          selectionRevision: ready["selectionRevision"],
        }),
      );
      const [frame, notice] = await Promise.all([pending, terminal]);
      expect(result(parseRpcEnvelope(frame))).toMatchObject({ status: "admitted" });
      const terminalParams = object(notice.params);
      const status = terminalParams["status"];
      const terminalStatus =
        status === "completed" || status === "failed" || status === "stopped" ? status : "other";
      const terminalSnapshot = terminalParams["snapshot"];
      const terminalTranscript =
        terminalSnapshot !== null &&
        typeof terminalSnapshot === "object" &&
        !Array.isArray(terminalSnapshot)
          ? Reflect.get(terminalSnapshot, "transcript")
          : undefined;
      const lastEntry = Array.isArray(terminalTranscript) ? terminalTranscript.at(-1) : undefined;
      const lastContent =
        lastEntry !== null && typeof lastEntry === "object" && !Array.isArray(lastEntry)
          ? Reflect.get(lastEntry, "content")
          : undefined;
      const expectedRefusal =
        "Provider request failed or saved context was incompatible. Check the provider/account, or start a new session before retrying.";
      expect(
        notice.params,
        JSON.stringify({
          terminalStatus,
          firstRequestCount: firstRequests.length,
          alternateRequestCount: alternateRequests.length,
          providerHistoryRefusalDisplayed:
            terminalParams["text"] === expectedRefusal || lastContent === expectedRefusal,
        }),
      ).toMatchObject({ submissionId, status: "completed" });
      expect(JSON.stringify(terminalParams)).not.toContain(firstProvider.selection.apiKey);
      expect(JSON.stringify(terminalParams)).not.toContain(alternateProvider.selection.apiKey);
    };

    await submitAndWait(
      profileClient,
      profileClientNotifications,
      "private-binding-next-b",
      "Question under alternate binding.",
    );
    expect(alternateRequests).toHaveLength(1);
    expect(alternateRequests[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(alternateRequests[0]?.headers.get("x-api-key")).toBe("synthetic-key-messages");
    expect(alternateRequests[0]?.body["model"]).toBe("model-messages");
    expect(withoutRequestContext(alternateRequests[0]?.body["messages"])).toEqual([
      { role: "user", content: "Use the saved provider binding." },
      { role: "assistant", content: [{ type: "text", text: finalText }] },
      { role: "user", content: "Question under alternate binding." },
    ]);

    expect(await peer.discardDraft(profileId)).toBe(true);
    expect(peer.resolveDraft(profileId).sections.authReferences.values).toMatchObject({
      credentialReference: "credential-responses",
      modelReference: "model-responses",
    });
    expect(peer.getNextDestination(profileId)).toMatchObject({
      status: "configured",
      family: "responses",
      model: "model-responses",
    });
    await submitAndWait(
      profileClient,
      profileClientNotifications,
      "private-binding-discard-a",
      "Question after discarding alternate binding.",
    );
    expect(firstRequests).toHaveLength(2);
    expect(firstRequests[1]?.headers.get("authorization")).toBe("Bearer synthetic-key-responses");
    expect(firstRequests[1]?.body["model"]).toBe("model-responses");
    const inputAfterDiscard = firstRequests[1]?.body["input"];
    const alternateUserIndex = requestRecordIndex(inputAfterDiscard, {
      role: "user",
      content: "Question under alternate binding.",
    });
    const alternateAssistantIndex = requestRecordIndex(inputAfterDiscard, {
      role: "assistant",
      content: alternateReply,
    });
    const discardedUserIndex = requestRecordIndex(inputAfterDiscard, {
      role: "user",
      content: "Question after discarding alternate binding.",
    });
    expect(alternateUserIndex).toBeGreaterThanOrEqual(0);
    expect(alternateAssistantIndex).toBeGreaterThan(alternateUserIndex);
    expect(discardedUserIndex).toBeGreaterThan(alternateAssistantIndex);

    await peer.selectProviderBinding(profileId, "credential-messages", "model-messages");
    expect((await peer.saveDraft(profileId)).status).toBe("saved");
    expect(peer.hasUnsavedChanges(profileId)).toBe(false);
    const requestCountBeforeRestart = firstRequests.length + alternateRequests.length;

    userNotifications.close();
    notifications = undefined;
    await user.close();
    userConnection = undefined;
    profileClientNotifications.close();
    profileNotifications = undefined;
    await profileClient.close();
    profileConnection = undefined;
    await model.close();
    modelConnection = undefined;
    await plugin.close();
    pluginConnection = undefined;
    await application.waitForActiveDispatches();
    await application.close();
    application = undefined;

    reopenedApplication = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: firstProvider,
      additionalProviders: [alternateProvider],
    });
    const reopened = await connectPrivateLocalService({
      socketPath: reopenedApplication.socketPath,
      credentialPath: reopenedApplication.credentialPaths.user,
    });
    reopenedConnection = reopened;
    const reopenedReader = notificationReader(reopened);
    reopenedNotifications = reopenedReader;
    const reopenedPeer = createRemoteProfilePeer(reopened);
    const reopenedWorkspace = await reopenedPeer.openWorkspace();
    expect(reopenedWorkspace.nextDestination).toMatchObject({
      status: "configured",
      family: "messages",
      model: "model-messages",
    });
    const reopenedProfile = await reopenedPeer.loadDraft(profileId);
    expect(reopenedProfile.sections.authReferences.values).toMatchObject({
      credentialReference: "credential-messages",
      modelReference: "model-messages",
    });
    expect(firstRequests.length + alternateRequests.length).toBe(requestCountBeforeRestart);

    await submitAndWait(
      reopened,
      reopenedReader,
      "private-binding-reopened-b",
      "Question after reopening alternate binding.",
    );
    expect(alternateRequests).toHaveLength(2);
    expect(alternateRequests[1]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(alternateRequests[1]?.headers.get("x-api-key")).toBe("synthetic-key-messages");
    expect(alternateRequests[1]?.body["model"]).toBe("model-messages");
    expect(withoutRequestContext(alternateRequests[1]?.body["messages"])).toEqual([
      { role: "user", content: "Use the saved provider binding." },
      { role: "assistant", content: [{ type: "text", text: finalText }] },
      { role: "user", content: "Question under alternate binding." },
      { role: "assistant", content: [{ type: "text", text: alternateReply }] },
      { role: "user", content: "Question after discarding alternate binding." },
      { role: "assistant", content: [{ type: "text", text: finalText }] },
      { role: "user", content: "Question after reopening alternate binding." },
    ]);
  } finally {
    held.release();
    if (pendingFirstSubmission)
      await Promise.race([
        pendingFirstSubmission.then(
          () => undefined,
          () => undefined,
        ),
        new Promise<void>((resolve) => setTimeout(resolve, 4_000)),
      ]);
    notifications?.close();
    profileNotifications?.close();
    reopenedNotifications?.close();
    await Promise.all(
      [userConnection, profileConnection, modelConnection, pluginConnection, reopenedConnection]
        .filter((connection): connection is PrivateLocalConnection => connection !== undefined)
        .map((connection) => connection.close().catch(() => undefined)),
    );
    if (application) {
      await application.waitForActiveDispatches();
      await application.close();
    }
    if (reopenedApplication) {
      await reopenedApplication.waitForActiveDispatches();
      await reopenedApplication.close();
    }
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);

it("private Google and Chat bindings continue plaintext history without replay or fallback", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-google-chat-history-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  const googleRequests: CapturedRequest[] = [];
  const chatRequests: CapturedRequest[] = [];
  const firstQuestion = "Question for Google.";
  const googleAnswer = "Google kept this earlier answer.";
  const chatQuestion = "Continue with Mistral Chat.";
  const chatAnswer = "Chat kept its earlier answer.";
  const finalQuestion = "Return to Google with full history.";
  const googleProvider: PrivateRuntimeProvider = {
    label: "Synthetic Google",
    credentialReference: "credential-google",
    modelReference: "model-google",
    kind: "generate-content",
    selection: {
      accountId: "account-google",
      apiKey: "synthetic-key-google",
      model: "model-google",
    },
    maxOutputTokens,
    fetcher: async (input, init) => {
      googleRequests.push(captureRequest(input, init));
      return response(generateEvent([{ text: googleAnswer }]));
    },
  };
  const chatProvider: PrivateRuntimeProvider = {
    label: "Synthetic Mistral Chat",
    credentialReference: "credential-mistral",
    modelReference: "model-mistral",
    kind: "chat-completions",
    service: "mistral",
    selection: {
      accountId: "account-mistral",
      apiKey: "synthetic-key-mistral",
      model: "model-mistral",
    },
    fetcher: async (input, init) => {
      chatRequests.push(captureRequest(input, init));
      return response(
        `${data({
          id: "mistral-history-answer",
          object: "chat.completion.chunk",
          created: 1_800_000_000,
          model: "provider-reported-model",
          choices: [{ index: 0, delta: { content: chatAnswer }, finish_reason: "stop" }],
        })}data: [DONE]\n\n`,
      );
    },
  };

  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let notifications: ReturnType<typeof notificationReader> | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: googleProvider,
      additionalProviders: [chatProvider],
    });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    notifications = notificationReader(client);
    const connection = client;
    const notificationEvents = notifications;
    if (!connection || !notificationEvents)
      throw new Error("private runtime user connection is unavailable");
    const peer = createRemoteProfilePeer(connection);
    const opened = object(result(await rpc(connection, "client.runtime.open", {})));
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("runtime snapshot omitted its profile id");

    const submit = async (submissionId: string, text: string): Promise<void> => {
      const ready = object(result(await rpc(connection, "client.runtime.open", {})));
      const terminal = notificationEvents.wait("runtime.session.terminal");
      const accepted = waitForAdmittedTarget(notificationEvents, submissionId);
      const pending = connection.sendFrame(
        encodeRpcRequest("client.session.submit", `${submissionId}-rpc`, {
          sequenceId: submissionId,
          payload: { text },
          selectionRevision: ready["selectionRevision"],
        }),
      );
      const [frame, target, notice] = await Promise.all([pending, accepted, terminal]);
      expect(result(parseRpcEnvelope(frame))).toMatchObject({ status: "admitted" });
      expect(object(target["execution"])["profileId"]).toBe(profileId);
      expect(object(notice.params)).toMatchObject({ submissionId, status: "completed" });
    };

    await submit("google-history-first", firstQuestion);
    expect(googleRequests).toHaveLength(1);
    expect(chatRequests).toHaveLength(0);

    await peer.selectProviderBinding(profileId, "credential-mistral", "model-mistral");
    expect((await peer.saveDraft(profileId)).status).toBe("saved");
    await submit("chat-history-middle", chatQuestion);
    expect(googleRequests).toHaveLength(1);
    expect(chatRequests).toHaveLength(1);

    await peer.selectProviderBinding(profileId, "credential-google", "model-google");
    expect((await peer.saveDraft(profileId)).status).toBe("saved");
    await submit("google-history-last", finalQuestion);
    expect(googleRequests).toHaveLength(2);
    expect(chatRequests).toHaveLength(1);

    expect(googleRequests[0]?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/model-google:streamGenerateContent?alt=sse",
    );
    expect(withoutRequestContext(googleRequests[0]?.body["contents"])).toEqual([
      { role: "user", parts: [{ text: firstQuestion }] },
    ]);
    expect(chatRequests[0]?.url).toBe("https://api.mistral.ai/v1/chat/completions");
    expect(chatRequests[0]?.headers.get("authorization")).toBe("Bearer synthetic-key-mistral");
    expect(chatRequests[0]?.body["model"]).toBe("model-mistral");
    expect(withoutRequestContext(chatRequests[0]?.body["messages"])).toEqual([
      {
        role: "system",
        content: expect.stringContaining("Meta addresses name things SyPi keeps."),
      },
      { role: "user", content: firstQuestion },
      { role: "assistant", content: googleAnswer },
      { role: "user", content: chatQuestion },
    ]);
    expect(withoutRequestContext(googleRequests[1]?.body["contents"])).toEqual([
      { role: "user", parts: [{ text: firstQuestion }] },
      { role: "model", parts: [{ text: googleAnswer }] },
      { role: "user", parts: [{ text: chatQuestion }] },
      { role: "model", parts: [{ text: chatAnswer }] },
      { role: "user", parts: [{ text: finalQuestion }] },
    ]);
  } finally {
    notifications?.close();
    await client?.close().catch(() => undefined);
    if (application) {
      await application.waitForActiveDispatches();
      await application.close();
    }
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);

it("private runtime names an unbound model and a rejected key instead of a generic failure", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-actionable-failure-"));
  const requests: CapturedRequest[] = [];
  const rejectedProvider: PrivateRuntimeProvider = {
    label: "Rejected OpenRouter",
    credentialReference: "credential-rejected",
    modelReference: "model-rejected",
    kind: "chat-completions",
    service: "openrouter",
    openrouter: {
      only: ["deepseek"],
      dataCollection: "deny",
      allowFallbacks: false,
    },
    selection: {
      accountId: "or-test",
      apiKey: "sk-or-test",
      model: "deepseek/deepseek-chat",
    },
    fetcher: async (input, init) => {
      requests.push(captureRequest(input, init));
      return new Response(JSON.stringify({ error: { message: "No auth credentials found" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    },
  };
  const refusedProvider: PrivateRuntimeProvider = {
    ...rejectedProvider,
    label: "Refused OpenRouter",
    credentialReference: "credential-refused",
    modelReference: "model-refused",
    fetcher: async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), {
          code: "ECONNREFUSED",
        }),
      });
    },
  };
  const failedEntry = async (
    name: string,
    submissionId: string,
    bind?: string,
  ): Promise<string> => {
    const stateDirectory = join(temporary, name, "state");
    const workspaceDirectory = join(temporary, name, "workspace");
    mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
    mkdirSync(workspaceDirectory, { recursive: true, mode: 0o700 });
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      // Like an account added in the TUI: configured, but not bound to the profile.
      additionalProviders: [rejectedProvider, refusedProvider],
    });
    const client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const notifications = notificationReader(client);
    try {
      if (bind) {
        const peer = createRemoteProfilePeer(client);
        const opened = object(result(await rpc(client, "client.runtime.open", {})));
        const profileId = object(opened["profile"])["id"];
        if (typeof profileId !== "string")
          throw new Error("runtime snapshot omitted its profile id");
        await peer.selectProviderBinding(profileId, bind, bind.replace("credential", "model"));
        if ((await peer.saveDraft(profileId)).status !== "saved") throw new Error("save failed");
      }
      const ready = object(result(await rpc(client, "client.runtime.open", {})));
      const terminal = notifications.wait("runtime.session.terminal");
      const accepted = waitForAdmittedTarget(notifications, submissionId);
      const pending = client.sendFrame(
        encodeRpcRequest("client.session.submit", `${submissionId}-rpc`, {
          sequenceId: submissionId,
          payload: { text: "hello" },
          selectionRevision: ready["selectionRevision"],
        }),
      );
      const [, , notice] = await Promise.all([pending, accepted, terminal]);
      const params = object(notice.params);
      expect(params).toMatchObject({ submissionId, status: "failed" });
      const shown = object(params["snapshot"])["transcript"];
      if (!Array.isArray(shown)) throw new Error("terminal snapshot has no transcript");
      const entry = object(shown.at(-1));
      expect(entry).toMatchObject({ kind: "assistant", status: "failed" });
      const content = entry["content"];
      if (typeof content !== "string") throw new Error("failed entry has no text content");
      return content;
    } finally {
      notifications.close();
      await client.close().catch(() => undefined);
      await application.waitForActiveDispatches();
      await application.close();
    }
  };
  try {
    // 401 from the real request path: a request is sent, and the error names the key.
    const rejected = await failedEntry("keyed", "rejected-key", "credential-rejected");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer sk-or-test");
    expect(rejected).toContain("rejected the API key (HTTP 401/403)");
    expect(rejected).not.toContain("Provider request failed or saved context");

    // A refused connection is not an unknown outcome: the message says to check the provider.
    const refused = await failedEntry("refused", "refused-key", "credential-refused");
    expect(refused).toContain("Could not connect to the provider");
    expect(refused).not.toContain("Operation outcome unknown");

    // The account exists but is not bound to the profile: nothing is sent and the message says how to bind.
    const unbound = await failedEntry("bare", "no-model");
    expect(requests).toHaveLength(1);
    expect(unbound).toContain("No model is selected for this profile");
    expect(unbound).toContain("Models & accounts");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}, 30_000);

it("private runtime reopen surfaces interrupted work without replay or approval revival", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-interrupted-reopen-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  const originalFile = join(workspaceDirectory, "allowed", "notes.txt");
  const originalBytes = "unchanged original\n";
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
  writeFileSync(originalFile, originalBytes);

  const profileId = "profile-recovery-target";
  const otherProfileId = "profile-recovery-other";
  const boundedProfileId = "profile-recovery-bounded";
  const liveProfileId = "profile-recovery-live-control";
  const profileStore = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  for (const [id, displayName] of [
    [profileId, "Recovery target"],
    [otherProfileId, "Recovery other"],
    [boundedProfileId, "Recovery bounded"],
    [liveProfileId, "Fresh live control"],
  ] as const) {
    expect(
      profileStore.create(
        {
          id,
          displayName,
          revision: `saved:${id}`,
          // Only the live control submits; built-in credentials are not inherited.
          sections:
            id === liveProfileId
              ? {
                  authReferences: {
                    local: {
                      credentialReference: "credential-responses",
                      modelReference: "model-responses",
                    },
                  },
                }
              : {},
        },
        [],
      ),
    ).toEqual([]);
  }

  const identity = {
    runtimeId: `private-${createHash("sha256").update(realpathSync(stateDirectory)).digest("hex").slice(0, 32)}`,
    historyId: "private-history-v1",
    sessionId: profileId,
  };
  const otherIdentity = { ...identity, sessionId: otherProfileId };
  const boundedIdentity = { ...identity, sessionId: boundedProfileId };
  const clientId = "private-user";
  const databasePath = join(stateDirectory, "journal.sqlite");
  const journal = await openJournal(databasePath);
  let seededLastSequence = "0";
  try {
    const pendingScope = { identity, clientId, submissionId: "interrupted-before-effect" };
    await journal.admit({ scope: pendingScope, payload: { message: "private pending input" } });
    const unknownScope = { identity, clientId, submissionId: "interrupted-unknown-effect" };
    await journal.admit({ scope: unknownScope, payload: { message: "private unknown input" } });
    await journal.recordIntent(unknownScope, "private-file-effect", {
      operation: "private replacement payload",
    });
    const savedScope = { identity, clientId, submissionId: "saved-terminal-view" };
    const savedAdmission = await journal.admit({
      scope: savedScope,
      payload: { message: "private saved input" },
    });
    const savedIntent = await journal.recordIntent(savedScope, "saved-control-effect", {
      operation: "completed control",
    });
    const savedResult = await journal.recordResult(savedScope, "saved-control-effect", "completed");
    const views = openSessionViewStore({ stateDirectory, workspaceDirectory });
    expect(
      views.saveSessionView({
        identity,
        clientId,
        submissionId: savedScope.submissionId,
        profileId,
        sequence: savedAdmission.sequence,
        status: "completed",
        text: "Saved terminal response",
        journal: savedResult.submission,
      }),
    ).toBe("saved");
    expect(savedIntent.submission.recovery).toBe("outcome-unknown");

    const otherScope = { identity: otherIdentity, clientId, submissionId: "other-profile-only" };
    await journal.admit({ scope: otherScope, payload: { message: "other profile input" } });
    await journal.admit({
      scope: {
        identity: boundedIdentity,
        clientId,
        submissionId: "older-unchecked-interruption",
      },
      payload: { message: "older interrupted input" },
    });
    for (let index = 0; index < 64; index++) {
      const submissionId = `saved-cap-${index.toString().padStart(2, "0")}`;
      const saved = await journal.admit({
        scope: { identity: boundedIdentity, clientId, submissionId },
        payload: { message: "saved terminal control" },
      });
      if (index === 0 || index === 63) {
        await journal.conversation.appendRecord({
          identity: boundedIdentity,
          clientId,
          submissionId,
          profileId: boundedProfileId,
          recordId: "display-assistant",
          kind: "assistant-message",
          content: {
            text: index === 63 ? "visible original reply ".repeat(300) : "outside visible window",
          },
          provider: { providerId: "responses", accountBindingId: "original-display-account" },
        });
      }
      expect(
        views.saveSessionView({
          identity: boundedIdentity,
          clientId,
          submissionId,
          profileId: boundedProfileId,
          sequence: saved.sequence,
          status: "provider-failed",
          journal: saved.submission,
        }),
      ).toBe("saved");
    }
    seededLastSequence = await journal.lastSequence();
  } finally {
    await journal.close();
  }

  let providerCalls = 0;
  let releaseProvider!: (value: Response) => void;
  let providerStarted!: () => void;
  const pendingProviderResponse = new Promise<Response>((resolveResponse) => {
    releaseProvider = resolveResponse;
  });
  const providerRequestStarted = new Promise<void>((resolveStarted) => {
    providerStarted = resolveStarted;
  });
  const provider = createProvider(
    "responses",
    async (input, init) => {
      providerCalls++;
      captureRequest(input, init);
      providerStarted();
      return pendingProviderResponse;
    },
    {},
  );
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let controlClient: PrivateLocalConnection | undefined;
  let notifications: ReturnType<typeof notificationReader> | undefined;
  let liveSubmission: Promise<Uint8Array> | undefined;
  let liveCompleted = false;
  let finalJournalSequence: string | undefined;

  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    controlClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    notifications = notificationReader(client);

    const boundedSnapshot = object(
      result(await rpc(client, "client.profile.select", { profileId: boundedProfileId })),
    );
    const boundedTranscript = transcript(boundedSnapshot).map(object);
    expect(boundedTranscript.some((entry) => entry["content"] === "outside visible window")).toBe(
      false,
    );
    await rpc(client, "client.profile.select", { profileId: otherProfileId });
    const boundedReopened = object(
      result(await rpc(client, "client.profile.select", { profileId: boundedProfileId })),
    );
    expect(transcript(boundedReopened)).toContainEqual(
      expect.objectContaining({
        id: "assistant-saved-cap-63",
        content: "visible original reply ".repeat(300),
      }),
    );
    expect(boundedTranscript).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "journal-recovery-limit",
          title: "recovery limit",
          content: expect.stringContaining("latest 64 journal submissions"),
        }),
        expect.objectContaining({
          id: "assistant-saved-cap-63",
          status: "failed",
          content: "visible original reply ".repeat(300),
        }),
      ]),
    );
    expect(boundedTranscript.map((entry) => entry["id"])).not.toContain(
      recoveryTranscriptId("older-unchecked-interruption"),
    );

    const targetSnapshot = object(
      result(await rpc(client, "client.profile.select", { profileId })),
    );
    const recovered = transcript(targetSnapshot).map(object);
    expect(recovered).toEqual(
      expect.arrayContaining([
        {
          id: recoveryTranscriptId("interrupted-before-effect"),
          kind: "assistant",
          status: "failed",
          title: "interrupted work",
          content:
            "No terminal view was saved for this submission. Its final result is unknown; external effects may already have occurred. No automatic replay was attempted.",
        },
        {
          id: recoveryTranscriptId("interrupted-unknown-effect"),
          kind: "assistant",
          status: "failed",
          title: "interrupted work",
          content:
            "No terminal view was saved for this submission. Its final result is unknown; external effects may already have occurred. No automatic replay was attempted.",
        },
        {
          id: "assistant-saved-terminal-view",
          kind: "assistant",
          status: "completed",
          title: "assistant",
          content: "Saved terminal response",
        },
      ]),
    );
    expect(
      recovered.filter((entry) => entry["id"] === "assistant-saved-terminal-view"),
    ).toHaveLength(1);
    expect(JSON.stringify(targetSnapshot)).not.toContain("private pending input");
    expect(JSON.stringify(targetSnapshot)).not.toContain("private replacement payload");
    // The unrecorded call shows as an unknown-outcome tool row, never replayed; its payload stays private.
    expect(recovered).toContainEqual(
      expect.objectContaining({
        kind: "tool",
        status: "unknown",
        title: "private-file-effect",
        content: "Tool result · outcome unknown",
      }),
    );
    expect(JSON.stringify(targetSnapshot)).not.toContain("interrupted-before-effect");
    expect(targetSnapshot).not.toHaveProperty("pendingApproval");
    expect(providerCalls).toBe(0);
    expect(readFileSync(originalFile, "utf8")).toBe(originalBytes);

    const staleApproval = {
      approvalId: "approval-from-previous-runtime",
      approvalBinding: "binding-from-previous-runtime",
      operation: "replace",
      principal: { kind: "model", provider: "responses", model: "synthetic-model" },
      execution: {
        profileId,
        runId: "previous-run",
        generation: "previous-generation",
        configRevision: "sha256:previous-revision",
      },
      grantId: "previous-grant",
      path: "allowed/notes.txt",
      resourcePath: "allowed/notes.txt",
      expectedRevision: "sha256:previous-file",
      replacementDigest: "sha256:previous-replacement",
      replacement: "must not execute",
    };
    expect(
      await rpc(client, "client.approval.decide", {
        approval: staleApproval,
        decision: "allow-once",
      }),
    ).toMatchObject({ kind: "response", error: { code: -32007 } });
    expect(providerCalls).toBe(0);
    expect(readFileSync(originalFile, "utf8")).toBe(originalBytes);

    const otherSnapshot = object(
      result(await rpc(client, "client.profile.select", { profileId: otherProfileId })),
    );
    expect(transcript(otherSnapshot).map(object)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: recoveryTranscriptId("other-profile-only"),
          title: "interrupted work",
        }),
      ]),
    );
    expect(JSON.stringify(transcript(otherSnapshot))).not.toContain("interrupted-before-effect");

    const selectedAgain = object(
      result(await rpc(client, "client.profile.select", { profileId: liveProfileId })),
    );
    expect(selectedAgain["nextDestination"]).toEqual({
      profileId: liveProfileId,
      status: "configured",
      family: "responses",
      model: "model-responses",
    });
    const liveSubmissionId = "current-live-submission";
    liveSubmission = client.sendFrame(
      encodeRpcRequest("client.session.submit", `submit-${liveSubmissionId}`, {
        sequenceId: liveSubmissionId,
        payload: { text: "A fresh submission" },
        selectionRevision: selectedAgain["selectionRevision"],
      }),
    );
    expect(result(parseRpcEnvelope(await liveSubmission))).toMatchObject({ status: "admitted" });
    await providerRequestStarted;
    const liveSnapshot = object(result(await rpc(controlClient, "client.runtime.open", {})));
    expect(
      transcript(liveSnapshot)
        .map(object)
        .some((entry) => entry["id"] === recoveryTranscriptId(liveSubmissionId)),
    ).toBe(false);
    // A run still live in this runtime is restored on reattach as its own rows (not as interrupted work).
    expect(
      transcript(liveSnapshot)
        .map(object)
        .filter((entry) => JSON.stringify(entry).includes(liveSubmissionId)),
    ).toEqual([
      expect.objectContaining({ kind: "user", status: "completed", content: "A fresh submission" }),
    ]);
    expect(providerCalls).toBe(1);
    expect(readFileSync(originalFile, "utf8")).toBe(originalBytes);

    const terminalNotice = notifications.wait("runtime.session.terminal");
    releaseProvider(response(providerEvents("responses", "final").join("")));
    expect(result(parseRpcEnvelope(await liveSubmission))).toMatchObject({ status: "admitted" });
    expect(object((await terminalNotice).params)).toMatchObject({
      submissionId: liveSubmissionId,
      status: "completed",
    });
    liveCompleted = true;
    expect(providerCalls).toBe(1);
    expect(readFileSync(originalFile, "utf8")).toBe(originalBytes);
  } finally {
    releaseProvider(response(providerEvents("responses", "final").join("")));
    await liveSubmission?.catch(() => undefined);
    await closeRuntime(client, controlClient, notifications, application);
    if (liveCompleted) {
      const reopenedJournal = await openJournal(databasePath);
      try {
        finalJournalSequence = await reopenedJournal.lastSequence();
      } finally {
        await reopenedJournal.close();
      }
    }
    rmSync(temporary, { recursive: true, force: true });
  }
  // Fresh work adds enqueue/start records alongside admission, result, and terminal records.
  expect(finalJournalSequence).toBe((BigInt(seededLastSequence) + 5n).toString());
}, 20_000);
function eventHistoryIdentity(value: unknown): EventHistoryIdentity {
  const fields = object(value);
  const runtimeId = fields["runtimeId"];
  const historyId = fields["historyId"];
  const sessionId = fields["sessionId"];
  if (
    typeof runtimeId !== "string" ||
    typeof historyId !== "string" ||
    typeof sessionId !== "string"
  )
    throw new Error("runtime event omitted its history identity");
  return { runtimeId, historyId, sessionId };
}
it("profile switches preserve admitted work and approval targets", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-switch-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  const file = join(workspaceDirectory, filePath);
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
  writeFileSync(file, before);

  const requests: CapturedRequest[] = [];
  let stopStream: ControlledStream | undefined;
  let releaseStopStream!: () => void;
  const stopStreamCreated = new Promise<void>((resolve) => (releaseStopStream = resolve));
  const heldChunk = providerEvents("responses", "read")[0];
  if (heldChunk === undefined) throw new Error("profile-switch fixture omitted its held chunk");
  const selectedFetcher: typeof fetch = async (input, init) => {
    requests.push(captureRequest(input, init));
    if (requests.length === 1) return response(providerEvents("responses", "edit").join(""));
    if (requests.length === 2) {
      stopStream = holdForStop(heldChunk);
      const signal = init?.signal;
      if (!signal) throw new Error("held profile-switch request omitted its abort signal");
      stopStream.bind(signal);
      releaseStopStream();
      return stopStream.response;
    }
    if (requests.length === 3) return response(providerEvents("messages", "final").join(""));
    throw new Error("provider request limit was exceeded after profile switching");
  };
  const provider = createProvider("responses", selectedFetcher, {
    read: "Read only the permitted project file.",
    edit: "Replace an authorized text file after user approval and revision checking.",
  });
  const providerB = createProvider("messages", selectedFetcher, {});
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let controlClient: PrivateLocalConnection | undefined;
  let notifications: ReturnType<typeof notificationReader> | undefined;
  let controlNotifications: ReturnType<typeof notificationReader> | undefined;
  let approval: ControlObject | undefined;
  let target: ControlObject | undefined;
  const submissions: Promise<Uint8Array>[] = [];
  const submissionId = "profile-switch-admitted-A";
  let releaseJournalRead!: () => void;
  const journalReadGate = new Promise<void>((resolve) => (releaseJournalRead = resolve));
  let signalJournalRead!: () => void;
  const journalReadStarted = new Promise<void>((resolve) => (signalJournalRead = resolve));
  let journalReadHeld = false;
  const originalOpenJournal = journalModule.openJournal;
  const journalSpy = vi.spyOn(journalModule, "openJournal").mockImplementation(async (path) => {
    const journal = await originalOpenJournal(path);
    return {
      ...journal,
      readSubmission: async (scope) => {
        const entry = await journal.readSubmission(scope);
        if (scope.submissionId === submissionId && stopStream?.signalAborted && !journalReadHeld) {
          journalReadHeld = true;
          signalJournalRead();
          await journalReadGate;
        }
        return entry;
      },
    };
  });

  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      additionalProviders: [providerB],
      grants: [{ id: "workspace", directory: "allowed", operations: ["read", "edit"] }],
    });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    controlClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    notifications = notificationReader(client);
    controlNotifications = notificationReader(controlClient);

    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    const profileA = object(opened["profile"]);
    const profileAId = profileA["id"];
    if (typeof profileAId !== "string") throw new Error("initial profile identity was missing");
    const created = object(
      result(await rpc(controlClient, "client.profile.create", { displayName: "Profile B" })),
    );
    const createdResult = object(created["result"]);
    const profileB = object(createdResult["profile"]);
    const profileBId = profileB["id"];
    if (createdResult["status"] !== "created" || typeof profileBId !== "string")
      throw new Error("runtime did not create profile B");
    expect(
      await rpc(controlClient, "client.profile.authReferences.select", {
        profileId: profileBId,
        credentialReference: providerB.credentialReference,
        modelReference: providerB.modelReference,
      }),
    ).toMatchObject({
      kind: "response",
      result: {
        nextDestination: {
          profileId: profileBId,
          status: "configured",
          family: "messages",
          model: "model-messages",
        },
      },
    });
    expect(
      result(await rpc(controlClient, "client.profile.save", { profileId: profileBId })),
    ).toMatchObject({ result: { status: "saved" } });

    const admissionSnapshot = object(result(await rpc(client, "client.runtime.open", {})));
    const acceptedPromise = waitForAdmittedTarget(notifications, submissionId);
    const submit = client.sendFrame(
      encodeRpcRequest("client.session.submit", `${submissionId}-rpc`, {
        sequenceId: submissionId,
        payload: { text: "Update the selected file." },
        selectionRevision: admissionSnapshot["selectionRevision"],
      }),
    );
    submissions.push(submit);
    expect(result(parseRpcEnvelope(await submit))).toMatchObject({ status: "admitted" });
    target = await acceptedPromise;
    const targetIdentity = eventHistoryIdentity(target["identity"]);
    const admittedExecutionA = object(target["execution"]);
    expect(admittedExecutionA["profileId"]).toBe(profileAId);

    approval = object((await notifications.wait("runtime.approval.pending")).params);
    expect(approval).toMatchObject({
      path: filePath,
      expectedRevision: `sha256:${createHash("sha256").update(before).digest("hex")}`,
      replacementDigest: `sha256:${createHash("sha256").update(after).digest("hex")}`,
      replacement: after,
      preview: { added: 1, removed: 1, truncated: false },
      execution: admittedExecutionA,
    });
    const openedWhileAActive = object(result(await rpc(controlClient, "client.runtime.open", {})));
    expect(object(openedWhileAActive["profile"])["id"]).toBe(profileAId);
    expect(openedWhileAActive["activeStop"]).toEqual({ ...target, status: "active" });
    expect(openedWhileAActive["pendingApproval"]).toEqual(approval);
    const projectionBeforeSwitchBack = sessionProjection(openedWhileAActive);
    const cursorBeforeSwitchBack = projectionBeforeSwitchBack["cursor"];
    if (typeof cursorBeforeSwitchBack !== "string")
      throw new Error("runtime snapshot omitted the admitted cursor");

    const selectedB = object(
      result(await rpc(client, "client.profile.select", { profileId: profileBId })),
    );
    expect(object(selectedB["profile"])).toMatchObject({ id: profileBId, label: "Profile B" });
    expect(selectedB["activeStop"]).toEqual({ ...target, status: "active" });
    expect(selectedB["pendingApproval"]).toEqual(approval);
    const executionB = executionOf(selectedB);
    expect(executionB["profileId"]).toBe(profileBId);

    // The second window joins B too, so its capacity check queues in B rather than in A.
    const controlSelection = object(
      result(await rpc(controlClient, "client.profile.select", { profileId: profileBId })),
    );
    const queued = object(
      result(
        await rpc(controlClient, "client.session.submit", {
          sequenceId: "profile-switch-capacity-check",
          payload: { text: "Do not start while A owns the slot." },
          selectionRevision: controlSelection["selectionRevision"],
        }),
      ),
    );
    expect(queued["status"]).toBe("admitted");
    const queueSnapshot = object(result(await rpc(controlClient, "client.queue.snapshot", {})));
    const queuedRows = queueSnapshot["rows"];
    if (!Array.isArray(queuedRows)) throw new Error("queue snapshot missing");
    const queuedRow = queuedRows
      .map(object)
      .find((entry) => object(entry["scope"])["submissionId"] === "profile-switch-capacity-check");
    if (!queuedRow) throw new Error("queued admission missing");
    expect(queuedRow["state"]).toBe("queued");
    result(
      await rpc(controlClient, "client.queue.remove", {
        scope: queuedRow["scope"],
        expectedVersion: queuedRow["version"],
      }),
    );
    expect(requests).toHaveLength(1);

    expect(
      await rpc(controlClient, "client.approval.decide", {
        approval: { ...approval, replacementDigest: "sha256:wrong-target" },
        decision: "allow-once",
      }),
    ).toMatchObject({ kind: "response", error: { code: -32007 } });
    expect(
      object(result(await rpc(controlClient, "client.runtime.open", {})))["pendingApproval"],
    ).toEqual(approval);
    expect(
      await rpc(controlClient, "client.approval.decide", { approval, decision: "allow-once" }),
    ).toMatchObject({ kind: "response", result: { decision: "allow-once" } });

    await stopStreamCreated;
    await stopStream?.ready;
    if (!stopStream) throw new Error("profile-switch provider stream was not created");
    expect(readFileSync(file, "utf8")).toBe(after);
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.url).toBe("https://api.openai.com/v1/responses");
      expect(request.headers.get("authorization")).toBe("Bearer synthetic-key-responses");
      expect(request.headers.get("x-api-key")).toBe(null);
      expect(request.body["model"]).toBe("model-responses");
    }
    // The window that selected B shows B's active work.
    const activeSnapshotB = object(result(await rpc(client, "client.runtime.open", {})));
    expect(object(activeSnapshotB["profile"])["id"]).toBe(profileBId);
    expect(activeSnapshotB["activeStop"]).toEqual({ ...target, status: "active" });
    expect(activeSnapshotB).not.toHaveProperty("pendingApproval");

    controlNotifications.close();
    controlNotifications = notificationReader(controlClient);
    const stopState = controlNotifications.wait("runtime.session.stop.state");
    expect(result(await rpc(controlClient, "client.session.stop", target))).toEqual({
      status: "pending",
      ...target,
    });
    await stopStream.aborted;
    expect(stopStream.signalAborted).toBe(true);
    stopStream.finishAbort();

    await journalReadStarted;
    const selectedAWhilePersisting = object(
      result(await rpc(client, "client.profile.select", { profileId: profileAId })),
    );
    expect(object(selectedAWhilePersisting["profile"])["id"]).toBe(profileAId);
    expect(selectedAWhilePersisting).not.toHaveProperty("activeStop");
    const projectionAWhilePersisting = sessionProjection(selectedAWhilePersisting);
    // The stopped edit's closing tool event follows the terminal event.
    expect(projectionAWhilePersisting["cursor"]).toBe(
      (BigInt(cursorBeforeSwitchBack) + 2n).toString(),
    );
    expect(projectionAWhilePersisting["identity"]).toMatchObject(targetIdentity);
    const stateAWhilePersisting = object(projectionAWhilePersisting["state"]);
    const projectedSubmissions = stateAWhilePersisting["submissions"];
    if (!Array.isArray(projectedSubmissions))
      throw new Error("reselected active profile omitted submission projection");
    const retainedA = projectedSubmissions
      .map(object)
      .find((submission) => submission["submissionId"] === submissionId);
    if (!retainedA) throw new Error("reselected active profile lost admitted A");
    expect(retainedA["disposition"]).toBe("started");
    expect(retainedA["terminal"]).toBe(null);
    const retainedExecution = object(retainedA["execution"]);
    for (const key of ["profileId", "runId", "generation", "configRevision"]) {
      expect(retainedExecution[key]).toBe(admittedExecutionA[key]);
    }
    const selectedBAgain = object(
      result(await rpc(client, "client.profile.select", { profileId: profileBId })),
    );
    expect(object(selectedBAgain["profile"])["id"]).toBe(profileBId);
    expect(selectedBAgain).not.toHaveProperty("activeStop");
    releaseJournalRead();

    expect(result(parseRpcEnvelope(await submit))).toMatchObject({ status: "admitted" });
    // No window shows A when it settles, so its terminal is not delivered; A's persisted view and a
    // return to A carry the stopped outcome instead.
    await vi.waitFor(() => {
      const settled = openSessionViewStore({ stateDirectory, workspaceDirectory })
        .loadSessionView(targetIdentity)
        .find((view) => view.submissionId === submissionId);
      expect(settled).toMatchObject({
        identity: targetIdentity,
        submissionId,
        profileId: profileAId,
        status: "stopped",
      });
    });
    const returnedToA = object(
      result(await rpc(client, "client.profile.select", { profileId: profileAId })),
    );
    expect(object(returnedToA["profile"])["id"]).toBe(profileAId);
    expect(returnedToA).not.toHaveProperty("activeStop");
    expect(sessionProjection(returnedToA)["identity"]).toMatchObject(targetIdentity);
    expect(transcript(returnedToA)).toContainEqual(
      expect.objectContaining({
        status: "cancelled",
        content: progress,
      }),
    );
    result(await rpc(client, "client.profile.select", { profileId: profileBId }));
    expect((await stopState).params).toMatchObject({
      snapshot: { activeStop: { ...target, status: "stopping" } },
    });

    const stillSelectedB = object(result(await rpc(controlClient, "client.runtime.open", {})));
    expect(object(stillSelectedB["profile"])["id"]).toBe(profileBId);
    expect(transcript(stillSelectedB)).not.toContainEqual(
      expect.objectContaining({ id: `assistant-${submissionId}` }),
    );
    const persistedA = openSessionViewStore({ stateDirectory, workspaceDirectory })
      .loadSessionView(targetIdentity)
      .find((view) => view.submissionId === submissionId);
    expect(persistedA?.profileId).toBe(profileAId);
    expect(persistedA?.status).toBe("stopped");
    expect(persistedA?.effects.some((effect) => effect.outcome === "completed")).toBe(true);

    result(await rpc(controlClient, "client.queue.continue", {}));
    controlNotifications.close();
    controlNotifications = notificationReader(controlClient);
    const bId = "profile-switch-admitted-B";
    const bTerminalPromise = controlNotifications.wait("runtime.session.terminal");
    const bAcceptedPromise = waitForAdmittedTarget(controlNotifications, bId);
    const bSubmit = controlClient.sendFrame(
      encodeRpcRequest("client.session.submit", `${bId}-rpc`, {
        sequenceId: bId,
        payload: { text: "Submit under the selected profile after A settles." },
        selectionRevision: stillSelectedB["selectionRevision"],
      }),
    );
    submissions.push(bSubmit);
    expect(result(parseRpcEnvelope(await bSubmit))).toMatchObject({ status: "admitted" });
    const bTarget = await bAcceptedPromise;
    expect(object(bTarget["execution"])["profileId"]).toBe(profileBId);
    const [bResponse, bTerminal] = await Promise.all([bSubmit, bTerminalPromise]);
    expect(result(parseRpcEnvelope(bResponse))).toMatchObject({ status: "admitted" });
    expect(bTerminal.params).toMatchObject({
      identity: bTarget["identity"],
      submissionId: bId,
      execution: bTarget["execution"],
      status: "completed",
    });
    expect(requests).toHaveLength(3);
    expect(requests[2]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(requests[2]?.headers.get("x-api-key")).toBe("synthetic-key-messages");
    expect(requests[2]?.headers.get("authorization")).toBe(null);
    expect(requests[2]?.body["model"]).toBe("model-messages");
    const afterB = object(result(await rpc(controlClient, "client.runtime.open", {})));
    expect(object(afterB["profile"])["id"]).toBe(profileBId);
    expect(transcript(afterB)).toContainEqual(
      expect.objectContaining({ status: "completed", content: finalText }),
    );
  } finally {
    releaseJournalRead();
    stopStream?.finishAbort();
    if (target && controlClient) {
      await rpc(controlClient, "client.session.stop", target).catch(() => undefined);
    }
    if (approval && controlClient) {
      await rpc(controlClient, "client.approval.decide", { approval, decision: "deny" }).catch(
        () => undefined,
      );
    }
    await Promise.all(
      submissions.map((submission) =>
        Promise.race([
          submission.then(
            () => undefined,
            () => undefined,
          ),
          new Promise<void>((resolve) => setTimeout(resolve, 4_000)),
        ]),
      ),
    );
    notifications?.close();
    controlNotifications?.close();
    await Promise.all([
      client?.close().catch(() => undefined) ?? Promise.resolve(),
      controlClient?.close().catch(() => undefined) ?? Promise.resolve(),
    ]);
    if (application) {
      await application.waitForActiveDispatches();
      await application.close();
    }
    journalSpy.mockRestore();
    rmSync(temporary, { recursive: true, force: true });
  }
}, 15_000);

it("two clients submit in committed order without overlapping foreground turns", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-queue-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  let markFirst!: () => void;
  let markSecond!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const secondGate = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  const firstStarted = new Promise<void>((resolve) => {
    markFirst = resolve;
  });
  const secondStarted = new Promise<void>((resolve) => {
    markSecond = resolve;
  });
  const requests: CapturedRequest[] = [];
  let active = 0;
  let maximumActive = 0;
  const queueFetcher: typeof fetch = async (input, init) => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    requests.push(captureRequest(input, init));
    const ordinal = requests.length;
    try {
      if (ordinal === 1) {
        markFirst();
        await firstGate;
      }
      if (ordinal === 2) {
        markSecond();
        await secondGate;
      }
      return response(providerEvents("messages", "final").join(""));
    } finally {
      active--;
    }
  };
  let application: PrivateRuntimeApplication | undefined;
  let first: PrivateLocalConnection | undefined;
  let second: PrivateLocalConnection | undefined;
  let notices: ReturnType<typeof notificationReader> | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: createProvider("messages", queueFetcher, {}),
    });
    first = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
      clientInstanceId: "queue-first-client",
    });
    second = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
      clientInstanceId: "queue-second-client",
    });
    notices = notificationReader(first);
    const opened = object(result(await rpc(first, "client.runtime.open", {})));
    const attached = object(result(await rpc(second, "client.runtime.open", {})));
    const a = object(
      result(
        await rpc(first, "client.session.submit", {
          sequenceId: "queue-first",
          payload: { text: "First queued request" },
          selectionRevision: opened["selectionRevision"],
        }),
      ),
    );
    await waitForBarrier(firstStarted, "first foreground dispatch");
    const b = object(
      result(
        await rpc(second, "client.session.submit", {
          sequenceId: "queue-second",
          payload: { text: "Second queued request" },
          selectionRevision: attached["selectionRevision"],
        }),
      ),
    );
    const c = object(
      result(
        await rpc(first, "client.session.submit", {
          sequenceId: "queue-third",
          payload: { text: "Later queued request" },
          selectionRevision: opened["selectionRevision"],
        }),
      ),
    );
    expect(a["status"]).toBe("admitted");
    expect(b["status"]).toBe("admitted");
    expect(c["status"]).toBe("admitted");
    const sequences = [a, b, c].map((receipt) => {
      const sequence = object(receipt["receipt"])["admissionSequence"];
      if (typeof sequence !== "string") throw new Error("admission sequence missing");
      return BigInt(sequence);
    });
    const [firstSequence, secondSequence, thirdSequence] = sequences;
    if (firstSequence === undefined || secondSequence === undefined || thirdSequence === undefined)
      throw new Error("queue receipts missing");
    expect(firstSequence).toBeLessThan(secondSequence);
    expect(secondSequence).toBeLessThan(thirdSequence);
    expect(requests).toHaveLength(1);
    releaseFirst();
    await waitForBarrier(secondStarted, "second foreground dispatch");
    expect(requests).toHaveLength(2);
    const causalInput = JSON.stringify(requests[1]?.body["messages"]);
    expect(causalInput).toContain("First queued request");
    expect(causalInput).toContain(finalText);
    expect(causalInput).toContain("Second queued request");
    expect(causalInput).not.toContain("Later queued request");
    releaseSecond();
    for (;;) {
      const terminal = object((await notices.wait("runtime.session.terminal")).params);
      expect(terminal["status"]).toBe("completed");
      if (terminal["submissionId"] === "queue-third") break;
    }
    expect(requests).toHaveLength(3);
    expect(maximumActive).toBe(1);
  } finally {
    releaseFirst();
    releaseSecond();
    notices?.close();
    await first?.close();
    await second?.close();
    await closeRuntimeApplication(application);
    rmSync(temporary, { recursive: true, force: true });
  }
}, 15_000);

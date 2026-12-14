import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { pluginToolFixture, toolSelector } from "../../../helpers/plugin-tools.ts";
import { startAdmitted, notification } from "../../../helpers/service-provider-rpc.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type PluginApproval,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { pluginConsentPreparation } from "../../../../packages/runtime/src/plugins/dispatch-effects.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { PluginEventPublisher } from "../../../../packages/runtime/src/plugins/hooks.ts";
import { PluginEffectLedger } from "../../../../packages/runtime/src/plugins/effects.ts";
import {
  applyGrantCommand,
  type AuthoritySnapshot,
} from "../../../../packages/runtime/src/permissions/grants.ts";
import {
  createGrantService,
  type GrantEnforcement,
} from "../../../../packages/runtime/src/service/grants.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { resolvePluginCustomization } from "../../../../packages/runtime/src/profiles/customization.ts";
import { selectPluginTools } from "../../../../packages/runtime/src/plugins/tools.ts";
import { DEFAULT_TOOL_DEADLINES } from "../../../../packages/runtime/src/plugins/tool-deadlines.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { runAdmittedMessagesFileLoop } from "../../../../packages/runtime/src/agent/messages-file-turn.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";

it.each(["revoke", "foreign-grant"] as const)(
  "admitted model tools require per-tool consent, persist Always across restart and fence %s with separate nested effects",
  async (fence) => {
    const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-tool-consent-")));
    const stateDirectory = join(root, "state");
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory);
    let grants!: GrantEnforcement;
    let request!: Parameters<PluginCommandDispatcher["bindToolConsent"]>[1];
    const mode = {
      protocol: { major: 1 as const, minor: 1 as const },
      features: ["contribution.registry.v1" as const],
      interactions: [],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
    };
    const options = {
      stateDirectory,
      workspaceDirectory,
      pluginRoute: {
        dispatcher: new PluginCommandDispatcher(
          new ContributionRegistry("consent", mode),
          new PluginGenerationRegistry(),
        ),
        events: new PluginEventPublisher(),
        authenticateAttachment: () => false,
        permissions: () => [],
        bindConsent(g: GrantEnforcement, r: typeof request) {
          grants = g;
          request = r;
        },
      },
    };
    let app = await startPrivateRuntimeApplication(options);
    let client = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    let peer = createRemoteProfilePeer(client);
    const opened = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest("client.runtime.open", "open", {})),
    );
    if (opened.kind !== "response" || "error" in opened) throw new Error("runtime open failed");
    const profileId = ((opened.result as ControlObject)["profile"] as ControlObject)[
      "id"
    ] as string;
    let database = new DatabaseSync(join(stateDirectory, "journal.sqlite"), { readOnly: true });
    let nestedEffects = 0;
    let networkEffects = 0;
    let afterNetworkDispatch: (() => Promise<void>) | undefined;
    const ledger = new PluginEffectLedger(
      {
        prepare: (effect, context, epoch) =>
          pluginConsentPreparation(grants, request)(effect, context, epoch),
        current(occurrence) {
          const snapshot = applyGrantCommand(database, {
            kind: "read",
            profileId: occurrence.instance.profileId,
          }) as AuthoritySnapshot;
          return { epoch: snapshot.epoch, allowed: true };
        },
      },
      {
        "state.read": {
          capMs: 10000,
          async prepare() {
            return {
              async dispatch() {
                nestedEffects++;
                return { value: null };
              },
              release() {},
            };
          },
        },
        "network.request": {
          capMs: 10000,
          async prepare() {
            return {
              async dispatch() {
                networkEffects++;
                await afterNetworkDispatch?.();
                return { status: 200, body: "delivered" };
              },
              release() {},
            };
          },
        },
      },
    );
    const fixture = await pluginToolFixture(
      profileId,
      ledger,
      "runtime",
      false,
      "messages",
      "inherit-profile",
    );
    fixture.dispatcher.bindToolConsent(grants, request);
    const journal = await openJournal(join(fixture.root, "admission.sqlite"));
    const { scope } = fixture;
    const identity = {
      runtimeId: scope.runtimeId,
      historyId: scope.historyId,
      sessionId: scope.sessionId,
    };
    const execution = {
      profileId,
      configRevision: scope.configRevision,
      generation: scope.generation,
      runId: scope.runId,
    };
    const profiles = new ProfileDraftCatalog({
      profiles: new Map([
        [
          profileId,
          {
            status: "available",
            definition: {
              id: profileId,
              displayName: "Profile",
              revision: "saved",
              sections: {
                pluginConfiguration: {
                  local: { hostSelections: { loop: { kind: "core" }, tools: [toolSelector] } },
                },
              },
            },
          },
        ],
      ]),
      schemas: {
        authReferences: { kind: "object", fields: {} },
        appearance: { kind: "object", fields: {} },
        permissionRequests: { kind: "object", fields: {} },
        pluginConfiguration: { kind: "namespaces" },
      },
      builtin: {
        revision: "builtin",
        sections: {
          authReferences: {},
          appearance: {},
          permissionRequests: {},
          pluginConfiguration: {},
        },
      },
      bindings: { credential: new Set(), model: new Set() },
    });
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: join(fixture.root, "workspace"),
      profiles,
      journal,
      generations: fixture.generations,
      policy: { grants: [] },
      owner: {
        requestEdit: async () => undefined,
        requestWrite: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      captureCustomization: (snapshot) =>
        resolvePluginCustomization(
          snapshot.profile,
          fixture.dispatcher.discover({ profileId: profileId }),
        ),
    });
    const submit = createClientSubmitHandler({
      runtime,
      trusted: { identity, execution, clientId: "client" },
    });
    const calls = vi.spyOn(fixture.host, "invoke");
    const invocations = vi.spyOn(fixture.dispatcher, "invokeTool");
    let serial = 0;
    const notices: PluginApproval[] = [];
    let notify!: (value: PluginApproval) => void;
    const listen = () =>
      peer.onPluginApproval((value) => {
        notices.push(value);
        notify(value);
      });
    let detach = listen();
    const next = () =>
      new Promise<PluginApproval>((resolve) => {
        notify = resolve;
      });
    const turn = async (nested = false, destination?: string) => {
      const id = `turn-${++serial}`;
      const submitted = await submit(
        encodeRpcRequest("client.session.submit", id, {
          sequenceId: id,
          selectionRevision: issueClientSelectionToken({ identity, execution, clientId: "client" }),
          payload: { text: "Use the selected tool" },
        }),
      );
      if (!submitted.admitted) throw new Error("tool turn not admitted");
      const admitted = await startAdmitted(journal, submitted.admitted);
      const tools = selectPluginTools({
        dispatcher: fixture.dispatcher,
        selectors: admitted.customization?.tools ?? [],
        bindings: admitted.customization?.bindings ?? [],
        scope: { ...scope, ...admitted.execution },
        owner: {
          identity,
          profileId,
          configRevision: admitted.execution.configRevision,
          submissionId: id,
          clientId: "client",
          admittedConfig: {},
          permissionCeiling: ["state.read", "network.request"],
        },
      });
      let round = 0;
      return runAdmittedMessagesFileLoop({
        admitted,
        journal,
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxModelRequests: 2,
        maxOutputTokens: 32,
        mcpTools: tools,
        fetcher: async () => {
          const tool = round++ === 0;
          const events = [
            {
              type: "message_start",
              message: {
                id,
                type: "message",
                role: "assistant",
                model: "synthetic-model",
                content: [],
                usage: { input_tokens: 1, output_tokens: 0 },
              },
            },
            ...(tool
              ? [
                  {
                    type: "content_block_start",
                    index: 0,
                    content_block: {
                      type: "tool_use",
                      id: `call-${id}`,
                      name: tools[0]?.alias,
                      input: {},
                    },
                  },
                  {
                    type: "content_block_delta",
                    index: 0,
                    delta: {
                      type: "input_json_delta",
                      partial_json: JSON.stringify({
                        nested,
                        ...(destination ? { destination } : {}),
                      }),
                    },
                  },
                  { type: "content_block_stop", index: 0 },
                ]
              : [
                  {
                    type: "content_block_start",
                    index: 0,
                    content_block: { type: "text", text: "" },
                  },
                  {
                    type: "content_block_delta",
                    index: 0,
                    delta: { type: "text_delta", text: "Done." },
                  },
                  { type: "content_block_stop", index: 0 },
                ]),
            {
              type: "message_delta",
              delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null },
              usage: { output_tokens: 1 },
            },
            { type: "message_stop" },
          ];
          return new Response(
            events
              .map((value) => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`)
              .join(""),
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      });
    };
    try {
      let notice = next();
      const once = turn();
      const first = await notice;
      expect(first.selector.capability).toBe("tool.invoke");
      expect(calls).toHaveBeenCalledTimes(0);
      await peer.decidePluginApproval(first, "allow-once");
      expect((await once).status).toBe("completed");
      expect(calls).toHaveBeenCalledTimes(1);
      notice = next();
      const denied = turn();
      await peer.decidePluginApproval(await notice, "deny");
      expect((await denied).status).toBe("completed");
      expect(calls).toHaveBeenCalledTimes(1);
      notice = next();
      const always = turn();
      const approval = await notice;
      const offers = await peer.getPluginApprovalOffers(approval);
      const all = offers.offers.find((offer) => offer.scope.kind === "all-workspaces");
      if (!all) throw new Error("Always offer missing");
      await peer.decidePluginApproval(approval, "always-all", {
        displayed: offers,
        offerId: all.id,
        highRiskConfirmed: true,
      });
      expect((await always).status).toBe("completed");
      expect(calls).toHaveBeenCalledTimes(2);
      const saved = await peer.listProfileGrants(profileId);
      expect(saved.grants).toHaveLength(1);
      detach();
      await client.close();
      database.close();
      await app.close();
      app = await startPrivateRuntimeApplication(options);
      database = new DatabaseSync(join(stateDirectory, "journal.sqlite"), { readOnly: true });
      client = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      peer = createRemoteProfilePeer(client);
      detach = listen();
      fixture.dispatcher.bindToolConsent(grants, request);
      expect((await peer.listProfileGrants(profileId)).grants).toEqual(saved.grants);
      expect((await turn()).status).toBe("completed");
      expect(calls).toHaveBeenCalledTimes(3);
      expect(notices).toHaveLength(3);
      notice = next();
      const nested = turn(true);
      const separate = await notice;
      expect(separate.selector.capability).toBe("state.read");
      expect(nestedEffects).toBe(0);
      await peer.decidePluginApproval(separate, "allow-once");
      await nested;
      expect(nestedEffects).toBe(1);
      expect(calls).toHaveBeenCalledTimes(4);
      notice = next();
      const destinationCall = turn(true, "alerts");
      const destinationConsent = await Promise.race([
        notice,
        destinationCall.then((result) => {
          throw new Error(`Destination call ended before consent: ${JSON.stringify(result)}`);
        }),
      ]);
      expect(destinationConsent.selector.capability).toBe("network.request");
      expect(destinationConsent.selector.destinationId).toBe("alerts");
      expect(networkEffects).toBe(0);
      const destinationOffers = await peer.getPluginApprovalOffers(destinationConsent);
      await peer.decidePluginApproval(destinationConsent, "always-workspace", {
        displayed: destinationOffers,
        offerId: destinationOffers.defaultOfferId,
        highRiskConfirmed: false,
      });
      await destinationCall;
      expect(await invocations.mock.results.at(-1)?.value).toMatchObject({ status: "completed" });
      expect(networkEffects).toBe(1);
      const checkForeignGrantGap = async () => {
        notice = next();
        const foreignGapCall = turn(true, "foreign-gap");
        const ownedConsent = await notice;
        expect(ownedConsent.selector.destinationId).toBe("foreign-gap");
        const beforeForeign = await peer.listProfileGrants(profileId);
        const foreignJournal = await openJournal(join(stateDirectory, "journal.sqlite"));
        try {
          const foreignGrants = createGrantService({
            store: foreignJournal.grants,
            workspaceId: workspaceDirectory,
            notify() {},
          });
          const target = {
            approvalId: "foreign-operation",
            execution,
            operationId: "foreign-operation",
            target: { path: "foreign.txt" },
            selectors: [
              {
                family: "file",
                operations: ["read"],
                resource: { kind: "exact", path: "foreign.txt" },
              },
            ] as Parameters<typeof foreignGrants.offers>[0]["selectors"],
          };
          const foreignOffers = await foreignGrants.offers(target);
          await foreignGrants.decide(
            target.approvalId,
            target.target,
            {
              decision: "always-workspace",
              offerId: foreignOffers.defaultOfferId,
              expectedEpoch: foreignOffers.epoch,
              revision: foreignOffers.revision,
              highRiskConfirmed: false,
            },
            () => true,
          );
        } finally {
          await foreignJournal.close();
        }
        const afterForeign = await peer.listProfileGrants(profileId);
        expect(afterForeign.epoch).toBe(beforeForeign.epoch + 1);
        const ownedOffers = await peer.getPluginApprovalOffers(ownedConsent);
        await peer.decidePluginApproval(ownedConsent, "always-workspace", {
          displayed: ownedOffers,
          offerId: ownedOffers.defaultOfferId,
          highRiskConfirmed: false,
        });
        expect((await peer.listProfileGrants(profileId)).epoch).toBe(afterForeign.epoch + 1);
        expect((await foreignGapCall).status).toBe("reconciliation-required");
        expect(await invocations.mock.results.at(-1)?.value).toEqual({ status: "unknown" });
        expect(calls).toHaveBeenCalledTimes(6);
        expect(networkEffects).toBe(1);
      };
      if (fence === "foreign-grant") {
        await checkForeignGrantGap();
        return;
      }
      const current = await peer.listProfileGrants(profileId);
      const remembered = current.grants.find(
        (grant) =>
          grant.selector.family === "plugin" && grant.selector.capability === "tool.invoke",
      );
      if (!remembered) throw new Error("remembered tool grant missing");
      await peer.revokeProfileGrant(current, remembered);
      notice = next();
      const revoked = turn();
      await peer.decidePluginApproval(await notice, "deny");
      await revoked;
      expect(calls).toHaveBeenCalledTimes(5);
      expect(nestedEffects).toBe(1);
      const beforeDispatch = await peer.listProfileGrants(profileId);
      const destinationGrant = beforeDispatch.grants.find(
        (grant) =>
          grant.status === "active" &&
          grant.selector.family === "plugin" &&
          grant.selector.capability === "network.request",
      );
      if (!destinationGrant) throw new Error("remembered destination grant missing");
      afterNetworkDispatch = async () => {
        await peer.revokeProfileGrant(beforeDispatch, destinationGrant);
      };
      notice = next();
      const fencedCall = turn(true, "alerts");
      await peer.decidePluginApproval(await notice, "allow-once");
      expect((await fencedCall).status).toBe("reconciliation-required");
      expect(await invocations.mock.results.at(-1)?.value).toEqual({ status: "unknown" });
      expect(calls).toHaveBeenCalledTimes(6);
      expect(networkEffects).toBe(2);
    } finally {
      detach();
      calls.mockRestore();
      invocations.mockRestore();
      await journal.close();
      await fixture.close();
      await client.close();
      database.close();
      await app.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
  20000,
);

it.each(["core", "fallback", "provider", "stale-core", "reselect", "inherited-reselect"] as const)(
  "missing customization %s preserves the provider boundary and visible fallback",
  async (selection) => {
    const root = realpathSync(
      mkdtempSync(join(realpathSync(tmpdir()), "sypi-missing-customization-")),
    );
    const stateDirectory = join(root, "state");
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(workspaceDirectory);
    const selector = { origin: "fixture", packageId: "missing", contributionId: "custom" };
    const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
    const staleChoice = { kind: "core", bindingId: "stale-core-binding" };
    expect(
      store.create(
        {
          id: "z-parent",
          displayName: "Z Parent",
          revision: "saved-parent",
          sections: { authReferences: { local: { providerChoice: staleChoice } } },
        },
        [],
      ),
    ).toEqual([]);
    expect(
      store.create(
        {
          id: "profile",
          displayName: "Profile",
          revision: "saved",
          sections: {
            pluginConfiguration: {
              local: {
                hostSelections: {
                  loop:
                    selection === "fallback" ? { kind: "extension", selector } : { kind: "core" },
                  tools: [],
                },
              },
            },
            appearance: {
              local: {
                hostLayout:
                  selection === "fallback"
                    ? [{ slot: "main-replacement", contents: [selector], collapsed: false }]
                    : [],
              },
            },
            authReferences: {
              ...(selection === "inherited-reselect"
                ? {
                    source: {
                      kind: "follow" as const,
                      profileId: "z-parent",
                      section: "authReferences" as const,
                    },
                  }
                : {}),
              local: {
                credentialReference: "credential",
                modelReference: "model",
                ...(["stale-core", "reselect"].includes(selection)
                  ? { providerChoice: staleChoice }
                  : {}),
                ...(selection === "provider"
                  ? { providerChoice: { kind: "extension", selector, bindingId: "account" } }
                  : {}),
              },
            },
          },
        },
        [],
      ),
    ).toEqual([]);
    let providerCalls = 0;
    const app = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "messages",
        label: "Offline",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxOutputTokens: 32,
        fetcher: async () => {
          providerCalls++;
          return new Response("{}", { status: 400 });
        },
      },
    });
    const client = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    const progress: string[] = [];
    const detach = client.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind === "notification" && notice.method === "runtime.session.progress") {
        const text = (notice.params as ControlObject)["text"];
        if (typeof text !== "string") throw new Error("progress text missing");
        progress.push(text);
      }
    });
    try {
      let opened = parseRpcEnvelope(
        await client.sendFrame(
          encodeRpcRequest("client.profile.select", "select", { profileId: "profile" }),
        ),
      );
      if (opened.kind !== "response" || "error" in opened) throw new Error("open failed");
      if (selection === "reselect" || selection === "inherited-reselect") {
        await createRemoteProfilePeer(client).selectProviderBinding(
          "profile",
          "credential",
          "model",
        );
      }
      opened = parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest("client.runtime.open", "refresh", {})),
      );
      if (opened.kind !== "response" || "error" in opened) throw new Error("refresh failed");
      const refused = selection === "provider" || selection === "stale-core";
      const terminal = refused ? undefined : notification(client, "runtime.session.terminal");
      const submitted = parseRpcEnvelope(
        await client.sendFrame(
          encodeRpcRequest("client.session.submit", "submit", {
            sequenceId: "submit",
            selectionRevision: (opened.result as ControlObject)["selectionRevision"],
            payload: { text: "Use selected configuration" },
          }),
        ),
      );
      await terminal;
      expect("error" in submitted).toBe(refused);
      expect("error" in submitted ? submitted.error.code : undefined).toBe(
        refused ? -32012 : undefined,
      );
      expect(providerCalls).toBe(refused ? 0 : 1);
      const persisted = new DatabaseSync(join(stateDirectory, "journal.sqlite"), {
        readOnly: true,
      });
      try {
        expect(
          persisted.prepare("SELECT count(*) AS count FROM journal_submissions").get()?.["count"],
        ).toBe(refused ? 0 : 1);
      } finally {
        persisted.close();
      }
      expect(
        progress.join("").includes("[SyPi warning] Selected loop missing/custom is unavailable"),
      ).toBe(selection === "fallback");
      expect(progress.join("").includes("Selected layout missing/custom is unavailable")).toBe(
        selection === "fallback",
      );
    } finally {
      detach();
      await client.close();
      await app.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.each([
  ["the default budget", DEFAULT_TOOL_DEADLINES, 60_000],
  [
    "a per-tool setting",
    { ...DEFAULT_TOOL_DEADLINES, packages: { route: { tools: { inspect: 90_000 } } } },
    90_000,
  ],
] as const)(
  "application submit delivers the permitted peer result into the next provider request with %s",
  async (_label, deadlines, budget) => {
    const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-app-tool-")));
    const stateDirectory = join(root, "state");
    mkdirSync(stateDirectory, { mode: 0o700 });
    const runtimeId = `private-${createHash("sha256").update(stateDirectory).digest("hex").slice(0, 32)}`;
    const fixture = await pluginToolFixture("profile", undefined, runtimeId);
    const workspaceDirectory = join(fixture.root, "workspace");
    const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
    expect(
      store.create(
        {
          id: "profile",
          displayName: "Profile",
          revision: "saved",
          sections: {
            authReferences: {
              local: { credentialReference: "credential", modelReference: "model" },
            },
            pluginConfiguration: {
              local: { hostSelections: { loop: { kind: "core" }, tools: [toolSelector] } },
            },
          },
        },
        [],
      ),
    ).toEqual([]);
    const requests: ControlObject[] = [];
    const app = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      pluginRoute: {
        dispatcher: fixture.dispatcher,
        events: fixture.events,
        authenticateAttachment: () => false,
        permissions: () => [],
      },
      provider: {
        kind: "messages",
        label: "Offline",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxOutputTokens: 32,
        fetcher: async (_url, init) => {
          if (typeof init?.body !== "string") throw new Error("expected JSON request body");
          const body = JSON.parse(init.body) as ControlObject;
          requests.push(body);
          const tools = body["tools"] as ControlObject[];
          const selected = tools.find((tool) => JSON.stringify(tool).includes("schema-sentinel"));
          if (!selected) throw new Error("selected plugin tool absent");
          const tool = requests.length === 1;
          const events = [
            {
              type: "message_start",
              message: {
                id: "message",
                type: "message",
                role: "assistant",
                model: "synthetic-model",
                content: [],
                usage: { input_tokens: 1, output_tokens: 0 },
              },
            },
            ...(tool
              ? [
                  {
                    type: "content_block_start",
                    index: 0,
                    content_block: {
                      type: "tool_use",
                      id: "plugin-call",
                      name: selected["name"],
                      input: {},
                    },
                  },
                  {
                    type: "content_block_delta",
                    index: 0,
                    delta: { type: "input_json_delta", partial_json: "{}" },
                  },
                  { type: "content_block_stop", index: 0 },
                ]
              : [
                  {
                    type: "content_block_start",
                    index: 0,
                    content_block: { type: "text", text: "" },
                  },
                  {
                    type: "content_block_delta",
                    index: 0,
                    delta: { type: "text_delta", text: "Done." },
                  },
                  { type: "content_block_stop", index: 0 },
                ]),
            {
              type: "message_delta",
              delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null },
              usage: { output_tokens: 1 },
            },
            { type: "message_stop" },
          ];
          return new Response(
            events
              .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
              .join(""),
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      },
    });
    const client = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(client);
    const calls = vi.spyOn(fixture.host, "invoke");
    fixture.dispatcher.setToolDeadlines(deadlines);
    let decide!: (approval: PluginApproval) => void;
    const approval = new Promise<PluginApproval>((resolve) => {
      decide = resolve;
    });
    const detach = peer.onPluginApproval(decide);
    try {
      const opened = parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest("client.runtime.open", "open", {})),
      );
      if (opened.kind !== "response" || "error" in opened) throw new Error("open failed");
      const terminal = notification(client, "runtime.session.terminal");
      const submitted = parseRpcEnvelope(
        await client.sendFrame(
          encodeRpcRequest("client.session.submit", "submit", {
            sequenceId: "submit",
            selectionRevision: (opened.result as ControlObject)["selectionRevision"],
            payload: { text: "Use selected tool" },
          }),
        ),
      );
      expect(submitted).toMatchObject({ result: { status: "admitted" } });
      const requested = await Promise.race([
        approval,
        terminal.then(() => {
          throw new Error(
            `turn ended before consent; requests=${JSON.stringify(requests.map((body) => ({ tools: body["tools"], messages: body["messages"] })))}`,
          );
        }),
      ]);
      await peer.decidePluginApproval(requested, "allow-once");
      expect(await terminal).toMatchObject({ params: { status: "completed" } });
      expect(calls).toHaveBeenCalledTimes(1);
      // The host passes the call's budget as the invocation's deadline.
      expect(calls.mock.calls[0]?.[4]).toBe(budget);
      expect(await calls.mock.results[0]?.value).toEqual({
        status: "completed",
        output: { marker: "executed" },
      });
      expect(requests).toHaveLength(2);
      const messages = requests[1]?.["messages"] as ControlObject[];
      const blocks = messages.flatMap((message) =>
        Array.isArray(message["content"]) ? message["content"] : [],
      ) as ControlObject[];
      const result = blocks.find(
        (block) => block["type"] === "tool_result" && block["tool_use_id"] === "plugin-call",
      );
      expect(result?.["is_error"]).not.toBe(true);
      expect(JSON.parse(result?.["content"] as string)).toEqual({
        status: "completed",
        operation: "plugin-tool",
        value: { marker: "executed" },
        trust: "untrusted",
        provenance: {
          key: {
            ...toolSelector,
            generation: fixture.scope.generation,
          },
          version: { major: 1, minor: 0, patch: 0 },
          registrationId: expect.any(String),
          registrationRevision: expect.any(String),
        },
      });
      // The saved transcript names the plugin tool and carries its arguments and structured result.
      const reopened = parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest("client.runtime.open", "reopen", {})),
      );
      if (reopened.kind !== "response" || "error" in reopened) throw new Error("reopen failed");
      const entry = ((reopened.result as ControlObject)["transcript"] as ControlObject[]).find(
        (item) => item["kind"] === "tool",
      );
      expect(entry).toMatchObject({ tool: "route.inspect", status: "completed", input: "{}" });
      expect(JSON.parse(entry?.["content"] as string)).toEqual({ marker: "executed" });
    } finally {
      detach();
      calls.mockRestore();
      await client.close();
      await app.close();
      await fixture.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

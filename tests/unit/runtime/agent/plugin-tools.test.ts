import { join } from "node:path";
import { expect, it } from "vitest";
import { pluginToolFixture, toolSelector } from "../../../helpers/plugin-tools.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { resolvePluginCustomization } from "../../../../packages/runtime/src/profiles/customization.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { selectPluginTools } from "../../../../packages/runtime/src/plugins/tools.ts";
import { runAdmittedResponsesFileLoop } from "../../../../packages/runtime/src/agent/file-turn-loop.ts";
import { runAdmittedMessagesFileLoop } from "../../../../packages/runtime/src/agent/messages-file-turn.ts";
import { runAdmittedGenerateContentFileLoop } from "../../../../packages/runtime/src/agent/generate-content-file-turn.ts";
import { runAdmittedBedrockConverseFileLoop } from "../../../../packages/runtime/src/agent/bedrock-file-turn.ts";
import { runAdmittedChatCompletionsFileLoop } from "../../../../packages/runtime/src/agent/chat-completions-file-turn-loop.ts";
import { captureSelectedModelTools } from "../../../../packages/runtime/src/agent/file-turn-core.ts";

it.each(["responses", "messages", "generate-content", "bedrock", "chat"] as const)(
  "%s requests contain plugin bytes only for an enabled profile selection",
  async (family) => {
    const fixture = await pluginToolFixture();
    const journal = await openJournal(join(fixture.root, "journal.sqlite"));
    const { dispatcher, scope } = fixture;
    const identity = {
      runtimeId: scope.runtimeId,
      historyId: scope.historyId,
      sessionId: scope.sessionId,
    };
    const execution = {
      profileId: scope.profileId,
      runId: scope.runId,
      generation: scope.generation,
      configRevision: scope.configRevision,
    };
    const profiles = new ProfileDraftCatalog({
      profiles: new Map([
        [
          "profile",
          {
            status: "available",
            definition: { id: "profile", displayName: "Profile", revision: "saved", sections: {} },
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
      policy: { grants: [] },
      owner: {
        requestEdit: async () => undefined,
        requestWrite: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles,
      journal,
      generations: fixture.generations,
      captureCustomization: (snapshot) =>
        resolvePluginCustomization(snapshot.profile, dispatcher.discover({ profileId: "profile" })),
    });
    const submit = createClientSubmitHandler({
      runtime,
      trusted: { identity, execution, clientId: "client" },
    });
    try {
      for (const state of ["selected", "unselected", "disabled", "reenabled"] as const) {
        fixture.setEnabled(state !== "disabled");
        profiles.openDraft("client", "profile");
        profiles.updateDraft("client", "profile", {
          pluginConfiguration: {
            local: {
              hostSelections: {
                loop: { kind: "core" },
                tools: state === "unselected" ? [] : [toolSelector],
              },
            },
          },
        });
        const submitted = await submit(
          encodeRpcRequest("client.session.submit", state, {
            sequenceId: state,
            payload: { text: "Inspect if selected" },
            selectionRevision: issueClientSelectionToken({
              identity,
              execution,
              clientId: "client",
            }),
          }),
        );
        if (!submitted.admitted) throw new Error(`admission failed: ${JSON.stringify(submitted)}`);
        const admitted = await startAdmitted(journal, submitted.admitted);
        const tools = selectPluginTools({
          dispatcher,
          selectors: admitted.customization?.tools ?? [],
          owner: {
            identity,
            profileId: "profile",
            configRevision: admitted.execution.configRevision,
            clientId: "client",
            submissionId: state,
            admittedConfig: {},
            permissionCeiling: [],
          },
          scope: { ...scope, ...admitted.execution },
          bindings: admitted.customization?.bindings ?? [],
        });
        expect(tools).toHaveLength(state === "selected" || state === "reenabled" ? 1 : 0);
        expect(
          selectPluginTools({
            dispatcher,
            selectors: [toolSelector],
            owner: {
              identity,
              profileId: "different-profile",
              configRevision: "config",
              clientId: "client",
              submissionId: state,
              admittedConfig: {},
              permissionCeiling: [],
            },
            scope,
          }),
        ).toEqual([]);
        const bodies: string[] = [];
        const input = {
          admitted,
          journal,
          selection: {
            accountId: "account",
            apiKey: "synthetic-key",
            model: "synthetic-model",
            region: "us-east-1",
          },
          maxModelRequests: 1,
          maxOutputTokens: 32,
          mcpTools: tools,
          fetcher: async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
            if (typeof init?.body !== "string") throw new Error("provider body is not JSON text");
            bodies.push(init.body);
            return new Response("{}", { status: 400 });
          },
        };
        switch (family) {
          case "responses":
            await runAdmittedResponsesFileLoop(input);
            break;
          case "messages":
            await runAdmittedMessagesFileLoop(input);
            break;
          case "generate-content":
            await runAdmittedGenerateContentFileLoop(input);
            break;
          case "bedrock":
            await runAdmittedBedrockConverseFileLoop(input);
            break;
          case "chat":
            await runAdmittedChatCompletionsFileLoop(input);
            break;
        }
        expect(bodies).toHaveLength(1);
        const body = bodies[0];
        if (body === undefined) throw new Error("missing provider request");
        const enabled = state === "selected" || state === "reenabled";
        expect(body.includes("prompt-sentinel")).toBe(enabled);
        expect(body.includes("schema-sentinel")).toBe(enabled);
        expect(body.includes('"route__inspect"')).toBe(enabled);
        expect(captureSelectedModelTools(tools, [], [])).toHaveLength(tools.length);
      }
    } finally {
      await journal.close();
      await fixture.close();
    }
  },
);

it("plugin aliases refuse reserved and duplicate names beside a permitted selection", async () => {
  const fixture = await pluginToolFixture();
  try {
    const tools = selectPluginTools({
      dispatcher: fixture.dispatcher,
      selectors: [toolSelector],
      scope: fixture.scope,
      owner: {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        profileId: "profile",
        configRevision: "config",
        clientId: "client",
        submissionId: "aliases",
        admittedConfig: {},
        permissionCeiling: [],
      },
    });
    expect(captureSelectedModelTools(tools, [], [])).toHaveLength(1);
    expect(() => captureSelectedModelTools(tools, ["route__inspect"], [])).toThrow(
      "plugin tool alias is invalid or duplicated",
    );
    expect(() => captureSelectedModelTools([...tools, ...tools], [], [])).toThrow(
      "plugin tool alias is invalid or duplicated",
    );
  } finally {
    await fixture.close();
  }
});

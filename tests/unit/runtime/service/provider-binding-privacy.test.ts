import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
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
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

const apiKey = 'synthetic-"selected\\key\nvalue';
const escapedKey = JSON.stringify(apiKey).slice(1, -1);
const fields = ["label", "credentialReference", "modelReference"] as const;

function provider(key: string, fetcher: typeof fetch) {
  return {
    label: "Synthetic provider",
    credentialReference: "credential-safe",
    modelReference: "model-safe",
    selection: { accountId: "account-safe", apiKey: key, model: "model-safe" },
    fetcher,
    toolDescriptions: {},
  } satisfies PrivateRuntimeProvider;
}

for (const field of fields) {
  for (const [encoding, reflected] of [
    ["literal", apiKey],
    ["JSON-escaped", escapedKey],
  ] as const) {
    it(`startup refuses ${encoding} credentials in provider ${field} without disclosure`, async () => {
      const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-binding-privacy-"));
      const workspaceDirectory = join(temporary, "workspace");
      mkdirSync(workspaceDirectory, { mode: 0o700 });
      let requests = 0;
      const selected = provider(apiKey, async () => {
        requests++;
        throw new Error("unexpected provider request");
      });
      try {
        // Both the selected provider and a different provider must reject every known key.
        for (const crossProvider of [false, true]) {
          const stateDirectory = join(temporary, crossProvider ? "cross-state" : "own-state");
          const contaminated: PrivateRuntimeProvider = {
            ...selected,
            ...(crossProvider
              ? {
                  credentialReference: "credential-other",
                  modelReference: "model-other",
                  selection: { ...selected.selection, apiKey: "synthetic-other-key" },
                }
              : {}),
            [field]: `reference:${reflected}:suffix`,
          };
          let application: PrivateRuntimeApplication | undefined;
          let failure: unknown;
          try {
            application = await startPrivateRuntimeApplication({
              stateDirectory,
              workspaceDirectory,
              provider: crossProvider ? selected : contaminated,
              additionalProviders: crossProvider ? [contaminated] : [],
            });
          } catch (error) {
            failure = error;
          } finally {
            await application?.close();
          }
          expect(failure).toBeInstanceOf(TypeError);
          expect(String(failure)).toBe(
            "TypeError: private runtime provider metadata must not contain credential bytes",
          );
          expect(String(failure)).not.toContain(apiKey);
          expect(String(failure)).not.toContain(escapedKey);
          expect(existsSync(stateDirectory)).toBe(false);
        }
        expect(requests).toBe(0);
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    });
  }

  it(`startup refuses credentials introduced by JSON publication of provider ${field}`, async () => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-binding-json-"));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    let requests = 0;
    let application: PrivateRuntimeApplication | undefined;
    try {
      const selected = provider("synthetic-\\n-credential", async () => {
        requests++;
        throw new Error("unexpected provider request");
      });
      let failure: unknown;
      try {
        application = await startPrivateRuntimeApplication({
          stateDirectory,
          workspaceDirectory,
          provider: { ...selected, [field]: "synthetic-\n-credential" },
        });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(TypeError);
      expect(String(failure)).toBe(
        "TypeError: private runtime provider metadata must not contain credential bytes",
      );
      expect(String(failure)).not.toContain(selected.selection.apiKey);
      expect(String(failure)).not.toContain(JSON.stringify(selected.selection.apiKey).slice(1, -1));
      expect(existsSync(stateDirectory)).toBe(false);
      expect(requests).toBe(0);
    } finally {
      await application?.close();
      rmSync(temporary, { recursive: true, force: true });
    }
  });
}

it("safe credential prefixes remain unchanged in user binding and profile RPC projections", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-binding-safe-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  let requests = 0;
  const selected = {
    ...provider(apiKey, async () => {
      requests++;
      throw new Error("unexpected provider request");
    }),
    label: 'synthetic-"selected\\other',
    credentialReference: 'credential:synthetic-"selected\\other',
    modelReference: 'model:synthetic-"selected\\other',
  };
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: selected,
    });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(client);
    const bindings = await peer.listProviderBindings();
    expect(bindings).toEqual([
      {
        label: selected.label,
        credentialReference: selected.credentialReference,
        modelReference: selected.modelReference,
        contextLimits: {
          contextWindow: null,
          maxInputTokens: null,
          maxOutputTokens: null,
          source: "model limits unavailable",
        },
        // The displayable destination identifies the model, never its credential.
        family: "responses",
        model: "model-safe",
      },
    ]);
    const opened = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest("client.runtime.open", "binding-privacy-open", {})),
    );
    expect(opened).toMatchObject({ kind: "response" });
    if (opened.kind !== "response" || "error" in opened) throw new Error("runtime open failed");
    const snapshot = opened.result as { profile: { id: string } };
    const draft = await peer.loadDraft(snapshot.profile.id);
    expect(draft.sections.authReferences.values).toEqual({
      credentialReference: selected.credentialReference,
      modelReference: selected.modelReference,
    });
    const published = JSON.stringify({ bindings, draft, opened });
    expect(published).not.toContain(apiKey);
    expect(published).not.toContain(escapedKey);
    expect(published).not.toContain(JSON.stringify(escapedKey).slice(1, -1));
    expect(requests).toBe(0);
  } finally {
    await client?.close();
    await application?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

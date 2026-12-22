import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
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

const transport = (argument: string) => [
  {
    id: "local",
    name: "local",
    enabled: false,
    transport: { kind: "stdio" as const, command: "/usr/bin/example", argv: [argument] },
  },
];
it("trusted profile transfer persists copies without activating bindings", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-transfer-service-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  let effects = 0;
  const provider = {
    label: "Synthetic",
    credentialReference: "same-account",
    modelReference: "same-model",
    selection: {
      accountId: "synthetic-account",
      apiKey: "synthetic-transfer-canary",
      model: "synthetic-model",
    },
    fetcher: async () => {
      effects++;
      throw new Error("unexpected provider effect");
    },
  };
  let application: PrivateRuntimeApplication | undefined;
  const connections: PrivateLocalConnection[] = [];
  let sequence = 0;
  const rpc = async (
    connection: PrivateLocalConnection,
    method: string,
    params: Parameters<typeof encodeRpcRequest>[2],
  ) =>
    parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest(method, `transfer-${++sequence}`, params)),
    );
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    const user = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    connections.push(user);
    const model = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.model,
    });
    const plugin = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.plugin,
    });
    connections.push(model, plugin);
    const peer = createRemoteProfilePeer(user);
    const initial = await peer.openWorkspace();
    const source = initial.runtime.profile.id;
    await peer.setAppearanceTheme(source, "dark");
    await peer.setAppearanceSettings(source, {
      updates: {
        colors: { ink: "#123456" },
        contrast: "high",
        spacing: "compact",
        textDisplay: "ascii",
      },
    });
    await peer.setInstructionsText(source, "Explain changes clearly.");
    await peer.openProfileEditor(source);
    const sidebarGuard = peer.getProfileEditorState(source)?.guard;
    expect(sidebarGuard).toBeTruthy();
    if (!sidebarGuard) throw new Error("profile editor guard unavailable");
    expect(
      await peer.setSidebarLayout(source, sidebarGuard, { version: 1, modules: [] }),
    ).toMatchObject({ result: { status: "updated" } });
    const exported = await peer.exportProfile(source);
    expect(exported.omittedPrivateFields).toEqual(["appearance.sidebar"]);
    expect(exported.document.appearance).not.toHaveProperty("sidebar");
    expect(exported.document.appearance).toMatchObject({
      theme: "dark",
      contrast: "high",
      spacing: "compact",
      textDisplay: "ascii",
    });
    const beforePreview = peer.listProfiles().length;
    const preview = await peer.previewProfileImport(exported.document);
    expect(preview.omittedPrivateFields).toEqual([]);
    expect(preview.warnings).toContain("auth-bindings-unbound");
    expect(peer.listProfiles()).toHaveLength(beforePreview);
    for (const servers of [
      transport(provider.selection.apiKey),
      transport(`prefix-${provider.selection.apiKey}-suffix`),
    ]) {
      await expect(peer.previewProfileImport(exported.document, servers)).rejects.toThrow(
        "invalid portable core profile",
      );
      await expect(
        peer.importProfile(exported.document, "Rejected transport", servers),
      ).rejects.toThrow("invalid portable core profile");
      await peer.openWorkspace();
      expect(peer.listProfiles()).toHaveLength(beforePreview);
    }
    await expect(
      peer.previewProfileImport(exported.document, transport("ordinary-project")),
    ).resolves.toMatchObject({ document: exported.document });
    const profileIdsBeforeRefusals = peer.listProfiles().map((profile) => profile.id);
    for (const invalidName of [
      " ",
      "\t\n",
      "x".repeat(257),
      "invalid\0name",
      "synthetic-transfer-canary",
    ]) {
      await expect(peer.importProfile(exported.document, invalidName)).rejects.toThrow(
        "invalid profile transfer request",
      );
      await peer.openWorkspace();
      expect(peer.listProfiles().map((profile) => profile.id)).toEqual(profileIdsBeforeRefusals);
    }
    const first = await peer.importProfile(
      exported.document,
      "Default",
      transport("ordinary-project"),
    );
    const second = await peer.importProfile(exported.document, "Default");
    expect(new Set([source, first.profile.id, second.profile.id]).size).toBe(3);
    expect((await peer.openWorkspace()).runtime.profile.id).toBe(source);
    expect(peer.hasUnsavedChanges(source)).toBe(true);
    for (const imported of [first, second]) {
      const resolved = await peer.loadDraft(imported.profile.id);
      expect(resolved.profileId).toBe(imported.profile.id);
      const themeSource = resolved.sections.appearance.provenance["/theme"];
      if (!themeSource) throw new Error("expected imported draft theme provenance");
      expect(themeSource.kind).toBe("draft");
      expect(themeSource.profileId).toBe(imported.profile.id);
      expect(typeof themeSource.revision).toBe("string");
      expect(themeSource.revision.length).toBeGreaterThan(0);
      expect(themeSource.revision).not.toBe(imported.profile.revision);
      expect(themeSource.state).toBe("value");
      expect(resolved.sections.instructions.provenance["/text"]).toEqual(themeSource);
      expect(peer.hasUnsavedChanges(imported.profile.id)).toBe(false);
      expect(JSON.stringify(resolved.sections)).not.toContain(`"profileId":"${source}"`);
      expect(resolved.sections.authReferences.values).toEqual({});
      expect(resolved.sections.skills.values).toEqual({ selectedSkillIds: [] });
      expect(resolved.sections.appearance.values["theme"]).toBe("dark");
      expect(peer.getNextDestination(imported.profile.id)).toMatchObject({ status: "unavailable" });
    }
    for (const connection of [model, plugin]) {
      for (const method of [
        "client.profile.export",
        "client.profile.import.preview",
        "client.profile.import",
      ]) {
        const denied = await rpc(connection, method, {});
        expect(denied).toMatchObject({ kind: "response", error: { code: -32001 } });
      }
    }
    const malformed = await rpc(user, "client.profile.import", {
      displayName: "Rejected",
      document: { version: 2, secret: "synthetic-transfer-canary" },
    });
    expect(malformed).toMatchObject({
      kind: "response",
      error: { code: -32602, message: "invalid portable core profile" },
    });
    expect(JSON.stringify(malformed)).not.toContain("synthetic-transfer-canary");
    await peer.setInstructionsText(source, "synthetic-transfer-canary");
    const omitted = await peer.exportProfile(source);
    expect(omitted.document.instructions.text).toBe("");
    expect(omitted.warnings).toContain("unsafe-instructions-omitted");
    expect(exported.document.instructions.text).toBe("Explain changes clearly.");
    await peer.discardDraft(source);
    for (const connection of connections.splice(0)) await connection.close();
    await application.close();
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    const reopened = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    connections.push(reopened);
    const restarted = createRemoteProfilePeer(reopened);
    await restarted.openWorkspace();
    for (const imported of [first, second]) {
      const profile = await restarted.loadDraft(imported.profile.id);
      expect(profile.sections.instructions.values["text"]).toBe("Explain changes clearly.");
      expect(profile.sections.authReferences.values).toEqual({});
    }
    expect(effects).toBe(0);
  } finally {
    for (const connection of connections) await connection.close();
    await application?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}, 15_000);

function findProfilesDirectory(directory: string): string | undefined {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(directory, entry.name);
    if (entry.name === "profiles") return path;
    const nested = findProfilesDirectory(path);
    if (nested) return nested;
  }
  return undefined;
}

it("import persistence failures are reported as uncertain, not refused", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-transfer-uncertain-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  let application: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  let locked: string | undefined;
  try {
    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    const opened = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    connection = opened;
    const rpc = async (method: string, params: Parameters<typeof encodeRpcRequest>[2]) =>
      parseRpcEnvelope(
        await opened.sendFrame(encodeRpcRequest(method, `uncertain-${method}`, params)),
      );
    await rpc("client.runtime.open", {});
    const document = {
      format: "sypi-core-profile",
      version: 1,
      appearance: { theme: "dark" },
      instructions: { text: "Uncertain import" },
      skills: {},
    };
    // Control: a malformed document is refused before any persistence.
    expect(
      await rpc("client.profile.import", { document: { format: "other" }, displayName: "Bad" }),
    ).toMatchObject({
      error: { code: -32602 },
    });
    const profiles = findProfilesDirectory(stateDirectory);
    if (!profiles) throw new Error("profile store directory unavailable");
    locked = profiles;
    chmodSync(profiles, 0o500);
    expect(await rpc("client.profile.import", { document, displayName: "Imported" })).toMatchObject(
      {
        error: { code: -32010 },
      },
    );
  } finally {
    if (locked) chmodSync(locked, 0o700);
    await connection?.close();
    await application?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

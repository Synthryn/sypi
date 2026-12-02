import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  McpSettingsStore,
  parseMcpServerSetting,
  resolveEffectiveMcpSettings,
} from "../../../../packages/runtime/src/mcp/settings.ts";

it("scoped MCP settings stay inert across inheritance and revisions", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-settings-"));
  try {
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    const workspaceIdentity = realpathSync(workspaceDirectory);
    const input = { rootDirectory: join(root, "state"), workspaceDirectory };
    const store = new McpSettingsStore(input);
    const target = { scope: "global" as const, workspaceIdentity, profileId: "profile-a" };
    const server = {
      id: "server-a",
      name: "Local data",
      enabled: true,
      transport: { kind: "stdio" as const, command: "/not-an-executable", argv: [""] },
    };
    expect(store.read().revision).toBe(0);
    expect(store.set(target, 0, server)).toEqual({ status: "updated", revision: 1 });
    const captured = resolveEffectiveMcpSettings(store.read(), workspaceIdentity, "profile-a");
    expect(Object.isFrozen(captured.servers["server-a"]?.definition.transport)).toBe(true);
    expect(store.set({ ...target, scope: "project" }, 1, { ...server, enabled: false })).toEqual({
      status: "updated",
      revision: 2,
    });
    expect(
      resolveEffectiveMcpSettings(store.read(), workspaceIdentity, "profile-a").servers["server-a"],
    ).toMatchObject({ source: "project", definition: { enabled: false } });
    expect(
      store.set({ ...target, scope: "profile" }, 2, {
        ...server,
        transport: { kind: "remote", url: "https://example.invalid/mcp?version=1#data" },
      }),
    ).toEqual({ status: "updated", revision: 3 });
    expect(store.set(target, 0, server)).toEqual({ status: "conflict", revision: 3 });
    expect(new McpSettingsStore(input).read()).toEqual(store.read());
    expect(
      resolveEffectiveMcpSettings(store.read(), workspaceIdentity, "profile-new").servers[
        "server-a"
      ]?.source,
    ).toBe("project");
    expect(
      resolveEffectiveMcpSettings(store.read(), root, "profile-new").servers["server-a"]?.source,
    ).toBe("global");
    expect(captured.servers["server-a"]?.definition.enabled).toBe(true);
    expect(store.clear({ ...target, scope: "profile" }, 3, server.id).revision).toBe(4);
    expect(store.clear({ ...target, scope: "project" }, 4, server.id).revision).toBe(5);
    expect(
      resolveEffectiveMcpSettings(store.read(), workspaceIdentity, "profile-a").servers["server-a"]
        ?.source,
    ).toBe("global");
    for (const { value, message } of [
      { value: { ...server, env: {} }, message: "unsupported MCP settings field" },
      { value: { ...server, grant: true }, message: "unsupported MCP settings field" },
      {
        value: {
          ...server,
          transport: { kind: "remote", url: "https://user:password@example.invalid/" },
        },
        message: "invalid MCP endpoint",
      },
      {
        value: { ...server, transport: { kind: "remote", url: "file:///tmp/mcp" } },
        message: "invalid MCP endpoint",
      },
      {
        value: { ...server, transport: { ...server.transport, headers: {} } },
        message: "unsupported MCP settings field",
      },
      {
        value: { ...server, transport: { ...server.transport, command: "relative" } },
        message: "MCP command must be absolute",
      },
    ]) {
      expect(() => store.set(target, 5, value)).toThrow(message);
    }
    expect(store.read().revision).toBe(5);
    const unicodeProfile = "設定".repeat(80);
    expect(
      store.set({ ...target, scope: "profile", profileId: unicodeProfile }, 5, server).revision,
    ).toBe(6);
    expect(
      resolveEffectiveMcpSettings(store.read(), workspaceIdentity, unicodeProfile).servers[
        server.id
      ]?.source,
    ).toBe("profile");
    expect(
      store.set({ ...target, scope: "profile", profileId: "__proto__" }, 6, server).revision,
    ).toBe(7);
    expect(
      resolveEffectiveMcpSettings(
        new McpSettingsStore(input).read(),
        workspaceIdentity,
        "__proto__",
      ).servers[server.id]?.source,
    ).toBe("profile");
    const path = join(input.rootDirectory, "mcp", "settings.json");
    const validBytes = readFileSync(path);
    writeFileSync(path, "null", { mode: 0o600 });
    expect(() => store.read()).toThrow("MCP settings require an object");
    expect(() => store.set(target, 0, server)).toThrow("MCP settings require an object");
    expect(() => store.clear(target, 0, server.id)).toThrow("MCP settings require an object");
    expect(readFileSync(path, "utf8")).toBe("null");
    writeFileSync(path, validBytes, { mode: 0o600 });
    chmodSync(path, 0o644);
    expect(() => store.read()).toThrow("private state file must be owner-owned regular mode 0600");
    chmodSync(path, 0o600);
    unlinkSync(path);
    symlinkSync(join(root, "missing"), path);
    expect(() => store.set(target, 0, server)).toThrow(/ELOOP:/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("unsupported configured MCP revision leaves the previous inert settings intact", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-revision-setting-"));
  try {
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    const store = new McpSettingsStore({ rootDirectory: join(root, "state"), workspaceDirectory });
    const target = {
      scope: "profile" as const,
      workspaceIdentity: realpathSync(workspaceDirectory),
      profileId: "profile-a",
    };
    const server = {
      id: "selected",
      name: "Configured only",
      enabled: true,
      transport: {
        kind: "stdio" as const,
        command: "/not-an-executable",
        argv: [],
        protocolVersion: "2024-11-05" as const,
      },
    };
    expect(store.set(target, 0, server)).toEqual({ status: "updated", revision: 1 });
    const admitted = store.read();
    expect(() =>
      store.set(target, 1, {
        ...server,
        transport: { ...server.transport, protocolVersion: "unrecognized-era" },
      }),
    ).toThrow(TypeError);
    expect(store.read()).toEqual(admitted);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("private HTTPS destinations require an explicit boolean setting", () => {
  const server = {
    id: "private",
    name: "Intentional private server",
    enabled: true,
    transport: { kind: "remote", url: "https://private.example/mcp", allowPrivateAddresses: true },
  };
  expect(parseMcpServerSetting(server).transport).toEqual(server.transport);
  expect(() =>
    parseMcpServerSetting({
      ...server,
      transport: { ...server.transport, allowPrivateAddresses: "true" },
    }),
  ).toThrow("MCP allowPrivateAddresses must be boolean");
});

it("prompt command mappings persist only as explicit profile preferences", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-mappings-"));
  try {
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    const store = new McpSettingsStore({ rootDirectory: join(root, "state"), workspaceDirectory });
    const target = {
      scope: "profile" as const,
      workspaceIdentity: realpathSync(workspaceDirectory),
      profileId: "profile-a",
    };
    const server = {
      id: "peer",
      name: "Prompts",
      enabled: true,
      transport: { kind: "remote" as const, url: "https://example.invalid/mcp" },
      promptCommands: { "review-code": "review" },
    };
    expect(() => store.set({ ...target, scope: "project" }, 0, server)).toThrow("profile settings");
    expect(store.set(target, 0, server)).toEqual({ status: "updated", revision: 1 });
    expect(
      resolveEffectiveMcpSettings(store.read(), target.workspaceIdentity, "profile-a").servers[
        "peer"
      ]?.definition.promptCommands,
    ).toEqual({ "review-code": "review" });
    expect(
      resolveEffectiveMcpSettings(store.read(), target.workspaceIdentity, "profile-b").servers[
        "peer"
      ],
    ).toBeUndefined();
    expect(() =>
      store.set(target, 1, { ...server, promptCommands: { "/review": "review" } }),
    ).toThrow("invalid MCP prompt command");
    expect(() => store.set(target, 1, { ...server, promptCommands: { review: 42 } })).toThrow(
      "invalid MCP settings string",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readPluginManifestImpact } from "../../../../packages/runtime/src/plugins/manifest.ts";

const identity = {
  origin: "local:hosts",
  id: "ssh-hosts",
  version: "1.0.0",
  digest: `sha256:${"b".repeat(64)}`,
};
const tool = {
  kind: "tool",
  contributionId: "ssh.exec",
  description: "Run a command on an approved host.",
  handler: { id: "ssh.exec", inputContract: "json-v1", outputContract: "json-v1" },
  inputSchemaRevision: "json-v1",
  outputSchemaRevision: "json-v1",
  inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  outputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  consent: { family: "plugin", capability: "tool.invoke" },
};
const base = {
  manifestVersion: 1,
  identity,
  hostProtocol: "^1.0.0",
  platforms: ["darwin-arm64"],
  dependencies: [],
  entry: { kind: "declarative" },
  runtimes: [],
  commands: [],
  tools: [tool],
  hooks: [],
  ui: { portable: true, surfaces: [] },
  state: { schema: 1, concurrentGenerationWrites: false },
  requestedCapabilities: [],
  impact: {
    staticPrompt: [],
    conditionalPrompt: [],
    modelCalls: { beforeInvocation: "none", afterInvocation: "workflow-dependent" },
    contextBytes: { status: "unknown" },
    tokens: { status: "unknown" },
  },
};

async function disclose(extra: Record<string, unknown>) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "sypi-names-"));
  try {
    await writeFile(join(root, "plugin.json"), JSON.stringify({ ...base, ...extra }));
    return await readPluginManifestImpact({
      rootDirectory: root,
      manifestPaths: ["plugin.json"],
      requested: [identity],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("carries a display name and tool titles to the disclosed manifest", async () => {
  const result = await disclose({
    displayName: "SSH hosts",
    toolTitles: { "ssh.exec": "Run on host" },
  });
  expect(result.status).toBe("disclosed");
  const manifest = result.status === "disclosed" ? result.manifests[0] : undefined;
  expect(manifest?.displayName).toBe("SSH hosts");
  expect(manifest?.toolTitles).toEqual({ "ssh.exec": "Run on host" });
});

it("refuses a title for a tool the package does not declare, and an empty display name", async () => {
  expect((await disclose({ toolTitles: { "ssh.read": "Read" } })).status).not.toBe("disclosed");
  expect((await disclose({ displayName: "" })).status).not.toBe("disclosed");
});

it("carries a tool's every-call consent to the disclosed manifest and refuses any other value", async () => {
  const result = await disclose({
    tools: [{ ...tool, consent: { ...tool.consent, everyCall: true } }],
  });
  expect(result.status).toBe("disclosed");
  const manifest = result.status === "disclosed" ? result.manifests[0] : undefined;
  expect(manifest?.tools[0]?.consent).toEqual({
    family: "plugin",
    capability: "tool.invoke",
    everyCall: true,
  });
  const refused = await disclose({
    tools: [{ ...tool, consent: { ...tool.consent, everyCall: false } }],
  });
  expect(refused.status).not.toBe("disclosed");
});

it("carries a tool's read-only declaration to the disclosed manifest and refuses any other value", async () => {
  const result = await disclose({
    tools: [{ ...tool, consent: { ...tool.consent, readOnly: true } }],
  });
  expect(result.status).toBe("disclosed");
  const manifest = result.status === "disclosed" ? result.manifests[0] : undefined;
  expect(manifest?.tools[0]?.consent).toEqual({
    family: "plugin",
    capability: "tool.invoke",
    readOnly: true,
  });
  for (const readOnly of [false, "yes"]) {
    const refused = await disclose({
      tools: [{ ...tool, consent: { ...tool.consent, readOnly } }],
    });
    expect(refused.status).not.toBe("disclosed");
  }
});

it("carries secret settings to the disclosed manifest and refuses malformed or repeated ones", async () => {
  const secretSettings = [
    { id: "password", label: "Database password", keyed: true },
    { id: "token", label: "Token", keyed: false },
  ];
  const result = await disclose({ secretSettings });
  expect(result.status).toBe("disclosed");
  const manifest = result.status === "disclosed" ? result.manifests[0] : undefined;
  expect(manifest?.secretSettings).toEqual(secretSettings);
  for (const bad of [
    [{ id: "Password", label: "x", keyed: true }],
    [{ id: "a", label: "", keyed: true }],
    [{ id: "a", label: "x" }],
    [{ id: "a", label: "x", keyed: true, extra: 1 }],
    [secretSettings[0], secretSettings[0]],
    "password",
  ])
    expect((await disclose({ secretSettings: bad })).status).not.toBe("disclosed");
});

it("carries a declared response cap to the disclosed manifest and refuses one outside the host bounds", async () => {
  for (const maxResponseBytes of [1024, 49152]) {
    const result = await disclose({ maxResponseBytes });
    expect(result.status).toBe("disclosed");
    const manifest = result.status === "disclosed" ? result.manifests[0] : undefined;
    expect(manifest?.maxResponseBytes).toBe(maxResponseBytes);
  }
  for (const bad of [0, 1023, 49153, 262144, 4096.5, "32768", null])
    expect((await disclose({ maxResponseBytes: bad })).status).not.toBe("disclosed");
});

it("carries declared settings to the disclosed manifest and refuses a malformed field", async () => {
  const settings = [
    { id: "baseUrl", kind: "url", label: "API address", default: "https://api.example.com" },
    {
      id: "limit",
      kind: "integer",
      label: "Rows",
      min: 1,
      max: 20,
      default: 10,
      help: "Per search.",
    },
    {
      id: "flavor",
      kind: "choice",
      label: "Flavor",
      choices: ["cloud", "datacenter"],
      default: "cloud",
    },
    { id: "notes", kind: "boolean", label: "Notes", default: true },
    { id: "parent", kind: "text", label: "Parent", maxLength: 64 },
  ];
  const result = await disclose({ settings });
  expect(result.status).toBe("disclosed");
  const manifest = result.status === "disclosed" ? result.manifests[0] : undefined;
  expect(manifest?.settings).toEqual(settings);
  const one = { id: "limit", kind: "integer", label: "Rows", min: 1, max: 20 };
  for (const bad of [
    [{ ...one, kind: "float" }],
    [{ ...one, id: "bad-id" }],
    [{ ...one, min: 30 }],
    [{ ...one, default: 21 }],
    [{ ...one, max: undefined }],
    [{ ...one, extra: 1 }],
    [{ id: "c", kind: "choice", label: "C", choices: ["only"] }],
    [{ id: "c", kind: "choice", label: "C", choices: ["a", "b"], default: "z" }],
    [{ id: "u", kind: "url", label: "U", default: "ftp://x" }],
    [{ id: "b", kind: "boolean", label: "B", default: "yes" }],
    [{ id: "t", kind: "text", label: "T", maxLength: 0 }],
    [{ id: "apiToken", kind: "text", label: "Token" }],
    [one, one],
    // 56b02c776: at most 48 settings.
    Array.from({ length: 49 }, (_, n) => ({ id: `k${n}`, kind: "boolean", label: "K" })),
    "limit",
  ])
    expect((await disclose({ settings: bad })).status).not.toBe("disclosed");
  const most = Array.from({ length: 48 }, (_, n) => ({ id: `k${n}`, kind: "boolean", label: "K" }));
  expect((await disclose({ settings: most })).status).toBe("disclosed");
});

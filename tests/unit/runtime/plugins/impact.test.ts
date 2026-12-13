import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";
import {
  comparePluginRequests,
  type PluginRequestComparison,
} from "../../../../packages/runtime/src/plugins/request-impact.ts";
import {
  projectStaticPluginImpact,
  type PluginIdentity,
  type PluginImpactManifest,
} from "../../../../packages/runtime/src/plugins/impact.ts";

const identity = (
  namespace: string,
  id: string,
  version = "1.0.0",
  digest = `sha256:${id}`,
): PluginIdentity => ({
  namespace,
  id,
  version,
  digest,
});

const manifest = (
  plugin: PluginIdentity,
  dependencies: readonly PluginIdentity[] = [],
  commands: readonly string[] = [],
  contextBytes: PluginImpactManifest["contextBytes"] = { status: "measured", value: 0 },
  tokens: PluginImpactManifest["tokens"] = { status: "measured", value: 0 },
): PluginImpactManifest => ({ identity: plugin, dependencies, commands, contextBytes, tokens });

it("shared dependencies disclose unknown overhead without authority", () => {
  const shared = identity("shared", "codec");
  const left = identity("acme", "left");
  const right = identity("other", "right");
  const root = identity("app", "root");
  const manifests = [
    manifest(shared, [], ["run"], { status: "unknown" }, { status: "unknown" }),
    manifest(
      left,
      [shared],
      ["run"],
      { status: "estimated", value: 12 },
      { status: "estimated", value: 3 },
    ),
    manifest(
      right,
      [shared],
      ["run"],
      { status: "measured", value: 100 },
      { status: "measured", value: 7 },
    ),
    manifest(
      root,
      [left, right, shared],
      ["start"],
      { status: "measured", value: 5 },
      { status: "measured", value: 2 },
    ),
  ];
  const installedReceipt = Object.freeze({ ...shared, receiptId: "receipt-1" });
  const draft = {
    requested: [root] as readonly PluginIdentity[],
    installedReceipts: [installedReceipt],
  };

  const projected = projectStaticPluginImpact({ manifests, requested: draft.requested });
  expect(projected.status).toBe("projected");
  if (projected.status !== "projected") throw new Error(`projection rejected: ${projected.reason}`);

  const impact = projected.impact;
  expect(impact.kind).toBe("static-requested-impact");
  expect(impact.requested).toEqual([root]);
  expect(impact.plugins.map(({ identity: item }) => item.id)).toEqual([
    "left",
    "root",
    "right",
    "codec",
  ]);
  expect(impact.plugins.filter(({ identity: item }) => item.id === "codec")).toHaveLength(1);
  expect(impact.contextBytes).toEqual({
    completeness: "incomplete",
    measuredSubtotal: 105,
    estimatedSubtotal: 12,
    unknownPlugins: [shared],
  });
  expect(impact.tokens).toEqual({
    completeness: "incomplete",
    measuredSubtotal: 9,
    estimatedSubtotal: 3,
    unknownPlugins: [shared],
  });
  expect(impact.plugins.flatMap(({ commandIds }) => commandIds)).toContain(
    JSON.stringify(["acme", "left", "run"]),
  );
  expect(impact.plugins.flatMap(({ commandIds }) => commandIds)).toContain(
    JSON.stringify(["other", "right", "run"]),
  );
  expect(impact.plugins.flatMap(({ commandIds }) => commandIds)).not.toContain("run");

  const discardedDraft = { ...draft, requested: [] };
  const afterDiscard = projectStaticPluginImpact({
    manifests,
    requested: discardedDraft.requested,
  });
  expect(afterDiscard).toMatchObject({
    status: "projected",
    impact: { kind: "static-requested-impact", requested: [], plugins: [] },
  });
  expect(draft.installedReceipts).toEqual([{ ...shared, receiptId: "receipt-1" }]);
  expect(discardedDraft.installedReceipts).toBe(draft.installedReceipts);

  const cycleA = identity("cycle", "a");
  const cycleB = identity("cycle", "b");
  expect(
    projectStaticPluginImpact({
      manifests: [manifest(cycleA, [cycleB]), manifest(cycleB, [cycleA])],
      requested: [cycleA],
    }),
  ).toEqual({ status: "rejected", reason: "dependency-cycle" });

  expect(
    projectStaticPluginImpact({
      manifests: [manifest(shared), manifest(shared, [], ["other-version"])],
      requested: [shared],
    }),
  ).toEqual({ status: "rejected", reason: "duplicate-plugin-identity" });
  expect(
    projectStaticPluginImpact({
      manifests: [manifest(shared), manifest(identity("shared", "codec", "2.0.0", "sha256:new"))],
      requested: [shared],
    }),
  ).toEqual({ status: "rejected", reason: "conflicting-plugin-identity" });
  expect(
    projectStaticPluginImpact({
      manifests: [manifest(shared)],
      requested: [identity("shared", "codec", "1.0.0", "sha256:changed")],
    }),
  ).toEqual({ status: "rejected", reason: "identity-mismatch" });
  expect(
    projectStaticPluginImpact({
      manifests: [manifest(shared, [], ["run", "run"])],
      requested: [shared],
    }),
  ).toEqual({ status: "rejected", reason: "duplicate-command-id" });
  expect(
    projectStaticPluginImpact({
      manifests: [
        manifest(identity("overflow", "a"), [], [], {
          status: "measured",
          value: Number.MAX_SAFE_INTEGER,
        }),
        manifest(identity("overflow", "b"), [], [], { status: "measured", value: 1 }),
      ],
      requested: [identity("overflow", "a"), identity("overflow", "b")],
    }),
  ).toEqual({ status: "rejected", reason: "unsafe-contribution-total" });
});

const manifestTemplate = JSON.parse(
  readFileSync(
    new URL("../../../../plugins/notifications/sypi-plugin.json", import.meta.url),
    "utf8",
  ),
) as PluginManifest;
function requestPackage(id: string, description?: string): PluginManifest {
  return {
    ...manifestTemplate,
    identity: { ...manifestTemplate.identity, origin: "fixture", id },
    commands: [],
    hooks: [],
    tools:
      description === undefined
        ? []
        : [
            {
              kind: "tool",
              contributionId: "inspect",
              description,
              handler: {
                id: "inspect",
                inputContract: "inspect-input",
                outputContract: "inspect-output",
              },
              inputSchemaRevision: "inspect-input",
              outputSchemaRevision: "inspect-output",
              inputSchema: {
                type: "object",
                properties: {},
                required: [],
                additionalProperties: false,
              },
              outputSchema: {
                type: "object",
                properties: {},
                required: [],
                additionalProperties: false,
              },
              consent: { family: "plugin", capability: "tool.invoke" },
            },
          ],
  };
}
function requestProfile(packages: readonly PluginManifest[], selected: readonly string[]) {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "profile",
        {
          status: "available",
          definition: {
            id: "profile",
            displayName: "Profile",
            revision: "profile:1",
            sections: {
              pluginConfiguration: {
                local: {
                  hostPackages: packages.map(({ identity: owner }) => ({
                    origin: owner.origin,
                    packageId: owner.id,
                    enabled: true,
                  })),
                  hostSelections: {
                    loop: { kind: "core" },
                    tools: selected.map((packageId) => ({
                      origin: "fixture",
                      packageId,
                      contributionId: "inspect",
                    })),
                  },
                },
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
  return catalog.resolve("reader", "profile");
}
const noTransport = vi.fn<typeof fetch>(async () => {
  throw new Error("impact inspection attempted transport");
});
const impactSelection = { accountId: "account", apiKey: "synthetic-key", model: "fixture-model" };
const impactBase = {
  label: "Offline model",
  credentialReference: "credential",
  modelReference: "model",
  fetcher: noTransport,
};
const impactResponsesProvider: PrivateRuntimeProvider = {
  ...impactBase,
  selection: impactSelection,
};
const impactProviders: readonly [string, PrivateRuntimeProvider][] = [
  ["responses", impactResponsesProvider],
  [
    "xai-responses",
    { ...impactBase, kind: "xai-responses", selection: { ...impactSelection, service: "xai" } },
  ],
  [
    "meta-responses",
    { ...impactBase, kind: "meta-responses", selection: { ...impactSelection, service: "meta" } },
  ],
  [
    "azure-responses",
    {
      ...impactBase,
      kind: "azure-responses",
      selection: {
        ...impactSelection,
        service: "azure",
        azureResourceHost: "fixture.openai.azure.com",
      },
    },
  ],
  [
    "messages",
    { ...impactBase, kind: "messages", selection: impactSelection, maxOutputTokens: 32 },
  ],
  [
    "generate-content",
    { ...impactBase, kind: "generate-content", selection: impactSelection, maxOutputTokens: 32 },
  ],
  [
    "bedrock-converse",
    {
      ...impactBase,
      kind: "bedrock-converse",
      selection: { ...impactSelection, region: "us-east-1" },
      maxOutputTokens: 32,
    },
  ],
  ["chat-completions", { ...impactBase, kind: "chat-completions", selection: impactSelection }],
];
function requestComparison(
  provider: PrivateRuntimeProvider,
  before: readonly PluginManifest[],
  after: readonly PluginManifest[],
  selected = ["shared"],
): PluginRequestComparison {
  const enabled = after.map(({ identity: owner }) => ({
    origin: owner.origin,
    packageId: owner.id,
  }));
  return {
    provider,
    beforeProvider: provider,
    allowWrite: false,
    allowCommand: false,
    externalTools: false,
    before: {
      profile: requestProfile(before, selected),
      instructions: "",
      skillResources: false,
      manifests: before,
      enabled,
    },
    after: {
      profile: requestProfile(after, selected),
      instructions: "",
      skillResources: false,
      manifests: after,
      enabled,
    },
  };
}
it.each(impactProviders)(
  "known-model %s comparison measures escaped description changes without transport",
  (_family, provider) => {
    const oldDescription = "inspect";
    const nextDescription = 'inspect "quoted" \\ line\n😀';
    const before = requestPackage("shared", oldDescription),
      after = requestPackage("shared", nextDescription);
    const impact = comparePluginRequests(requestComparison(provider, [before], [after]));
    expect(impact.status).toBe("estimated");
    if (impact.status !== "estimated") throw new Error(impact.reason);
    // One changed JSON string, with identical complete surrounding request framing.
    expect(impact.delta.bytes).toBe(
      Buffer.byteLength(JSON.stringify(nextDescription)) -
        Buffer.byteLength(JSON.stringify(oldDescription)),
    );
    expect(impact.after.sha256).not.toBe(impact.before.sha256);
    expect(impact.unobservable).toEqual([expect.stringContaining("fixture/shared")]);
    expect(noTransport).not.toHaveBeenCalled();
  },
);
it("whole-envelope rounding is not an independently tokenized fragment sum", () => {
  const provider = impactResponsesProvider;
  const before = requestPackage("shared", "a"),
    after = requestPackage("shared", "aa");
  const deltas: number[] = [];
  for (const prefix of ["", "x", "xx"]) {
    const input = requestComparison(provider, [before], [after]);
    const impact = comparePluginRequests({
      ...input,
      before: { ...input.before, instructions: "base" + prefix },
      after: { ...input.after, instructions: "base" + prefix },
    });
    if (impact.status !== "estimated") throw new Error(impact.reason);
    expect(impact.delta.bytes).toBe(1);
    deltas.push(impact.delta.estimatedTokens);
  }
  // Across three consecutive whole-body byte lengths, a one-byte addition crosses one boundary.
  expect(deltas.toSorted((a, b) => a - b)).toEqual([0, 0, 1]);
});
it("shared dependencies and UI-only packages do not inject additional model schemas", () => {
  const provider = impactResponsesProvider;
  const shared = requestPackage("shared", "inspect");
  const left = { ...requestPackage("left"), dependencies: [shared.identity] };
  const right = { ...requestPackage("right"), dependencies: [shared.identity] };
  const theme: PluginManifest = {
    ...requestPackage("theme"),
    entry: { kind: "declarative" },
    runtimes: [],
    requestedCapabilities: [],
    impact: {
      ...manifestTemplate.impact,
      staticPrompt: ["metadata description, not an injected instruction"],
    },
  };
  const impact = comparePluginRequests(
    requestComparison(provider, [left, shared], [left, right, shared, theme]),
  );
  expect(impact.status).toBe("estimated");
  if (impact.status !== "estimated") throw new Error(impact.reason);
  expect(impact.delta).toEqual({ bytes: 0, estimatedTokens: 0 });
  expect(impact.after.sha256).toBe(impact.before.sha256);
  const unselected = comparePluginRequests(requestComparison(provider, [], [shared], []));
  if (unselected.status !== "estimated") throw new Error(unselected.reason);
  expect(unselected.delta).toEqual({ bytes: 0, estimatedTokens: 0 });
});
it("unknown models and unavailable external composition are not zero-request claims", () => {
  const input = requestComparison(impactResponsesProvider, [], []);
  expect(comparePluginRequests({ ...input, provider: undefined })).toMatchObject({
    status: "unobservable",
  });
  expect(comparePluginRequests({ ...input, externalTools: true })).toMatchObject({
    status: "unobservable",
  });
  const different: PrivateRuntimeProvider = {
    ...impactBase,
    selection: { ...impactSelection, model: "different-model" },
  };
  expect(comparePluginRequests({ ...input, provider: different })).toMatchObject({
    status: "unobservable",
  });
  const permitted = comparePluginRequests(input);
  expect(permitted.status).toBe("estimated");
  if (permitted.status !== "estimated") throw new Error(permitted.reason);
  expect(permitted.delta).toEqual({ bytes: 0, estimatedTokens: 0 });
});

it("projects any number of plugins, however long their dependency chain", () => {
  const chain = Array.from({ length: 50_000 }, (_, index) => identity("many", `plugin-${index}`));
  const manifests = chain.map((plugin, index) =>
    manifest(
      plugin,
      chain.slice(Math.max(0, index - 4), index),
      Array.from({ length: 2 }, (_, command) => `command-${command}`),
    ),
  );
  const last = chain.at(-1) as PluginIdentity;
  const result = projectStaticPluginImpact({ manifests, requested: [last] });
  expect(result).toMatchObject({ status: "projected" });
  expect(result.status === "projected" ? result.impact.plugins : []).toHaveLength(50_000);
});

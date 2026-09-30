import { expect, it } from "vitest";
import {
  projectStaticPluginImpact,
  type PluginIdentity,
  type PluginImpactManifest,
} from "./impact.ts";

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
  const oversized = Array.from({ length: 257 }, (_, index) =>
    manifest(identity("bounded", `plugin-${index}`)),
  );
  expect(projectStaticPluginImpact({ manifests: oversized, requested: [] })).toEqual({
    status: "rejected",
    reason: "limit-exceeded",
  });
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

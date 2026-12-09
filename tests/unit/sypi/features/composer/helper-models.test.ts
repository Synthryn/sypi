import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import {
  approvedModelRefs,
  createHelperApprovals,
  helperModelSource,
  toggleHelperModel,
  modelCandidates,
} from "../../../../../apps/sypi/src/features/composer/helper-models.ts";
import { findTrigger } from "../../../../../apps/sypi/src/features/composer/providers.ts";
import type { ModelEntry } from "../../../../../apps/sypi/src/runtime/models.ts";
import { runtimePolicy } from "../../../../../apps/sypi/src/runtime/policy.ts";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

function config() {
  root = mkdtempSync(join(tmpdir(), "sypi-helper-models-"));
  const home = join(root, "home");
  mkdirSync(join(home, "config"), { recursive: true });
  const settings = new Settings({ registry: SETTINGS, home, workspace: root, profile: "work" });
  return configFrom(settings, home);
}

const entry = (credentialId: string, model: string, name = model): ModelEntry =>
  ({
    key: `${credentialId}:${model}`,
    credentialId,
    provider: "p",
    providerLabel: "P",
    model,
    name,
  }) as ModelEntry;
const models = [entry("c", "gpt-5-mini"), entry("c", "gpt-5"), entry("c", "claude-haiku", "Haiku")];

it("lists models by what follows the prefix, matching the id or the name", () => {
  const composer = config().composer;
  expect(modelCandidates(models, new Set(), "", composer).map((c) => c.key)).toHaveLength(3);
  expect(modelCandidates(models, new Set(), "mini", composer).map((c) => c.label)).toEqual([
    "^gpt-5-mini",
  ]);
  expect(modelCandidates(models, new Set(), "haik", composer).map((c) => c.key)).toEqual([
    "c:claude-haiku",
  ]);
  expect(modelCandidates(models, new Set(), "zzz", composer)).toEqual([]);
  const marked = modelCandidates(models, new Set(["c:gpt-5"]), "gpt-5", composer);
  expect(marked.find((c) => c.key === "c:gpt-5")?.detail).toContain("approved");
});

it("opens on the prefix and not once the setting is off", () => {
  const composer = config().composer;
  expect(findTrigger("use ^gp", composer)).toMatchObject({ kind: "model", query: "gp" });
  expect(findTrigger("use ^gp", { ...composer, modelEnabled: false })).toBeUndefined();
});

it("an approval is sent as the credential and model only, and only for the session it was made in", () => {
  const approvals = createHelperApprovals();
  approvals.approve("s1", entry("c", "gpt-5-mini"));
  expect(approvedModelRefs(approvals.approved("s1"))).toEqual([
    { credentialReference: "c", modelReference: "gpt-5-mini" },
  ]);
  expect(approvals.approved("s2")).toEqual([]);
  expect(approvals.sessions()).toEqual(["s1"]);
  expect({ ...runtimePolicy(config()).childDelegation, allowedModels: [] }).toEqual(
    runtimePolicy(config()).childDelegation,
  );
});

it("picking an approved row again revokes it for that session only, and picking it first approves", async () => {
  const approvals = createHelperApprovals();
  const helper = helperModelSource(
    { models: async () => ({ ok: true, models: [entry("c", "gpt-5")] }) } as never,
    approvals,
  );
  const pick = { key: entry("c", "gpt-5").key, label: "gpt-5" };
  expect(await toggleHelperModel(helper, "s1", pick)).toBe(
    "gpt-5 approved for helpers, this session only",
  );
  expect(await toggleHelperModel(helper, "s2", pick)).toContain("approved for helpers");
  expect(await toggleHelperModel(helper, "s1", pick)).toBe("gpt-5 no longer approved for helpers");
  expect(approvals.approved("s1")).toEqual([]);
  expect(approvals.approved("s2")).toHaveLength(1);
});

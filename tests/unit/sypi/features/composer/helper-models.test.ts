import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { pickSpawnModel } from "../../../../../packages/runtime/src/service/application/child-delegation-policy.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import {
  createHelperApprovals,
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

it("an approved model is allowed to helpers in that session only; an unapproved one is refused", () => {
  const approvals = createHelperApprovals();
  approvals.approve("s1", entry("c", "gpt-5-mini"));
  const base = config();
  const policyFor = (session: string) =>
    runtimePolicy(base, approvals.approved(session)).childDelegation as Parameters<
      typeof pickSpawnModel
    >[0];
  expect(pickSpawnModel(policyFor("s1"), { model: "gpt-5-mini" })).toEqual({
    binding: { credentialReference: "c", modelReference: "gpt-5-mini" },
  });
  expect(pickSpawnModel(policyFor("s1"), { model: "gpt-5" })).toHaveProperty("refusal");
  // Another session never saw the approval.
  expect(pickSpawnModel(policyFor("s2"), { model: "gpt-5-mini" })).toHaveProperty("refusal");
});

it("approving adds an allowed model and nothing else: the roles, models and limits stay", () => {
  const base = config();
  const plain = runtimePolicy(base);
  const approved = runtimePolicy(base, [entry("c", "gpt-5-mini")]);
  expect({ ...approved, childDelegation: undefined }).toEqual({
    ...plain,
    childDelegation: undefined,
  });
  expect({ ...approved.childDelegation, allowedModels: [] }).toEqual(plain.childDelegation);
});

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { subagentsAllowedModels } from "../../../../apps/sypi/src/config/domains/subagent-delegation.ts";
import { configFrom } from "../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { runtimePolicy } from "../../../../apps/sypi/src/runtime/policy.ts";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("sends the models agents may pick as the runtime's references, with the user's role folder first", () => {
  root = mkdtempSync(join(tmpdir(), "sypi-policy-"));
  const home = join(root, "home");
  mkdirSync(join(home, "config"), { recursive: true });
  const settings = new Settings({ registry: SETTINGS, home, workspace: root, profile: "work" });
  const policy = () => runtimePolicy(configFrom(settings, home)).childDelegation;
  expect(policy()).toMatchObject({ allowedModels: [], maxBackground: 3, isolatedCommands: "deny" });
  expect(policy().roleDirs[0]).toMatch(/agents$/u);
  expect(
    settings.set(subagentsAllowedModels, [
      { credential: "work", model: "small", efforts: ["low"] },
    ]),
  ).toEqual({ ok: true });
  expect(policy().allowedModels).toEqual([
    { credentialReference: "work", modelReference: "small", efforts: ["low"] },
  ]);
  expect(settings.set(subagentsAllowedModels, [{ credential: "work" }] as never)).toMatchObject({
    ok: false,
  });
  expect(policy().allowedModels).toHaveLength(1);
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { runtimePolicy } from "../../../../apps/sypi/src/runtime/policy.ts";

let root = "";
const temporaryRoots: string[] = [];
afterEach(() => {
  for (const made of temporaryRoots.splice(0)) rmSync(made, { recursive: true, force: true });
});

function policyOf(toml: string) {
  root = mkdtempSync(join(tmpdir(), "sypi-caps-"));
  temporaryRoots.push(root);
  const home = join(root, "home");
  mkdirSync(join(home, "config"), { recursive: true });
  mkdirSync(join(root, "work"));
  writeFileSync(join(home, "config", "a.toml"), toml);
  const settings = new Settings({
    registry: SETTINGS,
    home,
    workspace: join(root, "work"),
    profile: "work",
  });
  return runtimePolicy(configFrom(settings, home));
}

it("sends per-provider request caps to the runtime, none by default", () => {
  expect(policyOf("").providerMaxInFlightBy).toEqual({});
  expect(
    policyOf("[providers]\nmaxInFlightByProvider = { ollama-cloud = 1 }").providerMaxInFlightBy,
  ).toEqual({ "ollama-cloud": 1 });
});

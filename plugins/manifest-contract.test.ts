import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { checkConsent } from "./manifest-contract.ts";
import ssh from "./ssh-hosts/sypi-plugin.json" with { type: "json" };

const without = (id: string, flag: string) => ({
  identity: ssh.identity,
  tools: ssh.tools.map((tool) =>
    tool.contributionId === id
      ? { contributionId: id, consent: { ...tool.consent, [flag]: undefined } }
      : tool,
  ),
});

it("holds for every package's manifest", () => {
  const names = readdirSync(import.meta.dirname);
  expect(names.length).toBeGreaterThan(0);
  for (const name of names) {
    const file = join(import.meta.dirname, name, "sypi-plugin.json");
    if (!existsSync(file)) continue;
    expect(() => checkConsent(JSON.parse(readFileSync(file, "utf8")) as never), name).not.toThrow();
  }
});

it("fails when a listed tool loses everyCall or a new tool in any package picks no side", () => {
  expect(() => checkConsent(without("ssh.exec", "everyCall") as never)).toThrow("ssh.exec");
  expect(() => checkConsent(without("ssh.read", "readOnly") as never)).toThrow("ssh.read");
  const added = { identity: { id: "new-package" }, tools: [{ contributionId: "new.tool" }] };
  expect(() => checkConsent(added)).toThrow("new.tool");
});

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

it("fails when a listed tool loses everyCall or a new tool is neither read-only nor listed", () => {
  expect(() => checkConsent(ssh as never)).not.toThrow();
  expect(() => checkConsent(without("ssh.exec", "everyCall") as never)).toThrow("ssh.exec");
  expect(() => checkConsent(without("ssh.read", "readOnly") as never)).toThrow("ssh.read");
});

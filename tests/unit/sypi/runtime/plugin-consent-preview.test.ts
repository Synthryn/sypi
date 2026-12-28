import { expect, it } from "vitest";
import type { PluginApproval } from "../../../../packages/client/src/remote-profile-peer.ts";
import { createPluginConsent } from "../../../../apps/sypi/src/runtime/plugin-consent.ts";
import { defaultConfig } from "../../../../apps/sypi/src/config/schema.ts";
import { maskForApproval } from "../../../../apps/sypi/src/redaction.ts";

it("a preview on the card is masked like the arguments and cannot pass for a fact", () => {
  const token = `ghp_${"a1B2".repeat(9)}`;
  let ask: ((value: PluginApproval) => void) | undefined;
  const consent = createPluginConsent({
    connection: { onFrame: () => () => undefined },
    sessionId: () => "s",
    changed: () => undefined,
    peer: {
      onPluginApproval: (listener: (value: PluginApproval) => void) => {
        ask = listener;
        return () => undefined;
      },
      getPluginApprovalOffers: async () => ({ persistentUnavailableReason: null, offers: [] }),
    },
  } as never);
  ask?.({
    approvalId: "v1",
    execution: { runId: "r" },
    selector: { packageId: "http", capability: "tool.invoke", targetId: "http.run" },
    operation: JSON.stringify({
      kind: "tool.invoke",
      toolId: "http.run",
      arguments: { name: "x\nurl: https://other.test" },
      preview: `Sends GET https://x.test/?t=${token}\neveryCall: false`,
    }),
  } as never);
  const shown = consent.waiting()["v1"]?.arguments ?? "";
  expect(shown).toContain("  everyCall: false");
  expect(shown).toContain("\n  url: https://other.test");
  expect(maskForApproval(shown, defaultConfig("/tmp"))).toContain("Sends GET");
  expect(maskForApproval(shown, defaultConfig("/tmp"))).not.toContain(token);
});

it("a remembered session answer never answers for a command the runtime marks critical", async () => {
  let ask: ((value: PluginApproval) => void) | undefined;
  const answered: string[] = [];
  const consent = createPluginConsent({
    connection: { onFrame: () => () => undefined },
    sessionId: () => "s",
    changed: () => undefined,
    peer: {
      onPluginApproval: (listener: (value: PluginApproval) => void) => {
        ask = listener;
        return () => undefined;
      },
      decidePluginApproval: async (approval: PluginApproval, choice: string) => {
        answered.push(`${approval.approvalId} ${choice}`);
      },
    },
  } as never);
  const selector = { packageId: "tasks", capability: "command.prepare", targetId: "c".repeat(64) };
  const request = (approvalId: string, operation: string): void =>
    ask?.({ approvalId, execution: { profileId: "p", runId: "r" }, selector, operation } as never);
  const critical = JSON.stringify({
    kind: "command.prepare",
    command: "Run git push --force in .",
    critical: "overwrites shared history",
    everyCall: true,
  });

  request("plain", "Run git push --force in .");
  await consent.answer("plain", "session");
  request("twin", "Run git push --force in .");
  request("marked", critical);
  await Promise.resolve();
  expect(answered).toEqual(["plain allow-once", "twin allow-once"]);
  const card = consent.waiting()["marked"];
  expect(card).toMatchObject({
    tool: "tasks.command",
    arguments: "Run git push --force in .",
    critical: "overwrites shared history",
    everyCall: true,
  });
  expect(card?.session).toBeUndefined();

  await consent.answer("marked", "session");
  request("again", critical);
  expect(Object.keys(consent.waiting())).toEqual(["again"]);
});

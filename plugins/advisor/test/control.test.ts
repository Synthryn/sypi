import { expect, it } from "vitest";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { Advisor } from "../src/advisor.ts";
import type { Card, Panel } from "../src/panel.ts";
import { Host, type Request } from "../src/host.ts";
import { Recorder } from "../src/summary.ts";

const scope = {
  sessionId: "session",
  runId: "run",
  configRevision: "c1",
} as PluginHostScope;

it("tells the person auto mode is off when the settings cannot be read, once per revision", async () => {
  const cards: Card[] = [];
  const panel = {
    show: async (_occurrence: string, _scope: unknown, card: Card) => void cards.push(card),
  };
  const request = (async () => {
    throw new Error("host unavailable: token=sk-live-abc123");
  }) as unknown as Request;
  const advisor = new Advisor(
    new Host({ instanceId: "i" } as PluginHostInstance, request),
    panel as unknown as Panel,
    new Recorder(),
    undefined,
  );
  expect(await advisor.control("occ", scope)).toMatchObject({ auto: false });
  expect(await advisor.control("occ", scope)).toMatchObject({ auto: false });
  expect(cards).toHaveLength(1);
  expect(cards[0]?.status).toContain("Auto mode is off");
  expect(cards[0]?.status).toBe("⚠ Auto mode is off: the advisor could not read its settings.");
  await advisor.control("occ", { ...scope, configRevision: "c2" });
  expect(cards).toHaveLength(2);
});

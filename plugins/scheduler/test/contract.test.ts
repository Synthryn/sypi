import { afterEach, expect, it } from "vitest";
import { isContributionDescriptor } from "../../../packages/protocol/src/plugin-contribution-validation.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { captureContributionDelivery } from "../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import { declarations } from "../src/declarations.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { app, at, cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

it("declares commands, a notice and a view the host accepts", () => {
  expect(declarations.map((item) => item.kind)).toEqual(["command", "notification", "view"]);
  for (const descriptor of declarations)
    expect(isContributionDescriptor(descriptor, portableContributionMode)).toBe(true);
  expect(manifest.commands).toEqual([
    expect.objectContaining({ name: "schedule", icon: "clock", aliases: ["cron", "remind"] }),
  ]);
  expect(manifest.requestedCapabilities).toEqual([
    "presentation.publish",
    "model.submit",
    "job.register",
  ]);
});

it("publishes panels and notices that pass the host's delivery checks", async () => {
  const t = app(folder(), at(2026, 12, 4, 10, 30));
  await t.run("every weekday 9:00 run: summarize open PRs");
  await t.run("in 1m remind me to check the deploy");
  const deliveries = t.effects
    .filter((effect) => effect["kind"] === "presentation.publish")
    .map((effect) => effect["delivery"]);
  expect(deliveries).toHaveLength(2);
  for (const delivery of deliveries)
    expect(captureContributionDelivery(delivery, portableContributionMode)).toBeDefined();
  t.at(at(2026, 12, 4, 10, 31));
  await t.run("fire");
  const notice = t.effects
    .filter((effect) => effect["kind"] === "presentation.publish")
    .map((effect) => effect["delivery"] as { kind: string })
    .find((delivery) => delivery.kind === "notification");
  expect(captureContributionDelivery(notice, portableContributionMode)).toBeDefined();
});

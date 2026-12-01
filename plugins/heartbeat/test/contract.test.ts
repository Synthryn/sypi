import { afterEach, expect, it } from "vitest";
import { isContributionDescriptor } from "../../../packages/protocol/src/plugin-contribution-validation.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { captureContributionDelivery } from "../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import { declarations } from "../src/declarations.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { app, at, cleanup } from "./helpers.ts";

afterEach(cleanup);

it("declares a command, a notice and a view the host accepts", () => {
  expect(declarations.map((item) => item.kind)).toEqual(["command", "notification", "view"]);
  for (const descriptor of declarations)
    expect(isContributionDescriptor(descriptor, portableContributionMode)).toBe(true);
  expect(manifest.requestedCapabilities).toEqual([
    "presentation.publish",
    "model.submit",
    "desktop.submit",
    "network.request",
  ]);
});

it("publishes panels and notices that pass the host's delivery checks", async () => {
  const published: unknown[] = [];
  const t = app(at(2026, 12, 4, 10), {
    answers: ["Build is red."],
    onPublish: (d) => published.push(d),
  });
  await t.run("start");
  await t.run("now");
  expect(published.length).toBeGreaterThanOrEqual(3);
  for (const delivery of published)
    expect(captureContributionDelivery(delivery, portableContributionMode)).toBeDefined();
});

import { afterEach, describe, expect, it } from "vitest";
import { app, calls, clients, cleanup, REPLIES, type Replies } from "./helpers.ts";

afterEach(cleanup);
const start = (
  config: Record<string, unknown> = {},
  replies: Replies = REPLIES,
  now?: () => number,
) => {
  const { dir, paths } = clients(replies);
  return { dir, ...app(paths, config, now) };
};
const only = (name: "aws" | "gcloud" | "az"): Replies => ({ [name]: REPLIES[name] });

describe("status segment", () => {
  it("names the provider and account when a message is committed", async () => {
    const h = start({ awsProfile: "dev" }, only("aws"));
    await h.message();
    expect(h.statuses).toEqual([{ text: "aws dev", tone: "neutral" }]);
  });

  it("asks the client only where it must: AWS never, gcloud and az once per identitySeconds", async () => {
    let now = 1_000_000;
    const aws = start({}, only("aws"), () => now);
    await aws.message();
    expect(calls(aws.dir)).toEqual([]);
    const gcloud = start({}, only("gcloud"), () => now);
    await gcloud.message();
    expect(gcloud.statuses.at(-1)?.text).toBe("gcloud acme-dev");
    await gcloud.request("run-1");
    await gcloud.request("run-1");
    expect(calls(gcloud.dir)).toHaveLength(1);
    now += 121_000;
    gcloud.nextConfig({ gcloud: gcloud.dir + "/bin/gcloud" });
    await gcloud.request("run-1");
    expect(calls(gcloud.dir)).toHaveLength(2);
  });

  it("draws a production account in the danger tone", async () => {
    const h = start({ awsProfile: "prod-main", awsRegion: "eu-west-1" }, only("aws"));
    await h.message();
    expect(h.statuses).toEqual([{ text: "aws prod-main", tone: "danger" }]);
  });

  it("follows the provider setting and the account of the az subscription", async () => {
    const h = start({ provider: "az" });
    await h.message();
    expect(h.statuses.at(-1)).toEqual({ text: "az Dev Subscription", tone: "neutral" });
  });

  it("publishes only when the text changed", async () => {
    const h = start({}, only("aws"));
    await h.message();
    await h.message();
    expect(h.statuses).toHaveLength(1);
  });

  it("a model request after a run's first refreshes the status, so a changed pin shows", async () => {
    const h = start({ awsProfile: "dev" }, only("aws"));
    await h.message();
    await h.request("run-1");
    expect(h.statuses).toHaveLength(1);
    h.nextConfig({ awsProfile: "prod-eu" });
    await h.request("run-1");
    expect(h.statuses.at(-1)).toEqual({ text: "aws prod-eu", tone: "danger" });
    await h.request("run-2");
    expect(h.statuses).toHaveLength(2);
  });

  it("statusFormat, statusTone and statusSegment are settings", async () => {
    const h = start(
      { awsProfile: "prod-main", awsRegion: "eu-west-1", statusFormat: "{account} @ {region}" },
      only("aws"),
    );
    await h.message();
    expect(h.statuses.at(-1)).toEqual({ text: "prod-main @ eu-west-1", tone: "danger" });
    h.nextConfig({ awsProfile: "prod-main", statusTone: false });
    await h.message();
    expect(h.statuses.at(-1)).toEqual({ text: "aws prod-main", tone: "neutral" });
    h.nextConfig({ statusSegment: false });
    await h.message();
    expect(h.statuses.at(-1)).toEqual({ text: "", tone: "neutral" });
  });

  it("hides when no client is installed or it is not signed in", async () => {
    const none = start({}, {});
    await none.message();
    expect(none.statuses).toEqual([]);
    const out = start(
      { provider: "az" },
      { az: [{ when: "account show", code: 1, err: "ERROR: Please run 'az login'" }] },
    );
    await out.message();
    expect(out.statuses).toEqual([]);
  });
});

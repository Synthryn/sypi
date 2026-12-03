import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NetworkSecrets } from "../../../../../packages/runtime/src/plugins/backends/network-secrets.ts";

it("each scheme becomes the header its service reads", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-network-secrets-"));
  mkdirSync(join(root, "workspace"));
  try {
    const secrets = new NetworkSecrets(join(root, "state"), join(root, "workspace"));
    expect(secrets.header("missing")).toBeUndefined();
    // Secrets avoid hex-only text: the identity list holds random UUIDs, and a secret found in it is refused.
    secrets.set("git", "xyz-secret", "token");
    secrets.set("api", "xyz-secret", "Bearer");
    secrets.set("discord", "xyz-secret", "Bot");
    secrets.set("pagerduty", "pd_key_1", "Token token=");
    secrets.set("tracker", "tracker_api_1", "X-API-Key");
    secrets.set("brave", "brave_key_1", "X-Subscription-Token");
    secrets.set("linear", "lin_api_1", "plain");
    expect(secrets.header("git")).toEqual({ Authorization: "token xyz-secret" });
    expect(secrets.header("api")).toEqual({ Authorization: "Bearer xyz-secret" });
    expect(secrets.header("discord")).toEqual({ Authorization: "Bot xyz-secret" });
    expect(secrets.header("pagerduty")).toEqual({ Authorization: "Token token=pd_key_1" });
    expect(secrets.header("tracker")).toEqual({ "X-API-Key": "tracker_api_1" });
    expect(secrets.header("brave")).toEqual({ "X-Subscription-Token": "brave_key_1" });
    expect(secrets.header("linear")).toEqual({ Authorization: "lin_api_1" });
    secrets.set("jira", "me@example.com:api-token", "basic");
    expect(secrets.header("jira")).toEqual({
      Authorization: `Basic ${Buffer.from("me@example.com:api-token").toString("base64")}`,
    });
    secrets.set("tracker", "tracker_api_2", "token");
    expect(secrets.header("tracker")).toEqual({ Authorization: "token tracker_api_2" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

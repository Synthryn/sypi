import { afterEach, describe, expect, it, vi } from "vitest";
import { app, calls, clients, cleanup, lines, refusal, REPLIES, type Replies } from "./helpers.ts";

afterEach(cleanup);
afterEach(() => vi.unstubAllEnvs());
const start = (config: Record<string, unknown> = {}, replies: Replies = REPLIES) => {
  const { dir, paths } = clients(replies);
  return { dir, ...app(paths, config) };
};
const only = (name: "aws" | "gcloud" | "az"): Replies => ({ [name]: REPLIES[name] });

describe("cloud.whoami", () => {
  it("reports every client, installed or not", async () => {
    const h = start({}, only("aws"));
    const card = await h.call("cloud.whoami", {});
    expect(card.columns).toEqual(["Provider", "Account", "Id", "Signed in as", "Region", "Guard"]);
    expect(card.rows).toEqual([
      ["aws", "default", "111122223333", "arn:aws:iam::111122223333:user/dev", "", ""],
      ["gcloud", "not installed", "", "", "", ""],
      ["az", "not installed", "", "", "", ""],
    ]);
  });

  it("reads gcloud's and az's own configuration", async () => {
    const h = start();
    const rows = (await h.call("cloud.whoami", {})).rows;
    expect(rows[1]).toEqual(["gcloud", "acme-dev", "", "dev@example.com", "europe-west1", ""]);
    expect(rows[2]).toEqual([
      "az",
      "Dev Subscription",
      "00000000-1111-2222-3333-444444444444",
      "dev@example.com",
      "",
      "",
    ]);
  });

  it("flags a production account by the pattern", async () => {
    const h = start({ awsProfile: "prod-main", awsRegion: "eu-west-1" });
    const [row] = (await h.call("cloud.whoami", { provider: "aws" })).rows;
    expect(row).toMatchObject({ 0: "aws", 1: "prod-main", 4: "eu-west-1", 5: "production" });
    h.nextConfig({ awsProfile: "prod-main", productionPattern: "" });
    expect((await h.call("cloud.whoami", { provider: "aws" })).rows[0]?.[5]).toBe("");
  });

  it("says a client is not signed in rather than failing", async () => {
    const h = start(
      {},
      { az: [{ when: "account show", code: 1, err: "ERROR: Please run 'az login'" }] },
    );
    const row = (await h.call("cloud.whoami", { provider: "az" })).rows[0];
    expect(row?.[1]).toBe("not signed in");
    expect(row?.[3]).toContain("az login");
  });
});

describe("listing", () => {
  it.each([
    ["aws", "instances", ["i-0abc", "web-1", "running", "t3.small"]],
    ["aws", "functions", ["resize", "nodejs22.x", "256 MB", "30 s"]],
    ["aws", "buckets", ["assets-bucket", "2025-05-05"]],
    [
      "aws",
      "databases",
      ["orders", "postgres", "16.2", "db.t3.micro", "available", "orders.example.internal"],
    ],
    [
      "gcloud",
      "instances",
      ["api-1", "europe-west1-b", "e2-small", "RUNNING", "10.1.0.2", "34.1.2.3"],
    ],
    ["gcloud", "functions", ["thumb", "europe-west1", "python312", "ACTIVE"]],
    ["gcloud", "buckets", ["acme-assets", "EU", "STANDARD"]],
    ["gcloud", "databases", ["pg-main", "POSTGRES_16", "europe-west1", "db-f1-micro", "RUNNABLE"]],
    ["az", "instances", ["vm-1", "rg-dev", "westeurope", "Standard_B2s", "VM running", "10.2.0.4"]],
    ["az", "functions", ["func-1", "rg-dev", "westeurope", "Running", "functionapp"]],
    ["az", "buckets", ["stdev1", "rg-dev", "westeurope", "StorageV2", "Standard_LRS"]],
    ["az", "databases", ["sql-dev", "rg-dev", "westeurope", "12.0", "Ready"]],
  ] as const)("%s %s as a table", async (provider, kind, cells) => {
    const h = start();
    const card = await h.call("cloud.list", { provider, kind });
    expect(card.rows[0]?.slice(0, cells.length)).toEqual([...cells]);
    expect(card.columns.length).toBe(card.rows[0]?.length);
    expect(card.meta.find((entry) => entry.key === "provider")?.value).toBe(provider);
  });

  it("limits rows and says how many there were", async () => {
    const h = start();
    const card = await h.call("cloud.list", { provider: "aws", kind: "instances", limit: 1 });
    expect(card).toMatchObject({ count: 2, truncated: true });
    expect(card.rows).toHaveLength(1);
    h.nextConfig({ rows: 1 });
    expect((await h.call("cloud.list", { provider: "aws", kind: "instances" })).rows).toHaveLength(
      1,
    );
  });

  it("uses the provider setting, else the first client found", async () => {
    const h = start({}, { gcloud: REPLIES.gcloud, az: REPLIES.az });
    expect((await h.call("cloud.list", { kind: "instances" })).rows[0]?.[0]).toBe("api-1");
    h.nextConfig({ provider: "az" });
    expect((await h.call("cloud.list", { kind: "instances" })).rows[0]?.[0]).toBe("vm-1");
  });

  it("says when no client is installed", async () => {
    const h = start({}, {});
    expect(await refusal(h.call("cloud.list", { kind: "instances" }))).toContain(
      "No cloud client found",
    );
    expect(await refusal(h.call("cloud.list", { provider: "aws", kind: "instances" }))).toContain(
      "aws is not installed",
    );
  });

  it("refuses an unknown kind and unknown arguments", async () => {
    const h = start();
    expect(await refusal(h.call("cloud.list", { provider: "aws", kind: "queues" }))).toContain(
      "kind is one of",
    );
    expect(
      await refusal(h.call("cloud.list", { provider: "aws", kind: "buckets", extra: 1 })),
    ).toContain("Unknown argument extra");
  });
});

describe("pins", () => {
  it("point the client at the pinned account and region", async () => {
    const h = start({
      awsProfile: "dev",
      awsRegion: "eu-west-1",
      gcloudProject: "acme-dev",
      gcloudConfiguration: "work",
      azureSubscription: "Dev Subscription",
    });
    await h.call("cloud.list", { provider: "aws", kind: "buckets" });
    await h.call("cloud.list", { provider: "gcloud", kind: "buckets" });
    await h.call("cloud.list", { provider: "az", kind: "buckets" });
    const seen = calls(h.dir).filter(
      (entry) => !["config", "account"].includes(entry.args[0] ?? ""),
    );
    expect(seen.map((entry) => entry.env)).toEqual([
      expect.objectContaining({ AWS_PROFILE: "dev", AWS_REGION: "eu-west-1", AWS_PAGER: "" }),
      expect.objectContaining({
        CLOUDSDK_CORE_PROJECT: "acme-dev",
        CLOUDSDK_ACTIVE_CONFIG_NAME: "work",
      }),
      expect.objectContaining({ AZURE_CORE_NO_COLOR: "true" }),
    ]);
    expect(seen[2]?.args).toContain("--subscription");
    expect(seen[2]?.args.at(-1)).toBe("Dev Subscription");
  });

  it("let a call choose where nothing is pinned, and refuse another account where one is", async () => {
    const h = start();
    await h.call("cloud.list", {
      provider: "aws",
      kind: "buckets",
      account: "other",
      region: "us-east-2",
    });
    expect(calls(h.dir).at(-1)?.env).toMatchObject({
      AWS_PROFILE: "other",
      AWS_REGION: "us-east-2",
    });
    h.nextConfig({ awsProfile: "dev", gcloudProject: "acme-dev" });
    expect(
      await refusal(h.call("cloud.list", { provider: "aws", kind: "buckets", account: "other" })),
    ).toContain("pinned to dev");
    expect(
      await refusal(
        h.call("cloud.list", { provider: "gcloud", kind: "buckets", account: "acme-prod" }),
      ),
    ).toContain("project is pinned to acme-dev");
    await h.call("cloud.list", { provider: "aws", kind: "buckets", account: "dev" });
  });

  it("refuse names that could pose as flags, and a region for Azure", async () => {
    const h = start();
    expect(
      await refusal(h.call("cloud.list", { provider: "aws", kind: "buckets", account: "--debug" })),
    ).toContain("account must be");
    expect(
      await refusal(
        h.call("cloud.list", { provider: "az", kind: "buckets", region: "westeurope" }),
      ),
    ).toContain("take no region");
  });
});

describe("cloud.describe", () => {
  it("shows every field of one item, found by name or id", async () => {
    const h = start();
    for (const name of ["web-1", "i-0abc"]) {
      const card = await h.call("cloud.describe", { provider: "aws", kind: "instances", name });
      expect(JSON.parse(card.text)).toMatchObject({
        InstanceId: "i-0abc",
        PrivateIpAddress: "10.0.0.4",
      });
    }
    const gcp = await h.call("cloud.describe", {
      provider: "gcloud",
      kind: "functions",
      name: "thumb",
    });
    expect(gcp.text).toContain("python312");
  });

  it("says when it is not there", async () => {
    const h = start();
    expect(
      await refusal(h.call("cloud.describe", { provider: "az", kind: "instances", name: "nope" })),
    ).toContain("No instance named nope (1 listed");
  });
});

describe("cloud.logs", () => {
  it("reads a Lambda's CloudWatch group", async () => {
    const h = start();
    const card = await h.call("cloud.logs", { provider: "aws", service: "resize", since: "30m" });
    expect(card.text).toContain("resized 3 images");
    expect(card.summary).toBe("3 log lines from resize (last 30m)");
    expect(lines(h.dir).at(-1)).toBe("aws logs tail /aws/lambda/resize --since 30m --format short");
  });

  it("reads Cloud Logging oldest first, with a filter built from the validated name", async () => {
    const h = start();
    const card = await h.call("cloud.logs", { provider: "gcloud", service: "thumb", tail: 2 });
    expect(card.text.split("\n")).toEqual([
      "2026-02-02T10:00:01Z ERROR thumbnail failed",
      "2026-02-02T10:00:02Z INFO newest line",
    ]);
    const call = calls(h.dir).at(-1);
    expect(call?.args).toContain(
      '(resource.labels.function_name="thumb" OR resource.labels.service_name="thumb")',
    );
    expect(call?.args).toContain("--freshness=1h");
    expect(
      await refusal(h.call("cloud.logs", { provider: "gcloud", service: 'x" OR true OR "y' })),
    ).toContain("service must be");
  });

  it("reads a function app's activity log by its resource id", async () => {
    const h = start();
    const card = await h.call("cloud.logs", { provider: "az", service: "func-1", since: "2h" });
    expect(card.text).toBe("2026-03-03T10:00:00Z Informational Restart Web App Succeeded");
    expect(calls(h.dir).at(-1)?.args).toEqual(
      expect.arrayContaining([
        "--resource-id",
        "/subscriptions/s/resourceGroups/rg-dev/providers/Microsoft.Web/sites/func-1",
        "--offset",
        "2h",
      ]),
    );
  });

  it("uses the logLines and logSince settings when the call gives none", async () => {
    const h = start({ logLines: 1, logSince: "3h" });
    const card = await h.call("cloud.logs", { provider: "aws", service: "resize" });
    expect(card.text).toBe("2026-01-02T10:00:02 END");
    expect(lines(h.dir).at(-1)).toContain("--since 3h");
  });
});

describe("cloud.query", () => {
  it("runs a read and echoes the exact command", async () => {
    const h = start();
    const card = await h.call("cloud.query", {
      command: "aws sts get-caller-identity --output json",
    });
    expect(card.text).toContain("111122223333");
    expect(card.meta[0]).toEqual({
      key: "command",
      value: "aws sts get-caller-identity --output json",
    });
  });

  it("refuses a change, a paid read and a secret read before anything runs", async () => {
    const h = start();
    for (const command of [
      "aws ec2 start-instances --instance-ids i-0def",
      "aws ce get-cost-and-usage",
      "aws dynamodb get-item --table-name t --key k",
    ])
      expect(await refusal(h.call("cloud.query", { command }))).toContain(
        "not on the read-only list",
      );
    expect(calls(h.dir)).toEqual([]);
  });

  it("refuses shell syntax and flags that pick another account", async () => {
    const h = start();
    expect(await refusal(h.call("cloud.query", { command: "aws s3 ls | wc -l" }))).toContain(
      "no shell",
    );
    expect(await refusal(h.call("cloud.query", { command: "aws s3 ls --profile prod" }))).toContain(
      "--profile is not accepted",
    );
    expect(calls(h.dir)).toEqual([]);
  });

  it("reports a client failure with its message and the sandbox that may have caused it", async () => {
    vi.stubEnv("SYPI_PLUGIN_SANDBOX_NOTE", "held by the sandbox");
    const h = start(
      {},
      { aws: [{ when: "s3 ls", code: 255, err: "An error occurred (AccessDenied)" }] },
    );
    expect(await refusal(h.call("cloud.query", { command: "aws s3 ls" }))).toMatch(
      /AccessDenied[^]*held by the sandbox/u,
    );
  });
});

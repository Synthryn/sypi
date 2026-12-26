import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CloudError } from "../src/config.ts";
import { app, calls, clients, cleanup, lines, refusal, REPLIES, type Replies } from "./helpers.ts";

afterEach(cleanup);
const STS = { when: "sts get-caller-identity", out: { Account: "111122223333" } };
const START = "aws ec2 start-instances --instance-ids i-0def";
const start = (config: Record<string, unknown> = {}, replies: Replies = REPLIES) => {
  const { dir, paths } = clients(replies);
  return { dir, ...app(paths, config) };
};

describe("cloud.run", () => {
  it("refuses a command the settings do not allow, and nothing reaches the client", async () => {
    const h = start();
    const message = await refusal(h.call("cloud.run", { command: START }));
    expect(message).toContain("allowCommands setting does not list it");
    expect(message).toContain('"aws ec2 start-instances"');
    expect(calls(h.dir)).toEqual([]);
  });

  it("runs an allowed command and echoes it exactly", async () => {
    const h = start({ allowCommands: ["aws ec2 start-instances"] });
    const card = await h.call("cloud.run", { command: START });
    expect(card.type).toBe("change");
    expect(card.summary).toBe(`ran ${START}`);
    expect(card.meta[0]).toEqual({ key: "command", value: START });
    expect(card.text).toContain("i-0def");
    expect(lines(h.dir).at(-1)).toBe("aws ec2 start-instances --instance-ids i-0def");
  });

  it("allows only what the pattern covers", async () => {
    const h = start({ allowCommands: ["aws ec2 start-instances"] });
    expect(
      await refusal(
        h.call("cloud.run", { command: "aws ec2 terminate-instances --instance-ids i-0def" }),
      ),
    ).toContain("does not list it");
    expect(calls(h.dir)).toEqual([]);
  });

  it("sends a read to cloud.query", async () => {
    const h = start({ allowCommands: [] });
    expect(await refusal(h.call("cloud.run", { command: "aws s3 ls" }))).toContain(
      "use cloud.query",
    );
  });

  it("applies the account and region parameters to the run", async () => {
    const h = start({ allowCommands: ["aws ec2 start-instances"] });
    await h.call("cloud.run", { command: START, account: "dev", region: "eu-west-1" });
    expect(calls(h.dir).at(-1)?.env).toMatchObject({ AWS_PROFILE: "dev", AWS_REGION: "eu-west-1" });
    expect(await refusal(h.call("cloud.run", { command: `${START} --profile prod` }))).toContain(
      "--profile is not accepted",
    );
  });

  it("refuses shell syntax, so a second command cannot ride along", async () => {
    const h = start({ allowCommands: ["aws"] });
    expect(await refusal(h.call("cloud.run", { command: `${START}; aws s3 rb s3://x` }))).toContain(
      "no shell",
    );
    expect(calls(h.dir)).toEqual([]);
  });

  it("reports a failed change as possibly landed unless the client refused it", async () => {
    const dropped = start(
      { allowCommands: ["aws ec2 start-instances"] },
      { aws: [STS, { when: "ec2 start-instances", code: 1, err: "connection reset" }] },
    );
    const unknown = await dropped
      .call("cloud.run", { command: START })
      .catch((error: unknown) => error);
    expect(unknown).toBeInstanceOf(CloudError);
    expect((unknown as CloudError).effects).toBe("unknown");
    const refused = start(
      { allowCommands: ["aws ec2 start-instances"] },
      {
        aws: [
          STS,
          {
            when: "ec2 start-instances",
            code: 254,
            err: "An error occurred (UnauthorizedOperation)",
          },
        ],
      },
    );
    const none = await refused
      .call("cloud.run", { command: START })
      .catch((error: unknown) => error);
    expect((none as CloudError).effects).toBe("none");
  });

  it("adds the Azure subscription to a change", async () => {
    const h = start(
      { allowCommands: ["az vm restart"], azureSubscription: "Dev Subscription" },
      { az: [...REPLIES.az, { when: "vm restart", out: "" }] },
    );
    await h.call("cloud.run", { command: "az vm restart --name vm-1 --resource-group rg-dev" });
    expect(lines(h.dir).at(-1)).toBe(
      "az vm restart --name vm-1 --resource-group rg-dev --subscription Dev Subscription",
    );
  });
});

describe("production accounts", () => {
  const prod = { allowCommands: ["aws ec2 start-instances"], awsProfile: "prod-main" };

  it("refuse a change unless the person confirms it", async () => {
    const h = start(prod);
    expect(await refusal(h.call("cloud.run", { command: START }))).toContain("did not confirm");
    expect(h.dialogs).toEqual([expect.stringContaining("prod-main")]);
    expect(lines(h.dir).filter((line) => line.includes("start-instances"))).toEqual([]);
    // The model cannot confirm for the person.
    await refusal(h.call("cloud.run", { command: START, allowProduction: true }));
    h.person.confirm = true;
    await h.call("cloud.run", { command: START });
    expect(lines(h.dir).filter((line) => line.includes("start-instances"))).toHaveLength(1);
  });

  it("follow productionMutations: never asks nobody, allow lifts the guard", async () => {
    const h = start({ ...prod, productionMutations: "never" });
    expect(await refusal(h.call("cloud.run", { command: START }))).toContain(
      'productionMutations is "never"',
    );
    h.nextConfig({ ...prod, productionMutations: "allow" });
    await h.call("cloud.run", { command: START });
    expect(h.dialogs).toEqual([]);
  });

  it.each([
    ["gcloud projects delete", "gcloud projects delete acme-prod"],
    ["gcloud run services delete", "gcloud run services delete projects/acme-prod/services/api"],
  ])("are also those the command names: %s", async (pattern, command) => {
    const replies = {
      gcloud: [
        { when: "config list", out: { core: { project: "dev-proj" } } },
        { when: "delete", out: "" },
      ],
    };
    const h = start({ allowCommands: [pattern] }, replies);
    expect(await refusal(h.call("cloud.run", { command }))).toContain("did not confirm");
    expect(h.dialogs).toHaveLength(1);
    expect(lines(h.dir).filter((line) => line.includes("delete"))).toEqual([]);
    const never = start({ allowCommands: [pattern], productionMutations: "never" }, replies);
    expect(await refusal(never.call("cloud.run", { command }))).toContain('is "never"');
  });

  it("follow productionPattern, also for a project learned from the client", async () => {
    const h = start(
      { allowCommands: ["gcloud compute instances delete"] },
      {
        gcloud: [
          { when: "config list", out: { core: { project: "acme-production" } } },
          { when: "compute instances delete", out: "" },
        ],
      },
    );
    expect(
      await refusal(h.call("cloud.run", { command: "gcloud compute instances delete vm-1" })),
    ).toContain("production account");
    h.nextConfig({
      allowCommands: ["gcloud compute instances delete"],
      productionPattern: "^never$",
    });
    await h.call("cloud.run", { command: "gcloud compute instances delete vm-1" });
  });
});

const gcloudOn = (project: string) => [
  { when: "config list", out: { core: { project, account: "a@x.test" } } },
  { when: "compute instances stop", out: "stopped" },
];

describe("the target of a change", () => {
  it("is read fresh and named to gcloud, so a switched configuration asks", async () => {
    const { dir, paths } = clients({ gcloud: gcloudOn("dev-proj") });
    const h = app(paths, { allowCommands: ["gcloud compute instances stop"] });
    const command = "gcloud compute instances stop vm1";
    await h.call("cloud.run", { command });
    expect(calls(dir).at(-1)?.env["CLOUDSDK_CORE_PROJECT"]).toBe("dev-proj");
    writeFileSync(
      join(dir, "bin", "fixtures", "gcloud.json"),
      JSON.stringify(gcloudOn("acme-prod")),
    );
    await refusal(h.call("cloud.run", { command }));
    expect(h.dialogs).toHaveLength(1);
    expect(lines(dir).filter((line) => line.includes("instances stop"))).toHaveLength(1);
  });
});

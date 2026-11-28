// Stand-ins for aws, gcloud and az for the cloud scenario: each answers from a fixture table
// (`when` is the start of the arguments) and appends every call to <dir>/calls.log as one JSON line.
// `installFakeClouds(dir)` writes the three executables and returns their paths.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SOURCE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = path.dirname(process.argv[1]);
const prog = path.basename(process.argv[1]);
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "calls.log"), JSON.stringify({ prog, args, profile: process.env.AWS_PROFILE ?? "" }) + "\\n");
const table = JSON.parse(fs.readFileSync(path.join(dir, "fixtures", prog + ".json"), "utf8"));
const line = args.join(" ");
const hit = table.find((entry) => line.startsWith(entry.when));
if (!hit) { process.stderr.write("unmatched: " + line + "\\n"); process.exit(2); }
process.stdout.write(typeof hit.out === "string" ? hit.out : JSON.stringify(hit.out));
`;

const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
const FIXTURES = {
  aws: [
    {
      when: "sts get-caller-identity",
      out: { Account: "111122223333", Arn: "arn:aws:iam::111122223333:user/dev" },
    },
    {
      when: "ec2 describe-instances",
      out: {
        Reservations: [
          {
            Instances: [
              {
                InstanceId: "i-0abc",
                InstanceType: "t3.small",
                State: { Name: "running" },
                Placement: { AvailabilityZone: "eu-west-1a" },
                PrivateIpAddress: "10.0.0.4",
                LaunchTime: ago(5),
                Tags: [{ Key: "Name", Value: "web-1" }],
              },
              {
                InstanceId: "i-0def",
                InstanceType: "t3.large",
                State: { Name: "stopped" },
                Placement: { AvailabilityZone: "eu-west-1b" },
                Tags: [{ Key: "Name", Value: "batch-1" }],
              },
            ],
          },
        ],
      },
    },
    {
      when: "logs tail /aws/lambda/resize",
      out: "2026-01-02T10:00:00 START\n2026-01-02T10:00:01 resized 3 images\n2026-01-02T10:00:02 END\n",
    },
    { when: "configure list-profiles", out: "default\nprod-main\n" },
    { when: "ec2 start-instances", out: { StartingInstances: [{ InstanceId: "i-0def" }] } },
  ],
  gcloud: [
    { when: "config list", out: { core: { account: "dev@example.com", project: "acme-dev" } } },
  ],
  az: [
    {
      when: "account show",
      out: { name: "Dev Subscription", id: "0000", user: { name: "dev@example.com" } },
    },
  ],
};

/** Writes the fakes into `dir` and returns their paths by client name. */
export function installFakeClouds(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "fixtures"), { recursive: true });
  const paths = {};
  for (const [name, table] of Object.entries(FIXTURES)) {
    paths[name] = join(dir, name);
    writeFileSync(paths[name], SOURCE);
    chmodSync(paths[name], 0o755);
    writeFileSync(join(dir, "fixtures", `${name}.json`), JSON.stringify(table));
  }
  return paths;
}

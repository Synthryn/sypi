import { describe, expect, it } from "vitest";
import { isAllowed, isRead, matches, parse, tokenize } from "../src/command.ts";
import { configuration, isProduction } from "../src/config.ts";

const config = configuration({});
const read = (line: string, settings: Record<string, unknown> = {}) =>
  isRead(configuration(settings), parse(line));

describe("tokenize", () => {
  it("splits on spaces and keeps quoted values whole", () => {
    expect(
      tokenize(`aws ec2 describe-instances --filters "Name=tag:Name,Values=a b" 'x y'`),
    ).toEqual(["aws", "ec2", "describe-instances", "--filters", "Name=tag:Name,Values=a b", "x y"]);
    expect(tokenize(`az vm list --query "[?name=='a;b']"`).at(-1)).toBe("[?name=='a;b']");
  });

  it.each([
    "aws s3 ls | head",
    "aws s3 ls > out",
    "aws s3 ls; rm -rf x",
    "aws s3 ls $(whoami)",
    "aws s3 ls `id`",
    "aws s3 ls &",
  ])("refuses shell syntax in %s", (line) => {
    expect(() => tokenize(line)).toThrow("there is no shell");
  });

  it("refuses an unclosed quote", () => {
    expect(() => tokenize(`aws s3 ls "x`)).toThrow("unclosed quote");
  });
});

describe("parse", () => {
  it("names the provider and the leading words, and re-joins the line", () => {
    const command = parse(`aws ec2 describe-instances --filters "Name=x y"`);
    expect(command).toMatchObject({ provider: "aws", lead: ["ec2", "describe-instances"] });
    expect(command.line).toBe(`aws ec2 describe-instances --filters "Name=x y"`);
  });

  it.each([
    ["", "command is required"],
    ["kubectl get pods", "starts with the client"],
    ["aws --debug s3 ls", "Name the service first"],
    ["aws s3 ls --profile other", "--profile is not accepted"],
    ["aws s3 ls --region=us-east-1", "--region is not accepted"],
    ["gcloud compute instances list --project=other", "--project is not accepted"],
    ["gcloud compute instances list --impersonate-service-account=a@b", "not accepted"],
    ["az vm list --subscription other", "--subscription is not accepted"],
    ["az vm list -s other", "-s is not accepted"],
  ])("refuses %j", (line, message) => {
    expect(() => parse(line)).toThrow(message);
  });
});

describe("matches", () => {
  it("compares the leading words, with * standing for any characters", () => {
    const command = parse("aws ec2 terminate-instances --instance-ids i-1");
    expect(matches("aws ec2 terminate-instances", command)).toBe(true);
    expect(matches("aws ec2 *-instances", command)).toBe(true);
    expect(matches("aws ec2", command)).toBe(true);
    expect(matches("aws ec2 start-instances", command)).toBe(false);
    expect(matches("aws s3", command)).toBe(false);
    expect(matches("gcloud ec2", command)).toBe(false);
    expect(matches("aws ec2 terminate-instances i-1 extra", command)).toBe(false);
  });
});

describe("what only reads", () => {
  it.each([
    "aws sts get-caller-identity",
    "aws ec2 describe-instances --output json",
    "aws s3 ls s3://bucket",
    "aws logs tail /aws/lambda/x --since 1h",
    "gcloud compute instances list --format=json",
    "gcloud config list",
    `gcloud logging read "severity>=ERROR" --limit=5`,
    "az account show",
    "az vm list -d",
    "az storage account list",
  ])("accepts %s", (line) => {
    expect(read(line)).toBe(true);
  });

  it.each([
    "aws ec2 terminate-instances --instance-ids i-1",
    "aws s3 rm s3://bucket/key",
    "gcloud compute instances delete vm-1",
    "gcloud compute ssh list",
    "gcloud compute instances list-tags x",
    "az vm delete --name x",
    "az vm run-command invoke --name x",
  ])("refuses %s", (line) => {
    expect(read(line)).toBe(false);
  });

  it.each(["aws ce get-cost-and-usage"])("refuses %s although it reads", (line) => {
    expect(read(line)).toBe(false);
  });

  it("follows the readCommands and blockedReads settings", () => {
    expect(read("gcloud bigquery datasets list")).toBe(false);
    expect(
      read("gcloud bigquery datasets list", { readCommands: ["gcloud bigquery datasets list"] }),
    ).toBe(true);
    expect(read("aws ec2 describe-instances", { blockedReads: ["aws ec2 describe-*"] })).toBe(
      false,
    );
    expect(read("aws ce get-cost-and-usage", { blockedReads: [] })).toBe(true);
  });

  it("allows a change only when allowCommands lists it", () => {
    const line = parse("aws ec2 start-instances --instance-ids i-1");
    expect(isAllowed(config, line)).toBe(false);
    expect(isAllowed(configuration({ allowCommands: ["aws ec2 start-*"] }), line)).toBe(true);
    expect(isAllowed(configuration({ allowCommands: ["aws ec2 stop-*"] }), line)).toBe(false);
  });
});

describe("abbreviated flags", () => {
  it.each([
    "aws ec2 describe-instances --prof prod",
    "aws ec2 describe-instances --reg=eu-west-1",
    "aws ec2 describe-instances --endpoint http://x",
    "aws ec2 describe-instances --p x",
    "az vm list --sub other",
    "az vm list --subscript=other",
    "az vm list -sother",
  ])("refuses %s", (line) => {
    expect(() => parse(line)).toThrow("is not accepted");
  });

  it.each([
    "aws ec2 describe-instances --page-size 5",
    "aws ec2 describe-instances --region-names x",
    "az vm list --show-details",
  ])("accepts %s", (line) => {
    expect(() => parse(line)).not.toThrow();
  });
});

describe("the default production pattern", () => {
  it.each([
    "acmeprod",
    "myproduction",
    "proddb",
    "prodeu",
    "acme-prd",
    "acme-live",
    "product-dev",
    "reproduce",
  ])("matches %s", (name) => expect(isProduction(config, name)).toBe(true));
  it.each(["delivery", "nonprod", "dev-proj", "staging", "sandbox"])("leaves %s alone", (name) =>
    expect(isProduction(config, name)).toBe(false),
  );
});

it.each([
  "aws kms decrypt --ciphertext-blob abc",
  "aws rds generate-db-auth-token --hostname db --port 5432 --username u",
  "aws cognito-idp admin-initiate-auth --user-pool-id p",
  "gcloud beta secrets versions access 1 --secret=s",
  "gcloud services api-keys get-key-string k",
  "aws lambda list-functions",
  "aws codebuild batch-get-projects --names p",
  "aws emr get-cluster-session-credentials --cluster-id c",
  "aws lakeformation get-temporary-glue-table-credentials --table-arn a",
  "aws bedrock-agentcore get-resource-api-key --resource-credential-provider-name n",
])("never runs %s, which returns a secret", (line) => {
  expect(() => parse(line)).toThrow("returns credentials or secrets");
});

it.each([
  "gcloud beta --format=json secrets versions access 1 --secret=s",
  "gcloud alpha --quiet storage cp gs://b/o /tmp/o",
  "gcloud beta",
])("refuses %s: the service must follow the release track", (line) => {
  expect(() => parse(line)).toThrow("Name the service first");
});

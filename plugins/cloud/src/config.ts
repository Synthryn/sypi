export const PROVIDERS = ["aws", "gcloud", "az"] as const;
export type Provider = (typeof PROVIDERS)[number];
const MUTATIONS = ["call", "never", "allow"] as const;
type MutationPolicy = (typeof MUTATIONS)[number];

/** Package settings (Settings > Plugins tab > Package settings > Cloud settings); every field is optional. */
export interface Configuration {
  /** The program names or paths of the three clients; nothing is downloaded. */
  readonly aws: string;
  readonly gcloud: string;
  readonly az: string;
  /** Folders searched for the clients before the usual install folders. */
  readonly path: readonly string[];
  /** Which provider the panel, the status line and calls without `provider` use; auto is the first one found. */
  readonly provider: "auto" | Provider;
  /** Pins: every call runs as this AWS profile / region, GCP project / region / configuration, Azure subscription. */
  readonly awsProfile: string;
  readonly awsRegion: string;
  readonly gcloudProject: string;
  readonly gcloudRegion: string;
  readonly gcloudConfiguration: string;
  readonly azureSubscription: string;
  /** A regular expression (case-insensitive) an account, project or subscription matches to count as production. */
  readonly productionPattern: string;
  /** `call`: the person is asked before a change on production; `never`: refused; `allow`: no guard. */
  readonly productionMutations: MutationPolicy;
  /** Commands `cloud.run` may execute at all: words with `*` wildcards, such as `aws ec2 start-instances`. */
  readonly allowCommands: readonly string[];
  /** Extra read-only commands `cloud.query` accepts, in the same form. */
  readonly readCommands: readonly string[];
  /** Commands `cloud.query` refuses although they read (paid, or they return secrets). */
  readonly blockedReads: readonly string[];
  /** Seconds a client call may run before it is stopped. */
  readonly timeoutSeconds: number;
  /** Rows a table result holds. */
  readonly rows: number;
  /** Characters of one cell kept. */
  readonly cellChars: number;
  /** Characters of a text result (describe, logs, command output) kept. */
  readonly outputChars: number;
  /** Log lines `cloud.logs` returns when the call gives no tail. */
  readonly logLines: number;
  /** How far back `cloud.logs` reads when the call gives no `since` (such as 30m, 2h, 1d). */
  readonly logSince: string;
  /** Rows of the resource table in the panel. */
  readonly panelRows: number;
  /** Seconds the identity behind the status line and the production check is remembered. */
  readonly identitySeconds: number;
  /** Show the account in the status line. */
  readonly statusSegment: boolean;
  /** The status segment's text; {provider}, {account} and {region} are replaced. */
  readonly statusFormat: string;
  /** Draw the status segment in the danger colour on a production account. */
  readonly statusTone: boolean;
}

export const DEFAULTS: Configuration = {
  aws: "aws",
  gcloud: "gcloud",
  az: "az",
  path: [],
  provider: "auto",
  awsProfile: "",
  awsRegion: "",
  gcloudProject: "",
  gcloudRegion: "",
  gcloudConfiguration: "",
  azureSubscription: "",
  productionPattern: "(?<!(?:^|[^a-z])non[-_]?)prod(uction)?|^live|(^|[^a-z])(prd|live)([^a-z]|$)",
  productionMutations: "call",
  allowCommands: [],
  readCommands: [],
  blockedReads: [
    "aws ce",
    "aws cloudwatch get-metric-data",
    "aws s3api get-object",
    "aws dynamodb get-item",
    "aws dynamodb batch-get-item",
    "aws secretsmanager get-secret-value",
    "aws ssm get-parameter*",
    "aws ssm get-parameters-by-path",
    "aws ecr get-login-password",
    "aws ecr get-authorization-token",
    "aws sts get-session-token",
    "aws sts get-federation-token",
    "aws eks get-token",
    "aws codeartifact get-authorization-token",
    "aws ec2 get-password-data",
    "aws lightsail get-*key*",
  ],
  timeoutSeconds: 30,
  rows: 50,
  cellChars: 120,
  outputChars: 8000,
  logLines: 100,
  logSince: "1h",
  panelRows: 12,
  identitySeconds: 120,
  statusSegment: true,
  statusFormat: "{provider} {account}",
  statusTone: true,
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  timeoutSeconds: [1, 600],
  rows: [1, 200],
  cellChars: [10, 300],
  outputChars: [500, 16000],
  logLines: [1, 2000],
  panelRows: [1, 60],
  identitySeconds: [0, 86400],
};
const TEXTS = [
  "aws",
  "gcloud",
  "az",
  "awsProfile",
  "awsRegion",
  "gcloudProject",
  "gcloudRegion",
  "gcloudConfiguration",
  "azureSubscription",
  "productionPattern",
  "statusFormat",
  "logSince",
] as const;
const BOOLEANS = ["statusSegment", "statusTone"] as const;
const LISTS = ["path", "allowCommands", "readCommands", "blockedReads"] as const;
const KNOWN = [
  ...Object.keys(RANGES),
  ...TEXTS,
  ...BOOLEANS,
  ...LISTS,
  "provider",
  "productionMutations",
];

/** No leading dash, so a name cannot pose as a flag; an Azure subscription name may hold spaces. */
export const ACCOUNT = /^[A-Za-z0-9_][A-Za-z0-9_.:@ /-]{0,127}$/u;
export const REGION = /^[a-z0-9][a-z0-9-]{1,40}$/u;
export const SINCE = /^\d{1,4}[mhd]$/u;
/** A command pattern: the client name, then words in which `*` stands for any characters. */
const PATTERN = /^(aws|gcloud|az)( [A-Za-z0-9_.:/@*-]+)*$/u;

const fail = (why: string) => new Error(`Invalid cloud configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) throw fail(`unknown ${key}`);
  const config = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    NumberKey,
    readonly [number, number],
  ][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    config[key] = given;
  }
  for (const key of TEXTS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.includes("\0") || given.length > 1024)
      throw fail(`${key} must be text of at most 1024 characters`);
    config[key] = given;
  }
  for (const key of BOOLEANS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    config[key] = given;
  }
  for (const key of LISTS) {
    const given = input[key];
    if (given === undefined) continue;
    if (
      !Array.isArray(given) ||
      given.length > 64 ||
      given.some((item) => typeof item !== "string")
    )
      throw fail(`${key} must be a list of up to 64 texts`);
    config[key] = given;
  }
  const provider = input["provider"];
  if (provider !== undefined) {
    const chosen = ["auto" as const, ...PROVIDERS].find((name) => name === provider);
    if (chosen === undefined) throw fail(`provider is one of auto, ${PROVIDERS.join(", ")}`);
    config["provider"] = chosen;
  }
  const policy = input["productionMutations"];
  if (policy !== undefined) {
    const chosen = MUTATIONS.find((name) => name === policy);
    if (chosen === undefined) throw fail(`productionMutations is one of ${MUTATIONS.join(", ")}`);
    config["productionMutations"] = chosen;
  }
  for (const program of [config.aws, config.gcloud, config.az])
    if (/\s/u.test(program) || program === "")
      throw fail("a client must be a program name or path");
  for (const folder of config.path)
    if (!folder.startsWith("/")) throw fail("path must be a list of absolute folders");
  for (const [key, check, hint] of [
    ["awsProfile", ACCOUNT, "an AWS profile name"],
    ["gcloudProject", ACCOUNT, "a project id"],
    ["gcloudConfiguration", ACCOUNT, "a configuration name"],
    ["azureSubscription", ACCOUNT, "a subscription name or id"],
    ["awsRegion", REGION, "a region such as eu-west-1"],
    ["gcloudRegion", REGION, "a region such as europe-west1"],
    ["logSince", SINCE, "a duration such as 30m, 2h or 1d"],
  ] as const) {
    const given = config[key];
    if (given !== "" && !check.test(given)) throw fail(`${key} must be ${hint}`);
  }
  for (const key of ["allowCommands", "readCommands", "blockedReads"] as const)
    for (const pattern of config[key])
      if (!PATTERN.test(pattern))
        throw fail(
          `${key} holds "${pattern}": write the client name, then words (aws ec2 start-*)`,
        );
  try {
    isProduction(config, "");
  } catch {
    throw fail("productionPattern must be a valid regular expression");
  }
  return config;
}

/** Whether `text` (the labels of an account) names a production one under the settings. */
export const isProduction = (config: Configuration, text: string): boolean =>
  config.productionPattern !== "" && new RegExp(config.productionPattern, "iu").test(text);

/** A refusal or failure with a message for the model; `effects` says whether a change may have landed. */
export class CloudError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}

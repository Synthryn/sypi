import { CloudError, PROVIDERS, type Configuration, type Provider } from "./config.ts";

/** A command line as the plugin runs it: the client, its arguments and the leading words that name the operation. */
export interface Command {
  readonly provider: Provider;
  readonly args: readonly string[];
  /** The arguments before the first flag: the service and operation (and any positional values). */
  readonly lead: readonly string[];
  /** The line, re-joined so an approval and a result show exactly what runs. */
  readonly line: string;
}

const SHELL = /[|&;<>`$()\n\r]/u;
const MAX_TOKENS = 64;
const MAX_TOKEN = 1000;

/** Words, `'single'` and `"double"` quotes with `\` escapes inside double quotes; there is no shell, so no expansion. */
export function tokenize(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let open = false;
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const char = line.charAt(i);
    if (quote === undefined) {
      if (char === "'" || char === '"') {
        quote = char;
        open = true;
      } else if (/\s/u.test(char)) {
        if (open) out.push(current);
        current = "";
        open = false;
      } else {
        if (SHELL.test(char))
          throw new CloudError(
            `"${char}" is shell syntax, and there is no shell: one command, no pipes, redirects or substitutions. Put it in quotes if it belongs to a value.`,
          );
        current += char;
        open = true;
      }
    } else if (char === quote) quote = undefined;
    else if (char === "\\" && quote === '"' && i + 1 < line.length) current += line.charAt(++i);
    else current += char;
  }
  if (quote !== undefined) throw new CloudError("The command has an unclosed quote.");
  if (open) out.push(current);
  return out;
}

/** Flags that would pick another account, endpoint or print credentials; the call's account and region parameters replace them. */
const REFUSED: Readonly<Record<Provider, readonly string[]>> = {
  aws: [
    "--profile",
    "--region",
    "--endpoint-url",
    "--debug",
    "--ca-bundle",
    "--no-verify-ssl",
    "--no-sign-request",
  ],
  gcloud: [
    "--project",
    "--account",
    "--configuration",
    "--billing-project",
    "--impersonate-service-account",
    "--access-token-file",
    "--log-http",
    "--verbosity",
    "--trace-token",
  ],
  az: ["--subscription", "-s", "--debug", "--verbose"],
};

/** Operations that hand back credentials, keys or stored secrets: refused whatever the settings allow. */
const SECRETS = [
  "aws secretsmanager get-secret-value",
  "aws secretsmanager batch-get-secret-value",
  "aws ssm get-parameter*",
  "aws redshift get-cluster-credentials*",
  "aws redshift-serverless get-credentials",
  "aws lightsail get-relational-database-master-user-password",
  "aws lightsail get-instance-access-details",
  "aws lightsail download-default-key-pair",
  "aws ecr* get-login-password",
  "aws ecr* get-authorization-token",
  "aws codeartifact get-authorization-token",
  "aws apigateway get-api-key*",
  "aws appsync list-api-keys",
  "aws cognito-idp describe-user-pool-client",
  "aws cognito-identity get-credentials-for-identity",
  "aws cognito-identity get-open-id-token*",
  "aws sso get-role-credentials",
  "aws sts get-session-token",
  "aws sts get-federation-token",
  "aws sts assume-role*",
  "aws iam create-access-key",
  "aws eks get-token",
  "aws connect get-federation-token",
  "aws iam create-service-specific-credential",
  "aws apigateway get-usage-plan-key*",
  "gcloud config get-value *password*",
  "aws location describe-key",
  "aws s3control get-data-access",
  "aws snowball get-job-unlock-code",
  "aws snowball get-job-manifest",
  "aws iam reset-service-specific-credential",
  "aws kms decrypt",
  "aws kms generate-data-key*",
  "aws rds generate-db-auth-token",
  "aws dsql generate-db-*",
  "aws ec2 create-key-pair",
  "aws iot create-keys-and-certificate",
  "aws apigateway create-api-key",
  "aws appsync create-api-key",
  "aws cognito-idp *initiate-auth",
  "aws gamelift get-instance-access",
  "aws lambda get-function",
  "aws lambda get-function-configuration",
  "aws ecs describe-task-definition",
  "aws ec2 get-password-data",
  "aws ec2 describe-instance-attribute",
  "aws glue get-connection*",
  "aws configure export-credentials",
  "aws configure get",
  "gcloud secrets versions access",
  "gcloud auth print-access-token",
  "gcloud auth print-identity-token",
  "gcloud auth application-default print-access-token",
  "gcloud config config-helper",
  "gcloud sql generate-login-token",
  "gcloud services api-keys get-key-string",
  // Whatever the service, an operation named after a secret answers with one. `describe-*` and
  // `list-*` of these names return metadata and stay allowed.
  "aws * get-*credentials*",
  "aws * get-*token*",
  "aws * get-*api-key*",
  "aws * get-*password",
  // Function, build and app settings carry environment variables, where keys are commonly kept.
  "aws lambda list-functions",
  "aws lambda list-versions-by-function",
  "aws codebuild batch-get-projects",
  "aws amplify get-app",
  "aws amplify list-apps",
  "gcloud iam service-accounts keys create",
  "az keyvault secret show",
  "az keyvault secret download",
  "az account get-access-token",
  "az storage account keys",
  "az storage account show-connection-string",
  "az acr credential",
  "az acr login",
  "az aks get-credentials",
  "az cosmosdb keys",
  "az cosmosdb list-keys",
  "az cosmosdb list-connection-strings",
  "az redis list-keys",
  "az functionapp keys",
  "az functionapp config appsettings",
  "az webapp config appsettings",
  "az webapp config connection-string",
  "az webapp deployment list-publishing-profiles",
];
/**
 * Reads whose answer is known to hold metadata alone, so it may be projected or reformatted. Every
 * other read answers with its whole JSON, where secrets are masked by key (see `mask.ts`).
 */
const METADATA = [
  "aws sts get-caller-identity",
  "aws configure list-profiles",
  "aws s3 ls",
  "aws s3api list-buckets",
  "aws s3api list-objects*",
  "aws ec2 describe-availability-zones",
  "aws ec2 describe-images",
  "aws ec2 describe-instances",
  "aws ec2 describe-regions",
  "aws ec2 describe-security-groups",
  "aws ec2 describe-subnets",
  "aws ec2 describe-volumes",
  "aws ec2 describe-vpcs",
  "aws rds describe-db-instances",
  "aws logs describe-log-groups",
  "aws logs describe-log-streams",
  "aws iam list-policies",
  "aws iam list-roles",
  "aws iam list-users",
  "aws ecs list-*",
  "aws eks list-clusters",
  "aws eks describe-cluster",
  "aws ecr describe-repositories",
  "aws ecr describe-images",
  "aws ecr list-images",
  "aws dynamodb list-tables",
  "aws dynamodb describe-table",
  "aws sqs list-queues",
  "aws sns list-topics",
  "aws elbv2 describe-load-balancers",
  "aws elbv2 describe-target-*",
  "aws route53 list-hosted-zones",
  "aws route53 list-resource-record-sets",
  "gcloud auth list",
  "gcloud projects list",
  "gcloud projects describe",
  ...["disks", "networks", "firewall-rules", "instance-groups", "zones", "regions"].flatMap(
    (noun) => [`gcloud compute ${noun} list`, `gcloud compute ${noun} describe`],
  ),
  "gcloud storage ls",
  "gcloud storage buckets list",
  "gcloud storage buckets describe",
  "gcloud sql instances list",
  "gcloud sql instances describe",
  "gcloud sql databases list",
  "gcloud iam service-accounts list",
  "gcloud iam service-accounts describe",
  "gcloud pubsub topics list",
  "gcloud pubsub topics describe",
  "gcloud secrets list",
  "az account show",
  "az account list",
  "az account list-locations",
  "az vm list",
  "az acr list",
  "az redis list",
  "az cosmosdb list",
  "az cosmosdb show",
  "az resource list",
  "az storage account list",
  "az storage account show",
  "az sql server list",
  "az sql server show",
  "az sql db list",
  "az sql db show",
  "az network vnet list",
  "az network vnet show",
  "az network nsg list",
  "az network nsg show",
  "az network public-ip list",
  "az network public-ip show",
  "az postgres flexible-server list",
  "az postgres flexible-server show",
  "az mysql flexible-server list",
  "az mysql flexible-server show",
  "az appservice plan list",
  "az appservice plan show",
  "az role assignment list",
];

/** Reads that answer with logged text: it has no keys to mask, only the patterns of secrets. */
const LOG_TEXT = ["aws logs tail", "aws logs filter-log-events", "gcloud functions logs read"];

export const isLogText = (command: Command): boolean => some(LOG_TEXT, command);

/** aws operations whose last word names a local file they write. */
const OUTFILE =
  /^(get-object(-torrent)?|select-object-content|invoke(-\w+)*|get-export|get-job-output|get-snapshot-block|get-media(-for-fragment-list)?|get-clip)$/u;
const COPIES: Readonly<Record<string, string>> = {
  "aws s3 cp": "s3://",
  "aws s3 mv": "s3://",
  "aws s3 sync": "s3://",
  "gcloud storage cp": "gs://",
  "gcloud storage mv": "gs://",
  "gcloud storage rsync": "gs://",
};
const LOCAL = [
  "gcloud compute scp",
  "gcloud compute copy-files",
  "az storage blob upload*",
  "az storage blob download*",
  "az storage file upload*",
  "az storage file download*",
];

/** The words of `pattern` appear in this order, the first one as the service, even with flags between. */
function names(pattern: string, provider: Provider, args: readonly string[]): boolean {
  const [program, service, ...words] = pattern.split(" ");
  if (program !== provider || !glob(service ?? "").test(args[0] ?? "")) return false;
  let from = 1;
  return words.every((word) => {
    const re = glob(word);
    const found = args.findIndex((arg, index) => index >= from && re.test(arg));
    from = found + 1;
    return found >= 0;
  });
}

function refuseSecretsAndFiles(provider: Provider, given: readonly string[]) {
  // `gcloud beta secrets ...` is the same operation as `gcloud secrets ...`.
  const track = provider === "gcloud" && (given[0] === "alpha" || given[0] === "beta");
  const args = track ? given.slice(1) : given;
  if (track && (args[0] === undefined || args[0].startsWith("-")))
    throw new CloudError(
      `Name the service first (gcloud ${given[0]} <service> ...): a flag before it could change what runs.`,
    );
  const secret = SECRETS.find((pattern) => names(pattern, provider, args));
  if (secret)
    throw new CloudError(
      `${secret} returns credentials or secrets: the cloud plugin never runs it.`,
    );
  for (const token of args) {
    const flag = token.startsWith("-") ? (token.split("=")[0] ?? "") : "";
    if (
      /fileb?:\/\/|(^|=)@/iu.test(token) ||
      /-files?$/u.test(flag) ||
      // A whole request read from a document the approval line does not show.
      (provider === "aws" && flag.length > 2 && flag.startsWith("--cli-input")) ||
      (flag.length > 2 && "--body".startsWith(flag)) ||
      (provider === "az" && (flag === "-f" || (flag.length > 2 && "--file".startsWith(flag))))
    )
      throw new CloudError(
        `${flag || "An argument"} reads or writes a local file: pass the value itself.`,
      );
  }
  if (
    provider === "az" &&
    args[0] === "vm" &&
    args.some(
      (token) =>
        token === "-u" || (token.startsWith("--inc") && "--include-user-data".startsWith(token)),
    )
  )
    throw new CloudError(
      "--include-user-data returns secrets: the cloud plugin never asks for it.",
    );
  const copies = Object.entries(COPIES).find(([pattern]) => names(pattern, provider, args));
  if (
    LOCAL.some((pattern) => names(pattern, provider, args)) ||
    (copies && args.filter((token) => token.startsWith(copies[1])).length < 2) ||
    (provider === "aws" && args.some((token, index) => index > 0 && OUTFILE.test(token)))
  )
    throw new CloudError("This command reads or writes a local file, which the plugin refuses.");
}

/**
 * The arguments to run a read with, and whether its answer has to be JSON. Unless it is known to
 * hold metadata alone or is logged text, a read is asked for as JSON and refused with a flag that
 * projects or reformats it.
 */
export function readArgs(command: Command): {
  readonly args: readonly string[];
  readonly json: boolean;
} {
  const { provider, args } = command;
  // Only the words before the first flag name an operation for certain.
  if (some(METADATA, command) || isLogText(command)) return { args, json: false };
  const format = provider === "gcloud" ? "--format" : "--output";
  // aws and az accept any start of a flag's name.
  const is = (name: string, flag: string) =>
    name === flag || (provider !== "gcloud" && name.length > 2 && flag.startsWith(name));
  let asked = false;
  for (const [index, token] of args.entries()) {
    const [name = "", attached] = token.split(/=(.*)/su);
    const short = provider === "az" && name.startsWith("-o") ? name.slice(2) : undefined;
    let refused = is(name, provider === "gcloud" ? "--flatten" : "--query") ? name : undefined;
    if (is(name, format) || short !== undefined) {
      asked = true;
      if ((short || attached || args[index + 1]) !== "json") refused = token;
    }
    if (refused !== undefined)
      throw new CloudError(
        `${refused} is not accepted here: this answer can hold secrets, which are masked only in its whole JSON. Leave out --query, --output, --format and --flatten and read the fields from the JSON.`,
      );
  }
  if (asked) return { args, json: true };
  const added = provider === "gcloud" ? ["--format=json"] : ["--output", "json"];
  const end = args.indexOf("--");
  return {
    args: end < 0 ? [...args, ...added] : [...args.slice(0, end), ...added, ...args.slice(end)],
    json: true,
  };
}

const quoted = (token: string) => (/^[\w./:@=+,%-]+$/u.test(token) ? token : JSON.stringify(token));

/**
 * A refused flag, or (aws and az accept abbreviations) any start of one, including an ambiguous one.
 * gcloud accepts none. az also takes a short flag's value attached (`-sNAME`).
 */
const refused = (provider: Provider, name: string) =>
  REFUSED[provider].includes(name) ||
  (provider !== "gcloud" &&
    name.length > 2 &&
    name.startsWith("--") &&
    REFUSED[provider].some((flag) => flag.startsWith(name))) ||
  (provider === "az" && name.startsWith("-s"));

/** Parses `aws ec2 describe-instances --output json`; refuses what could not run as written. */
export function parse(line: unknown): Command {
  if (typeof line !== "string" || line.trim() === "") throw new CloudError("command is required");
  const tokens = tokenize(line);
  const program = tokens[0];
  if (tokens.length > MAX_TOKENS + 1 || tokens.some((token) => token.length > MAX_TOKEN))
    throw new CloudError(`A command holds at most ${MAX_TOKENS} words of ${MAX_TOKEN} characters.`);
  if (tokens.some((token) => token.includes("\0"))) throw new CloudError("Invalid command");
  if (!(PROVIDERS as readonly (string | undefined)[]).includes(program))
    throw new CloudError(`A command starts with the client: ${PROVIDERS.join(", ")}.`);
  const provider = program as Provider;
  const args = tokens.slice(1);
  if (args[0] === undefined || args[0].startsWith("-"))
    throw new CloudError(
      `Name the service first (${provider} <service> ...): a flag before it could change what runs.`,
    );
  for (const token of args) {
    const name = token.split("=")[0] ?? "";
    if (refused(provider, name))
      throw new CloudError(
        `${name} is not accepted: use the account and region parameters of the call (they honour the settings' pins).`,
      );
  }
  refuseSecretsAndFiles(provider, args);
  const stop = args.findIndex((token) => token.startsWith("-"));
  return {
    provider,
    args,
    lead: stop < 0 ? args : args.slice(0, stop),
    line: lineOf(provider, args),
  };
}

export const lineOf = (provider: Provider, args: readonly string[]) =>
  [provider, ...args].map(quoted).join(" ");

const glob = (word: string) =>
  new RegExp(`^${word.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&").replaceAll("*", ".*")}$`, "u");

/** Whether `pattern` (client name, then words with `*`) matches the start of the command. */
export function matches(pattern: string, command: Command): boolean {
  const [program, ...words] = pattern.trim().split(/\s+/u);
  if (program !== command.provider || words.length > command.lead.length) return false;
  return words.every((word, index) => glob(word).test(command.lead[index] ?? ""));
}

const some = (patterns: readonly string[], command: Command) =>
  patterns.some((pattern) => matches(pattern, command));

/** `<prefix> <verb>` for each verb. */
const verbs = (prefix: string, ...list: string[]) => list.map((verb) => `${prefix} ${verb}`);
const SHOW = ["list", "show"];

/** What every client lets `cloud.query` run: operations that only read. */
const READS: readonly string[] = [
  "aws * describe-*",
  "aws * list-*",
  "aws * get-*",
  "aws * lookup-*",
  "aws * batch-get-*",
  "aws * head-*",
  "aws s3 ls",
  "aws logs tail",
  "aws logs filter-log-events",
  "gcloud config list",
  "gcloud config get-value",
  "gcloud auth list",
  ...verbs("gcloud projects", "list", "describe"),
  ...["instances", "disks", "networks", "firewall-rules", "instance-groups"].flatMap((noun) =>
    verbs(`gcloud compute ${noun}`, "list", "describe"),
  ),
  "gcloud compute zones list",
  "gcloud compute regions list",
  ...verbs("gcloud functions", "list", "describe"),
  "gcloud functions logs read",
  ...["services", "revisions", "jobs"].flatMap((noun) =>
    verbs(`gcloud run ${noun}`, "list", "describe"),
  ),
  ...verbs("gcloud sql instances", "list", "describe"),
  "gcloud sql databases list",
  ...verbs("gcloud storage buckets", "list", "describe"),
  "gcloud storage ls",
  "gcloud logging read",
  ...verbs("gcloud container clusters", "list", "describe"),
  ...verbs("gcloud iam service-accounts", "list", "describe"),
  ...verbs("gcloud pubsub topics", "list", "describe"),
  "gcloud pubsub subscriptions list",
  "gcloud secrets list",
  "az account show",
  "az account list",
  "az account list-locations",
  ...["vm", "functionapp", "webapp", "aks", "cosmosdb", "acr", "redis", "resource"].flatMap(
    (group) => verbs(`az ${group}`, ...SHOW),
  ),
  ...verbs("az storage account", ...SHOW),
  ...verbs("az sql server", ...SHOW),
  ...verbs("az sql db", ...SHOW),
  ...verbs("az network vnet", ...SHOW),
  ...verbs("az network nsg", ...SHOW),
  ...verbs("az network public-ip", ...SHOW),
  ...verbs("az postgres flexible-server", ...SHOW),
  ...verbs("az mysql flexible-server", ...SHOW),
  ...verbs("az appservice plan", ...SHOW),
  "az role assignment list",
  "az monitor activity-log list",
  "az monitor app-insights query",
  "az monitor log-analytics query",
];

export const isRead = (config: Configuration, command: Command): boolean =>
  !some(config.blockedReads, command) &&
  (some(READS, command) || some(config.readCommands, command));

export const isAllowed = (config: Configuration, command: Command): boolean =>
  some(config.allowCommands, command);

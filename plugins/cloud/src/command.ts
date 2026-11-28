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
  aws: ["--profile", "--region", "--endpoint-url", "--debug", "--ca-bundle", "--no-verify-ssl"],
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

const quoted = (token: string) => (/^[\w./:@=+,%-]+$/u.test(token) ? token : JSON.stringify(token));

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
    if (REFUSED[provider].includes(name))
      throw new CloudError(
        `${name} is not accepted: use the account and region parameters of the call (they honour the settings' pins).`,
      );
  }
  const stop = args.findIndex((token) => token.startsWith("-"));
  return {
    provider,
    args,
    lead: stop < 0 ? args : args.slice(0, stop),
    line: [provider, ...args].map(quoted).join(" "),
  };
}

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
export const READS: readonly string[] = [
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

/** Whether the command only reads and is not on the blocked list. */
export const isRead = (config: Configuration, command: Command): boolean =>
  !some(config.blockedReads, command) &&
  (some(READS, command) || some(config.readCommands, command));

/** Whether the settings allow `cloud.run` to execute the command. */
export const isAllowed = (config: Configuration, command: Command): boolean =>
  some(config.allowCommands, command);

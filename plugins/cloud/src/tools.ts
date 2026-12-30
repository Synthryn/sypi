import { plural } from "@synthryn/sypi/sdk/host";
import {
  argumentsOf,
  MAX_ROWS,
  required,
  tableCard,
  text,
  textCard,
  whole,
  type Args,
  type Card,
} from "./card.ts";
import { locate, NOUN, run, type Wanted, type Where } from "./cli.ts";
import { isAllowed, isLogText, isRead, lineOf, parse, readArgs, type Command } from "./command.ts";
import {
  ACCOUNT,
  CloudError,
  PROVIDERS,
  REGION,
  SINCE,
  type Configuration,
  type Provider,
  isProduction,
} from "./config.ts";
import type { Identities, Identity, Target } from "./identity.ts";
import { maskJson, maskText } from "./mask.ts";
import { KINDS, LOGS, SHAPES, type Kind } from "./shapes.ts";

export interface Call {
  readonly config: Configuration;
  readonly signal: AbortSignal | undefined;
  readonly identities: Identities;
  /** Asks the person in a host dialog; false when they refuse or nobody can answer. */
  readonly confirm?: (title: string, message: string) => Promise<boolean>;
}

const TARGET_KEYS = ["provider", "account", "region"];
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:@/-]{0,255}$/u;

export const detected = (config: Configuration): Provider[] =>
  PROVIDERS.filter((provider) => locate(config, provider) !== undefined);

/** The provider a call names, else the setting's, else the first client found. */
export function providerOf(config: Configuration, given: unknown): Provider {
  if (given !== undefined) {
    if (typeof given !== "string" || !(PROVIDERS as readonly string[]).includes(given))
      throw new CloudError(`provider is one of ${PROVIDERS.join(", ")}`);
    return given as Provider;
  }
  const found = config.provider === "auto" ? detected(config)[0] : config.provider;
  if (found === undefined)
    throw new CloudError(
      `No cloud client found: install ${PROVIDERS.join(", ")} (any of them) or set its path in the package settings.`,
    );
  return found;
}

const wanted = (args: Args): Wanted => ({
  account: text(args, "account", ACCOUNT, "a profile, project or subscription name"),
  region: text(args, "region", REGION, "a region such as eu-west-1"),
});

/** Where a result came from: the provider, the account as the client names it, the region. */
const via = (target: Target) => [
  { key: "provider", value: target.where.provider },
  {
    key: NOUN[target.where.provider],
    value: target.identity.production
      ? `${target.identity.label} (production)`
      : target.identity.label,
  },
  ...(target.identity.region === "" ? [] : [{ key: "region", value: target.identity.region }]),
];

async function lookup(call: Call, args: Args, provider: Provider, fresh = false) {
  return call.identities.target(call.config, provider, wanted(args), call.signal, fresh);
}

/** Asks AWS who the profile signs in as, so the account id is current and can be judged too. */
async function callerIdentity(call: Call, { where, identity }: Target): Promise<Identity> {
  const ran = await run(call.config, where, ["sts", "get-caller-identity", "--output", "json"], {
    signal: call.signal,
  });
  const who: unknown = JSON.parse(ran.stdout || "{}");
  const claim = (key: string): unknown =>
    typeof who === "object" && who !== null ? Reflect.get(who, key) : undefined;
  const account = claim("Account");
  const arn = claim("Arn");
  return call.identities.remember(call.config, where, {
    ...identity,
    account: typeof account === "string" ? account : "",
    user: typeof arn === "string" ? arn : "",
  });
}

/** az commands that have no subscription to be told. */
const NO_SUBSCRIPTION = ["account", "ad", "config", "configure", "devops", "extension"];

/** The target with what was just judged named explicitly, so a changed client setting cannot move it. */
function held({ where, identity }: Target, command: Command): Where {
  if (where.account !== undefined) return where;
  if (where.provider === "gcloud" && identity.label) return { ...where, account: identity.label };
  if (
    where.provider === "az" &&
    identity.account &&
    !NO_SUBSCRIPTION.includes(command.args[0] ?? "")
  )
    return { ...where, account: identity.account };
  return where;
}

/** cloud.whoami: who each client acts as, signed in or not. */
export async function whoami(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, TARGET_KEYS);
  const explicit =
    args["provider"] === undefined ? undefined : providerOf(call.config, args["provider"]);
  if (explicit === undefined && (args["account"] !== undefined || args["region"] !== undefined))
    throw new CloudError("Name the provider to use account or region.");
  const { config } = call;
  const rows = await Promise.all(
    (explicit ? [explicit] : PROVIDERS).map(async (provider): Promise<string[]> => {
      if (locate(config, provider) === undefined)
        return [provider, "not installed", "", "", "", ""];
      try {
        const target = await lookup(call, args, provider);
        let { identity } = target;
        if (provider === "aws") identity = await callerIdentity(call, target);
        return [
          provider,
          identity.label,
          identity.account,
          identity.user,
          identity.region,
          identity.production ? "production" : "",
        ];
      } catch (error) {
        return [
          provider,
          "not signed in",
          "",
          error instanceof Error ? error.message : String(error),
          "",
          "",
        ];
      }
    }),
  );
  return tableCard(
    "whoami",
    "client",
    { columns: ["Provider", "Account", "Id", "Signed in as", "Region", "Guard"], rows },
    config,
    MAX_ROWS,
    [
      { key: "production pattern", value: config.productionPattern || "none" },
      { key: "changes", value: `${config.allowCommands.length} command patterns allowed` },
    ],
  );
}

const kindOf = (args: Args): Kind => {
  const kind = args["kind"];
  if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind))
    throw new CloudError(`kind is one of ${KINDS.join(", ")}`);
  return kind as Kind;
};

/** The items of a kind as the client reports them, and where they came from. */
export async function items(call: Call, provider: Provider, kind: Kind, args: Args) {
  const target = await lookup(call, args, provider);
  const shape = SHAPES[provider][kind];
  const ran = await run(call.config, target.where, shape.args, { signal: call.signal });
  return { target, shape, found: shape.items(JSON.parse(ran.stdout || "null")) };
}

export async function list(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, [...TARGET_KEYS, "kind", "limit"]);
  const provider = providerOf(call.config, args["provider"]);
  const kind = kindOf(args);
  const { target, shape, found } = await items(call, provider, kind, args);
  return tableCard(
    kind,
    kind.replace(/s$/u, ""),
    { columns: [...shape.columns], rows: found.map(shape.row) },
    call.config,
    whole(args, "limit", 1, MAX_ROWS) ?? call.config.rows,
    via(target),
  );
}

export async function describe(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, [...TARGET_KEYS, "kind", "name"]);
  const provider = providerOf(call.config, args["provider"]);
  const kind = kindOf(args);
  const name = required(args, "name", NAME, "a resource name or id");
  const { target, shape, found } = await items(call, provider, kind, args);
  const item = found.find((entry) => shape.names(entry).includes(name));
  if (item === undefined)
    throw new CloudError(
      `No ${kind.replace(/s$/u, "")} named ${name} (${found.length} listed; try cloud.list).`,
    );
  return textCard(
    "describe",
    `${kind.replace(/s$/u, "")} ${name}`,
    JSON.stringify(maskJson(item), null, 2),
    call.config,
    via(target),
  );
}

export async function logs(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, [...TARGET_KEYS, "service", "since", "tail"]);
  const { config } = call;
  const provider = providerOf(config, args["provider"]);
  const service = required(args, "service", NAME, "a function or service name");
  if (provider === "gcloud" && !/^[A-Za-z0-9_-]{1,63}$/u.test(service))
    throw new CloudError(
      "service must be a function or Cloud Run service name (letters, digits, - and _).",
    );
  const since = text(args, "since", SINCE, "a duration such as 30m, 2h or 1d") ?? config.logSince;
  const tail = whole(args, "tail", 1, 2000) ?? config.logLines;
  let shape;
  let target: Target;
  if (provider === "az") {
    const found = await items(call, provider, "functions", args);
    target = found.target;
    const id = found.found.find((entry) => found.shape.names(entry).includes(service))?.["id"];
    if (typeof id !== "string")
      throw new CloudError(`No function app named ${service} (try cloud.list).`);
    shape = LOGS.az(id, since, tail);
  } else {
    target = await lookup(call, args, provider);
    shape = provider === "aws" ? LOGS.aws(service, since) : LOGS.gcloud(service, since, tail);
  }
  const ran = await run(config, target.where, shape.args, { signal: call.signal });
  const lines = shape.lines(ran.stdout).slice(-tail);
  return textCard(
    "logs",
    `${plural(lines.length, "log line")} from ${service} (last ${since})`,
    maskText(lines.join("\n")),
    config,
    via(target),
    true,
  );
}

/** A JSON answer with its secret values hidden; any other text as it is. */
function masked(stdout: string): string {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return stdout;
  }
  const clean = maskJson(json);
  return clean === json ? stdout : JSON.stringify(clean, null, 2);
}

const output = (
  type: string,
  summary: string,
  stdout: string,
  stderr: string,
  call: Call,
  target: Target,
  line: string,
) =>
  textCard(type, summary, masked(stdout.trim()) || stderr.trim(), call.config, [
    { key: "command", value: line },
    ...via(target),
  ]);

/** cloud.query: any command that only reads, never one that changes. */
export async function query(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, ["command", "account", "region"]);
  const command = parse(args["command"]);
  if (!isRead(call.config, command))
    throw new CloudError(
      `${command.line} is not on the read-only list (or is blocked because it is paid or returns secrets): nothing ran. A change goes through cloud.run, which only runs commands the settings allow and asks every time.`,
    );
  const asked = readArgs(command);
  const target = await lookup(call, args, command.provider);
  const ran = await run(call.config, target.where, asked.args, { signal: call.signal });
  // An answer that was to be masked and is no JSON is not shown.
  if (asked.json && ran.stdout.trim() !== "") {
    try {
      JSON.parse(ran.stdout);
    } catch {
      throw new CloudError(`${command.line} did not answer with JSON: its output is withheld.`);
    }
  }
  const line = lineOf(command.provider, asked.args);
  const stdout = isLogText(command) ? maskText(ran.stdout) : ran.stdout;
  return output("query", `ran ${line}`, stdout, ran.stderr, call, target, line);
}

/** cloud.run: a command that may change things, only when the settings allow it, and the person approves this call. */
export async function change(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, ["command", "account", "region"]);
  const { config } = call;
  const command = parse(args["command"]);
  if (!isAllowed(config, command)) {
    const hint = `${command.provider} ${command.lead.slice(0, 2).join(" ")}`;
    throw new CloudError(
      isRead(config, command)
        ? `${command.line} only reads: use cloud.query.`
        : `${command.line} may change things and the allowCommands setting does not list it: nothing ran. The user can add a pattern such as "${hint}" to allowCommands.`,
    );
  }
  // Read now, not from the cache: the client's own settings may have changed since the last call.
  let target = await lookup(call, args, command.provider, true);
  const policy = config.productionMutations;
  if (policy !== "allow" && command.provider === "aws") {
    target = { ...target, identity: await callerIdentity(call, target) };
  }
  // A command can name another project, subscription or resource than the selected account.
  const named = command.args.find((arg) => isProduction(config, arg));
  if ((target.identity.production || named !== undefined) && policy !== "allow") {
    const what = target.identity.production
      ? `${target.identity.label} is a production account (it matches productionPattern)`
      : `The command names "${named}", which matches productionPattern,`;
    if (policy === "never")
      throw new CloudError(`${what} and productionMutations is "never": nothing ran.`);
    const confirmed = await call.confirm?.(
      target.identity.production
        ? `Change production account ${target.identity.label}?`
        : `Change a production target from ${target.identity.label}?`,
      command.line,
    );
    if (!confirmed)
      throw new CloudError(`${what} and the user did not confirm this change: nothing ran.`);
  }
  const ran = await run(config, held(target, command), command.args, {
    signal: call.signal,
    writes: true,
  });
  return output(
    "change",
    `ran ${command.line}`,
    ran.stdout,
    ran.stderr,
    call,
    target,
    command.line,
  );
}

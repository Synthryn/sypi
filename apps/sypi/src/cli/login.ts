import { sypiHome } from "../config/home.ts";
import { configFrom } from "../config/schema.ts";
import { remoteOrigin, routeSettingsOf } from "../features/models/login-route.ts";
import type { ModelsSource, ProviderEntry, SignInAccount } from "../runtime/models.ts";
import { fill } from "../text/template.ts";
import {
  openSettings,
  processIo,
  splitFlags,
  whereFrom,
  WHERE_FLAGS,
  type Io,
  type Where,
} from "./shared-io.ts";

const LOGIN_USAGE = "usage: sypi --login [provider] [--account <name>] [--model <id>]\n";
const LOGOUT_USAGE = "usage: sypi --logout [provider [account]]\n";

const isYes = (answer: string): boolean => /^y(es)?$/iu.test(answer.trim());

async function chooseProvider(
  io: Io,
  providers: readonly ProviderEntry[],
  named: string | undefined,
): Promise<ProviderEntry | undefined> {
  if (named !== undefined) {
    const found = providers.find((p) => `${p.id}:${p.flow}` === named || p.id === named);
    if (found === undefined) {
      io.err(
        `sypi: no provider "${named}"; choose one of: ${providers.map((p) => p.id).join(", ")}\n`,
      );
    }
    return found;
  }
  providers.forEach((p, i) => io.out(`${i + 1}. ${p.label} (${p.id}, ${p.flow})\n`));
  const answer = (await io.ask("Provider number or id: ")).trim();
  const found = providers[Number(answer) - 1] ?? providers.find((p) => p.id === answer);
  if (found === undefined) io.err("sypi: no such provider\n");
  return found;
}

async function signIn(
  io: Io,
  source: ModelsSource,
  provider: ProviderEntry,
  config: ReturnType<typeof configFrom>["models"],
  chosen: { account?: string | undefined; model?: string | undefined },
): Promise<string | undefined> {
  if (provider.refusal !== undefined)
    return fill(config.refusal, {
      provider: provider.label,
      reason: provider.refusal,
    });
  for (const note of provider.notes ?? []) io.out(`${note}\n`);
  const agent = provider.flow === "agent";
  const accountId = chosen.account ?? config.signInAccounts[provider.id] ?? config.defaultAccount;
  let model = chosen.model ?? config.signInModels[provider.id] ?? provider.models?.[0]?.id ?? "";
  // A key or keyless server starts on the first model it lists; a subscription on its provider's
  // default, and its own listing offers the rest afterwards.
  const startsOnDefault =
    agent ||
    provider.modelAfterSignIn === true ||
    provider.flow === "api-key" ||
    provider.flow === "cloud" ||
    provider.flow === "keyless";
  if (model === "" && !startsOnDefault) model = (await io.ask("Model: ")).trim();
  if (model === "" && !startsOnDefault) return config.modelRequired;

  let optionsJson = "";
  const named = routeSettingsOf(provider);
  if (named !== null) {
    const route: Record<string, string> = {};
    for (const name of named) {
      if (name === "confirm") continue;
      route[name] =
        config.signInUrls[provider.id] !== undefined && name === "url"
          ? (config.signInUrls[provider.id] ?? "")
          : (await io.ask(`${name}: `)).trim();
    }
    const origin = remoteOrigin(provider, route["url"]);
    route["confirm"] = "";
    if (origin !== undefined) {
      const known = provider.accounts.some(
        (a) => a.accountId === accountId && a.confirmed === origin,
      );
      if (!known && !isYes(await io.ask(`Prompts will be sent to ${origin}. Allow? [y/N] `)))
        return "nothing was stored";
      route["confirm"] = origin;
    }
    optionsJson = JSON.stringify({ route });
  }
  const account: SignInAccount = {
    accountId,
    model: agent && model === "" ? "default" : model,
    optionsJson,
  };

  if (agent && source.agent !== undefined) {
    const found = await source.agent(provider, "status");
    if (!found.ok) return found.reason;
    if (found.state === "missing") {
      const shown = await source.agent(provider, "disclose");
      if (!shown.ok) return shown.reason;
      const d = shown.disclosure;
      if (d === undefined) return "the release could not be shown";
      io.out(
        [
          `${provider.label} signs in through its own agent program, which SyPi would download:`,
          `  version ${d.version} (${d.platform}), ${d.sizeBytes === null ? "size unknown" : `${d.sizeBytes} bytes`}`,
          `  from ${d.sourceUrl}`,
          `  sha256 ${d.sha256}`,
          `  ${d.verification}`,
          `  installs to ${d.location}; ${d.runs}; ${d.executes}`,
          "",
        ].join("\n"),
      );
      if (!isYes(await io.ask("Download and install it? [y/N] "))) return "nothing was downloaded";
      const installed = await source.agent(provider, "install", {
        version: d.version,
        sha256: d.sha256,
      });
      if (!installed.ok) return installed.reason;
      if (installed.state !== "installed" || installed.disclosure !== undefined)
        return installed.reason ?? "the release changed; run the command again to review it";
    }
  }

  const takesKey = provider.flow === "api-key" || provider.flow === "cloud";
  if (takesKey || provider.flow === "keyless") {
    const key = takesKey ? await io.ask(`${provider.label} key: `, true) : "";
    if (takesKey && key === "" && !provider.secretOptional) return config.keyRequired;
    const result = await source.apiKey(provider, account, key);
    if (!result.ok) return result.reason;
    io.out(
      `${fill(takesKey ? config.keySavedDone : config.signedInDone, { provider: provider.label })}\n`,
    );
    return undefined;
  }

  const begun = await source.begin(provider, account);
  if (!begun.ok) return begun.reason;
  const { challenge } = begun;
  io.out(`Open ${challenge.url}\n`);
  if (challenge.userCode !== undefined) io.out(`and enter the code ${challenge.userCode}\n`);
  let code = "";
  if (provider.flow === "oauth") {
    code = (await io.ask("Paste the code or address the browser shows: ")).trim();
    if (code === "") {
      await source.cancel(challenge.loginId);
      return "no code was entered; nothing was stored";
    }
  } else io.out("Waiting for approval...\n");
  const finished = await source.finish(challenge.loginId, code);
  if (!finished.ok) return finished.reason;
  io.out(`${fill(config.signedInDone, { provider: provider.label })}\n`);
  return undefined;
}

async function withModels<T>(
  io: Io,
  stateDirectory: string | undefined,
  where: Where,
  work: (source: ModelsSource, config: ReturnType<typeof configFrom>["models"]) => Promise<T>,
): Promise<T> {
  const settings = openSettings(io, where);
  const config = configFrom(settings, sypiHome(io.env)).models;
  settings.close();
  const connection = await io.models(stateDirectory, where);
  const { source } = connection;
  try {
    return await work(source, config);
  } finally {
    await connection.close();
  }
}

export async function run(args: readonly string[], io: Io = processIo()): Promise<number> {
  const parsed = splitFlags(
    args,
    ["--account", "--model", "--state-directory", ...WHERE_FLAGS],
    [],
  );
  if (typeof parsed === "string" || parsed.positional.length > 1) {
    io.err(
      `sypi --login: ${typeof parsed === "string" ? parsed : "too many arguments"}\n${LOGIN_USAGE}`,
    );
    return 2;
  }
  try {
    return await withModels(
      io,
      parsed.values.get("--state-directory"),
      whereFrom(parsed.values),
      async (source, config) => {
        const listing = await source.providers();
        if (!listing.ok) {
          io.err(`sypi: ${listing.reason}\n`);
          return 1;
        }
        if (listing.storageWarning !== undefined) io.out(`${listing.storageWarning}\n`);
        const provider = await chooseProvider(io, listing.providers, parsed.positional[0]);
        if (provider === undefined) return 1;
        const chosen = {
          account: parsed.values.get("--account"),
          model: parsed.values.get("--model"),
        };
        const problem = await signIn(io, source, provider, config, chosen);
        if (problem !== undefined) io.err(`sypi: ${problem}\n`);
        return problem === undefined ? 0 : 1;
      },
    );
  } catch (error) {
    io.err(`sypi --login: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

export async function logout(args: readonly string[], io: Io = processIo()): Promise<number> {
  const parsed = splitFlags(args, ["--state-directory", ...WHERE_FLAGS], []);
  if (typeof parsed === "string" || parsed.positional.length > 2) {
    io.err(
      `sypi --logout: ${typeof parsed === "string" ? parsed : "too many arguments"}\n${LOGOUT_USAGE}`,
    );
    return 2;
  }
  try {
    return await withModels(
      io,
      parsed.values.get("--state-directory"),
      whereFrom(parsed.values),
      async (source, config) => {
        const listing = await source.providers();
        if (!listing.ok) {
          io.err(`sypi: ${listing.reason}\n`);
          return 1;
        }
        const named = parsed.positional[0];
        const label = parsed.positional[1];
        const accounts = listing.providers
          .filter((p) => named === undefined || p.id === named)
          .flatMap((provider) =>
            provider.accounts
              .filter((account) => label === undefined || account.accountId === label)
              .map((account) => ({ provider, account })),
          );
        if (accounts.length === 0) {
          io.err(
            `sypi: ${
              named === undefined
                ? "not signed in to anything"
                : `not signed in to ${named}${label === undefined ? "" : ` as ${label}`}`
            }\n`,
          );
          return 1;
        }
        let targets = accounts;
        const only = accounts.length === 1 && named === undefined ? accounts[0] : undefined;
        if (only !== undefined) {
          if (!io.interactive) {
            io.err(`sypi: name the provider to sign out of: sypi --logout ${only.provider.id}\n`);
            return 1;
          }
          const answer = await io.ask(
            `Sign out of ${only.provider.label} (${only.account.accountId})? [y/N] `,
          );
          if (!/^y(es)?$/iu.test(answer.trim())) return 1;
        }
        if (accounts.length > 1 && label === undefined) {
          accounts.forEach(({ provider, account }, i) =>
            io.out(`${i + 1}. ${provider.label}: ${account.accountId}\n`),
          );
          const answer = (await io.ask("Number to sign out of (or all): ")).trim();
          const one = accounts[Number(answer) - 1];
          if (answer !== "all" && one === undefined) {
            io.err("sypi: no such account\n");
            return 1;
          }
          targets = one === undefined ? accounts : [one];
        }
        let code = 0;
        for (const { provider, account } of targets) {
          const result = await source.signOut(account.credentialId);
          if (result.ok) {
            const text =
              provider.flow === "agent" ? config.agentSignedOutDone : config.signedOutDone;
            io.out(`${fill(text, { provider: provider.label })}\n`);
          } else {
            io.err(`sypi: ${result.reason}\n`);
            code = 1;
          }
        }
        return code;
      },
    );
  } catch (error) {
    io.err(`sypi --logout: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

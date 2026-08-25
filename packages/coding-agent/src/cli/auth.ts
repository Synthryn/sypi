import type { AuthEvent, AuthInteraction, CredentialInfo } from "@synthryn/sypi-ai";
import chalk from "chalk";
import { getAgentDir } from "../config.ts";
import { parseArgs } from "./args.ts";
import { formatCommandHelp } from "../core/command-manifest.ts";
import { ModelRuntime } from "../core/model-runtime.ts";
import { profileAuthPaths } from "../core/profile-auth.ts";
import { resolveEffectiveProfile } from "../core/profile.ts";

type OutputFormat = "text" | "json";

type AuthCommand =
  | {
      readonly kind: "login";
      readonly provider: string;
      readonly apiKey: string;
      readonly output: OutputFormat;
    }
  | { readonly kind: "list"; readonly output: OutputFormat }
  | { readonly kind: "logout"; readonly provider: string; readonly output: OutputFormat };

export class AuthCommandError extends Error {}

function withoutGlobalProfile(args: readonly string[]): string[] {
  const result: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--profile") {
      index += 1;
      continue;
    }
    if (arg?.startsWith("--profile=")) continue;
    if (arg !== undefined) result.push(arg);
  }
  return result;
}

function takeValue(args: readonly string[], index: number, option: string): string {
  const value = args[index + 1];
  if (value === undefined || value.length === 0 || value.startsWith("--")) {
    throw new AuthCommandError(`${option} requires a value`);
  }
  return value;
}

function parseOutput(args: readonly string[]): {
  readonly output: OutputFormat;
  readonly remaining: string[];
} {
  const remaining: string[] = [];
  let output: OutputFormat = "text";
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (arg === "--mode") {
      const value = takeValue(args, index, arg);
      if (value !== "text" && value !== "json") {
        throw new AuthCommandError(`--mode must be text or json; received "${value}"`);
      }
      output = value;
      index++;
      continue;
    }
    if (arg.startsWith("--mode=")) {
      const value = arg.slice("--mode=".length);
      if (value !== "text" && value !== "json") {
        throw new AuthCommandError(`--mode must be text or json; received "${value}"`);
      }
      output = value;
      continue;
    }
    remaining.push(arg);
  }
  return { output, remaining };
}

export function isAuthHelp(args: readonly string[]): boolean {
  const normalizedArgs = withoutGlobalProfile(args);
  return (
    normalizedArgs[0] === "auth" &&
    (normalizedArgs.length === 1 ||
      normalizedArgs[1] === "help" ||
      normalizedArgs[1] === "--help" ||
      normalizedArgs[1] === "-h")
  );
}

// Shares the manifest-driven Usage: block with `sypi auth --help` so the bare
// `sypi auth` invocation, caught here before the flag-triggered help path, reads
// the same as every other help surface in the CLI.
export function printAuthHelp(): void {
  const help = formatCommandHelp(["auth"]);
  if (help !== undefined) process.stdout.write(`${help}\n`);
}

export function parseAuthCommand(args: readonly string[]): AuthCommand | undefined {
  const normalizedArgs = withoutGlobalProfile(args);
  if (normalizedArgs[0] !== "auth" || isAuthHelp(normalizedArgs)) return undefined;
  const action = normalizedArgs[1];
  // Credential printing has its own dispatcher; defer before parsing options.
  if (action === "print-api-key" || action === "print-bearer-token") return undefined;
  const { output, remaining } = parseOutput(normalizedArgs.slice(2));
  if (action === "list") {
    if (remaining.length !== 0) throw new AuthCommandError("auth list accepts no arguments");
    return { kind: "list", output };
  }
  if (action === "logout") {
    if (remaining.length !== 1)
      throw new AuthCommandError("auth logout requires exactly one provider");
    const provider = remaining[0];
    if (provider === undefined)
      throw new AuthCommandError("auth logout requires exactly one provider");
    return { kind: "logout", provider, output };
  }
  if (action !== "login") {
    throw new AuthCommandError(
      `Unknown auth command "${action ?? ""}". Use login, list, logout, print-api-key, or print-bearer-token.`,
    );
  }

  let provider: string | undefined;
  let apiKey: string | undefined;
  for (let index = 0; index < remaining.length; index++) {
    const arg = remaining[index];
    if (arg === undefined) continue;
    if (arg === "--api-key") {
      apiKey = takeValue(remaining, index, arg);
      index++;
      continue;
    }
    if (arg.startsWith("--api-key=")) {
      apiKey = arg.slice("--api-key=".length);
      if (apiKey.length === 0) throw new AuthCommandError("--api-key requires a value");
      continue;
    }
    if (provider === undefined && !arg.startsWith("--")) {
      provider = arg;
      continue;
    }
    throw new AuthCommandError(`Unexpected auth login argument "${arg}"`);
  }
  if (provider === undefined) throw new AuthCommandError("auth login requires a provider");
  if (apiKey === undefined) throw new AuthCommandError("auth login requires --api-key <key>");
  return { kind: "login", provider, apiKey, output };
}

function sortCredentials(entries: readonly CredentialInfo[]): CredentialInfo[] {
  return [...entries].toSorted((left, right) =>
    left.providerId < right.providerId ? -1 : left.providerId > right.providerId ? 1 : 0,
  );
}

function writeJson(value: object): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function writeCredentials(entries: readonly CredentialInfo[], output: OutputFormat): void {
  const credentials = sortCredentials(entries).map(({ providerId, type }) => ({
    provider: providerId,
    type,
  }));
  if (output === "json") {
    writeJson({ schemaVersion: 1, credentials });
    return;
  }
  if (credentials.length === 0) {
    process.stdout.write("No stored credentials\n");
    return;
  }
  for (const credential of credentials)
    process.stdout.write(`${credential.provider}\t${credential.type}\n`);
}

function apiKeyInteraction(apiKey: string): AuthInteraction {
  return {
    prompt: async (prompt) => {
      if (prompt.type !== "secret") {
        throw new AuthCommandError(
          "auth login only supports API-key providers with one secret prompt",
        );
      }
      return apiKey;
    },
    notify: (_event: AuthEvent) => {},
  };
}

function writeAction(
  provider: string,
  action: "configured" | "removed",
  output: OutputFormat,
): void {
  if (output === "json") {
    writeJson({ schemaVersion: 1, provider, status: action });
    return;
  }
  process.stdout.write(`${action} ${provider}\n`);
}

/** Run noninteractive credential commands through ModelRuntime's credential boundary. */
export async function runAuthCommand(args: readonly string[]): Promise<boolean> {
  if (isAuthHelp(args)) {
    printAuthHelp();
    return true;
  }

  let command: AuthCommand | undefined;
  try {
    command = parseAuthCommand(args);
  } catch (error) {
    const message =
      error instanceof AuthCommandError ? error.message : "Failed to parse auth command";
    process.stderr.write(`${chalk.red(`Error: ${message}`)}\n`);
    process.exitCode = 2;
    return true;
  }
  if (command === undefined) return false;

  try {
    const agentDir = getAgentDir();
    const requestedProfile = parseArgs([...args]).profile;
    const profileName =
      requestedProfile ??
      resolveEffectiveProfile({ cwd: process.cwd(), agentDir, projectTrusted: false }).name;
    const authPaths = profileAuthPaths(agentDir, profileName);
    const runtime = await ModelRuntime.create({
      allowModelNetwork: false,
      authPath: authPaths.authPath,
      modelsPath: authPaths.modelsPath,
    });
    switch (command.kind) {
      case "list":
        writeCredentials(await runtime.listCredentials(), command.output);
        break;
      case "login":
        await runtime.login(command.provider, "api_key", apiKeyInteraction(command.apiKey));
        writeAction(command.provider, "configured", command.output);
        break;
      case "logout":
        await runtime.logout(command.provider);
        writeAction(command.provider, "removed", command.output);
        break;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to update credentials";
    process.stderr.write(`${chalk.red(`Error: ${message}`)}\n`);
    process.exitCode = 1;
  }
  return true;
}

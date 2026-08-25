import chalk from "chalk";
import { getAgentDir } from "../config.ts";
import { formatCommandHelp, resolveCommandInvocation } from "../core/command-manifest.ts";
import { SettingsManager } from "../core/settings-manager.ts";
import { runMcpServeCommand } from "./mcp-serve.ts";
import { resolveRunCommand } from "./run-command.ts";
import { runSessionCommand } from "./session-commands.ts";
import { getProfileSessionDirPath } from "../core/session-manager.ts";
import { resolveEffectiveProfile } from "../core/profile.ts";

type StartupCommandRoute = { kind: "continue"; args: string[] } | { kind: "handled" };

function normalizeHelpAlias(args: readonly string[]): string[] | undefined {
  if (args[0] !== "help") return undefined;
  return args.length === 1 ? ["--help"] : [...args.slice(1), "--help"];
}

export async function routeStartupCommand(args: readonly string[]): Promise<StartupCommandRoute> {
  const runCommand = resolveRunCommand(args);
  if (runCommand.kind === "error") {
    process.stderr.write(`${chalk.red(`Error: ${runCommand.message}`)}\n`);
    process.exitCode = 2;
    return { kind: "handled" };
  }

  let normalizedArgs = args;
  if (runCommand.kind === "success") {
    if (runCommand.command.cwd !== undefined) {
      try {
        process.chdir(runCommand.command.cwd);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Unable to change working directory";
        process.stderr.write(`${chalk.red(`Error: ${message}`)}\n`);
        process.exitCode = 2;
        return { kind: "handled" };
      }
    }
    normalizedArgs = runCommand.command.args;
  }

  const helpAlias = normalizeHelpAlias(normalizedArgs);
  if (helpAlias !== undefined) normalizedArgs = helpAlias;

  const invocation = resolveCommandInvocation(normalizedArgs);
  if (invocation.kind === "help") {
    const help = formatCommandHelp(invocation.path, invocation.format);
    if (help !== undefined) process.stdout.write(`${help}\n`);
    return { kind: "handled" };
  }
  if (invocation.kind === "error") {
    process.stderr.write(`${chalk.red(`Error: ${invocation.message}`)}\n`);
    process.exitCode = 2;
    return { kind: "handled" };
  }
  if (invocation.kind === "delegate") {
    if (invocation.handler === "session") {
      // Match startup session lookup precedence: --session-dir > env > settings.
      const settingsSessionDir = SettingsManager.create(process.cwd(), getAgentDir(), {
        projectTrusted: false,
      }).getSessionDir();
      const profileSessionDir = getProfileSessionDirPath(
        process.cwd(),
        resolveEffectiveProfile({
          cwd: process.cwd(),
          agentDir: getAgentDir(),
          projectTrusted: false,
        }).name,
        getAgentDir(),
      );
      const result = await runSessionCommand(invocation.args, {
        cwd: process.cwd(),
        ...(settingsSessionDir === undefined ? {} : { settingsSessionDir }),
        profileSessionDir,
      });
      process.exitCode = result.exitCode ?? 0;
      return { kind: "handled" };
    }
    if (invocation.handler === "mcp") {
      try {
        const exitCode = await runMcpServeCommand(invocation.args);
        process.exitCode = exitCode;
      } catch (error) {
        const message = error instanceof Error ? error.message : "mcp-serve failed";
        process.stderr.write(`${chalk.red(`Error: ${message}`)}\n`);
        process.exitCode = 1;
      }
      return { kind: "handled" };
    }
  }
  return { kind: "continue", args: invocation.args };
}

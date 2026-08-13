import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve, sep } from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";

function stripOuterQuotes(value: string): string {
  const first = value[0];
  return value.length >= 2 && (first === '"' || first === "'") && value.at(-1) === first
    ? value.slice(1, -1)
    : value;
}

export function resolveDirectory(input: string, cwd: string, home = homedir()): string {
  const value = stripOuterQuotes(input.trim());
  if (value === "~") return resolve(home);
  if (value.startsWith(`~${sep}`) || value.startsWith("~/") || value.startsWith("~\\")) {
    return resolve(home, value.slice(2));
  }
  return resolve(cwd, value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function requestedDirectory(
  args: string,
  ctx: ExtensionCommandContext,
): Promise<string | undefined> {
  if (args.trim() !== "") return args;
  if (!ctx.hasUI) {
    ctx.ui.notify("cd: usage /cd <directory>", "warning");
    return undefined;
  }
  const selected = await ctx.ui.input("cd: change directory", ctx.cwd);
  if (selected === undefined) return undefined;
  if (selected.trim() === "") {
    ctx.ui.notify("cd: enter a directory", "warning");
    return undefined;
  }
  return selected;
}

export async function changeDirectory(args: string, ctx: ExtensionCommandContext): Promise<void> {
  const requested = await requestedDirectory(args, ctx);
  if (requested === undefined) return;
  const target = resolveDirectory(requested, ctx.cwd);

  let directory: boolean;
  try {
    directory = (await stat(target)).isDirectory();
  } catch (error) {
    ctx.ui.notify(`cd: ${errorMessage(error)}`, "warning");
    return;
  }
  if (!directory) {
    ctx.ui.notify(`cd: not a directory: ${target}`, "warning");
    return;
  }
  if (target === resolve(ctx.cwd)) {
    ctx.ui.notify(`cd: already in ${target}`, "info");
    return;
  }

  await ctx.changeDirectory(target, {
    withSession: async (next) => {
      next.ui.notify(`cd: changed to ${next.cwd}`, "info");
    },
  });
}

export function registerCd(api: ExtensionAPI): void {
  api.registerCommand("cd", {
    description: "Change the active working directory",
    handler: changeDirectory,
  });
}

export default function extension(api: ExtensionAPI): void {
  registerCd(api);
}

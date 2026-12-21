import { join } from "node:path";
import {
  confirmDialog,
  expectDialogValue,
  type PluginHostEffectSpec,
  type PluginHostMethodMap,
} from "@synthryn/sypi/sdk/host";
import type { Request } from "./panel.ts";
import type { LaunchConsent } from "./backend.ts";
import type { Write } from "./rewrite.ts";
import type { GrammarStore } from "./grammars.ts";

/** Admits one host effect and executes it. */
export async function hostEffect(
  request: Request,
  instanceId: string,
  occurrenceId: string,
  effect: PluginHostEffectSpec,
  remainingMs: number,
): Promise<PluginHostMethodMap["host.effect.execute"]["result"]> {
  const admitted = await request("host.effect.admit", {
    instanceId,
    occurrenceId,
    remainingMs,
    effect,
  });
  return request("host.effect.execute", {
    instanceId,
    occurrenceId,
    actionId: admitted.actionId,
    actionRevision: admitted.actionRevision,
    remainingMs: admitted.remainingMs,
  });
}

/** The host shows each change as a diff and writes it only once the person approves. */
export function hostWriter(
  request: Request,
  instanceId: string,
  occurrenceId: string,
  remainingMs: number,
) {
  const end = Date.now() + remainingMs;
  return async ({ oldText, ...rest }: Write) => {
    const result = await hostEffect(
      request,
      instanceId,
      occurrenceId,
      { kind: "workspace.write", ...rest, ...(oldText === undefined ? {} : { oldText }) },
      Math.max(1, end - Date.now()),
    );
    if (result.status !== "completed")
      throw new Error(`not written (${result.status}${result.reason ? `: ${result.reason}` : ""})`);
  };
}

/** Asks the person, naming the exact command, before a language server is started. */
export function launchConsent(
  request: Request,
  instanceId: string,
  occurrenceId: string,
  remainingMs: number,
): LaunchConsent {
  return async ({ language, command, args }) => {
    const result = await hostEffect(
      request,
      instanceId,
      occurrenceId,
      confirmDialog(`Start the ${language} language server?`, {
        message:
          `Runs this program with your user's access for this session:\n${[command, ...args].join(" ")}`.slice(
            0,
            700,
          ),
        confirmLabel: "Start",
        declineLabel: "Don't start",
      }),
      remainingMs,
    );
    return result.status === "completed" && expectDialogValue(result.value).confirmed === true;
  };
}

/**
 * Where grammars are kept (the package's data folder) and the question asked before one is
 * downloaded: its address, size and checksum, so the person sees exactly what is fetched.
 */
export function grammarStore(
  request: Request,
  instanceId: string,
  occurrenceId: string,
  remainingMs: number,
): GrammarStore {
  const data = process.env["SYPI_PLUGIN_DATA_DIR"];
  return {
    directory: data ? join(data, "grammars") : undefined,
    ask: async ({ name, url, bytes, sha256 }) => {
      const result = await hostEffect(
        request,
        instanceId,
        occurrenceId,
        confirmDialog(`Download the ${name} grammar?`, {
          message: `Fetches ${url}\n${bytes} bytes, sha256 ${sha256}\nIt is checked against that checksum, kept in this package's data folder and runs only inside the tree-sitter WebAssembly parser.`,
          confirmLabel: "Download",
          declineLabel: "Don't download",
        }),
        remainingMs,
      );
      return result.status === "completed" && expectDialogValue(result.value).confirmed === true;
    },
  };
}

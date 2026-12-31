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

/** The longest message the host takes for one question, in bytes. */
const MESSAGE_BYTES = 768;

/** Asks before a server starts, showing its whole command line; one too long to be shown is not asked about. */
export function launchConsent(
  request: Request,
  instanceId: string,
  occurrenceId: string,
  remainingMs: number,
): LaunchConsent {
  return async ({ language, command, args }) => {
    const message = `Runs this program with your user's access for this session:\n${[command, ...args].join(" ")}`;
    if (Buffer.byteLength(message) > MESSAGE_BYTES)
      throw new Error(
        `The ${language} language server was not started: its command line is too long to be shown whole when asking you`,
      );
    const result = await hostEffect(
      request,
      instanceId,
      occurrenceId,
      confirmDialog(`Start the ${language} language server?`, {
        message,
        confirmLabel: "Start",
        declineLabel: "Don't start",
      }),
      remainingMs,
    );
    return result.status === "completed" && expectDialogValue(result.value).confirmed === true;
  };
}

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

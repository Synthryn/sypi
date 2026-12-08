import type { PluginHostDialogAsk } from "../../../../protocol/src/plugin-host-contract.ts";
import type { DirenvPorts } from "../../commands/command-env.ts";
import { askDialog } from "../../tools/dialog.ts";

type Dialog = Omit<Parameters<typeof askDialog>[0], "spec" | "signal" | "origin">;

const confirm = (title: string, message: string, yes: string, no: string): PluginHostDialogAsk => ({
  kind: "dialog.ask",
  dialog: "confirm",
  title,
  message,
  confirmLabel: yes,
  declineLabel: no,
});

/** The person direnv asks before loading a `.envrc`, and is told when it could not. */
export function direnvPorts(dialog: Dialog): Omit<DirenvPorts, "signal"> {
  const ask = (spec: PluginHostDialogAsk, signal?: AbortSignal) =>
    askDialog({
      ...dialog,
      origin: { id: "command-environment", origin: "runtime" },
      spec,
      ...(signal ? { signal } : {}),
    });
  return {
    consent: async (envrc, signal) => {
      const answer = await ask(
        confirm(
          "Load .envrc?",
          `direnv will load ${envrc} into the agent's commands. Its credential-named values are masked in output.`,
          "Load it",
          "Don't load",
        ),
        signal,
      );
      if (answer === "cancelled" || answer.outcome === "unavailable") return undefined;
      return answer.confirmed === true;
    },
    // Not awaited: the command runs on; the notice waits on the person alone.
    inform: (title, message) => {
      void ask({ ...confirm(title, message, "OK", "Dismiss"), timeoutSeconds: 60 });
    },
  };
}

/** The workspace an isolated child's commands run in, when it is not the main one. */
export function isolatedCommandRoot(
  admitted: {
    admission: {
      frozenSelection?: { execution?: unknown };
      receipt: { queue?: { enqueue: { child?: unknown } } };
    };
  },
  workspaceDirectory: string,
): string | undefined {
  const root = (
    admitted.admission.frozenSelection?.execution as { workspaceRoot?: string } | undefined
  )?.workspaceRoot;
  return admitted.admission.receipt.queue?.enqueue.child &&
    root !== undefined &&
    root !== workspaceDirectory
    ? root
    : undefined;
}

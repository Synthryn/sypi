import type { PluginHostDialogAsk } from "../../../../protocol/src/plugin-host-contract.ts";
import { DirenvEnvironment, direnvSecrets, type AgentDirenv } from "../../commands/command-env.ts";
import { showForApproval } from "../../redaction/hidden-text.ts";
import { askInFull } from "../../tools/ask-in-full.ts";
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

const sessions = new WeakMap<object, DirenvEnvironment>();

/** Stops masking the values the session's `.envrc` added; the session is gone. */
export function releaseDirenv(identity: object): void {
  sessions.get(identity)?.release();
  sessions.delete(identity);
}

/**
 * The person direnv asks before loading a `.envrc`, and is told when it could not. Consent and
 * notices belong to the session; only the masked values are shared with the other sessions.
 */
export function direnvPorts(dialog: Dialog): AgentDirenv {
  // The session's identity object is its key: one per session, shared by all its turns.
  let environment = sessions.get(dialog.identity);
  if (environment === undefined) {
    environment = new DirenvEnvironment(undefined, direnvSecrets);
    sessions.set(dialog.identity, environment);
  }
  const ask = (question: PluginHostDialogAsk, signal?: AbortSignal) =>
    askInFull(question, (spec) =>
      askDialog({
        ...dialog,
        origin: { id: "command-environment", origin: "runtime" },
        spec,
        ...(signal ? { signal } : {}),
      }),
    );
  return {
    environment,
    consent: async (envrc, signal) => {
      const answer = await ask(
        confirm(
          "Load .envrc?",
          `direnv will load ${showForApproval(envrc)} into the agent's commands. The values it sets are masked in output.`,
          "Load it",
          "Don't load",
        ),
        signal,
      );
      if (answer === "refused") return false;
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

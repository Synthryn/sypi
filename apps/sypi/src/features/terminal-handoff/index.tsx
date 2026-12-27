import { spawn } from "node:child_process";
import { useApp } from "@synthryn/sytui";
import { useEffect } from "react";
import type { ActionResult } from "../../actions/registry.ts";
import type { HistoryControl } from "../../runtime/control.ts";
import { writeStdout } from "../../terminal-text.ts";
import { openConversation, type EditSession } from "../draft-editor/model.ts";
import type { Feature } from "../feature.ts";
import { wholeConversation } from "./conversation.ts";

/** Gives the terminal back to the shell's screen while `work` runs, then draws the app again. */
export type WithTerminal = <Result>(work: () => Promise<Result> | Result) => Promise<Result>;

/** The published SyTUI alpha cannot hand its terminal over yet. */
function useWithTerminal(): WithTerminal | undefined {
  const app: ReturnType<typeof useApp> & { readonly withTerminal?: WithTerminal } = useApp();
  return app.withTerminal;
}

/** Runs the editor on the real terminal; resolves with its exit code, null when a signal ended it. */
function runEditor({ command, args, file, cwd }: EditSession): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args, file], { cwd, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", resolve);
  });
}

const failure = (error: unknown): ActionResult => ({
  ok: false,
  reason: error instanceof Error ? error.message : String(error),
});

/**
 * `/scrollback` and `/open-in-editor`: the whole conversation on the terminal's normal screen, or in
 * the person's editor. Neither exists while SyTUI cannot leave and re-enter its own screen.
 */
export function terminalHandoffFeature(deps: {
  readonly control: { readonly history?: HistoryControl | undefined };
  readonly useHandoff?: () => WithTerminal | undefined;
  readonly write?: (text: string) => void;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): Feature {
  const { control, useHandoff = useWithTerminal, write = writeStdout, env = process.env } = deps;
  return {
    id: "terminal-handoff",
    install({ slots, actions, client, app, config }) {
      /** Gives the conversation to `handOver`, or says why there is none to hand over. */
      async function withConversation(
        handOver: (text: string) => Promise<ActionResult>,
      ): Promise<ActionResult> {
        if (config.get().privacy.private)
          return { ok: false, reason: "A private session is not written outside SyPi." };
        const { pageSize } = config.get().history;
        const text = await wholeConversation(client.get(), control.history, pageSize);
        if (text === "") return { ok: false, reason: "There is no conversation yet." };
        return handOver(text).catch(failure);
      }

      function Commands(): null {
        const withTerminal = useHandoff();
        useEffect(() => {
          if (withTerminal === undefined || process.platform === "win32") return undefined;
          const undo = [
            actions.register({
              id: "session.scrollback",
              title: "Write conversation to scrollback",
              slash: ["scrollback"],
              run: () =>
                withConversation(async (text) => {
                  await withTerminal(() => write(`\n${text}`));
                  return { ok: true, message: "The conversation is in the terminal's scrollback." };
                }),
            }),
            actions.register({
              id: "session.openInEditor",
              title: "Open conversation in editor",
              slash: ["open-in-editor"],
              run: () =>
                withConversation(async (text) => {
                  const workspace = app.get().runtime?.workspace ?? process.cwd();
                  const edit = openConversation(text, workspace, env);
                  if (typeof edit === "string") return { ok: false, reason: edit };
                  try {
                    const code = await withTerminal(() => runEditor(edit));
                    if (code === 0) return { ok: true };
                    const how = code === null ? "was stopped" : `ended with exit code ${code}`;
                    return { ok: false, reason: `${edit.command} ${how}.` };
                  } finally {
                    edit.dispose();
                  }
                }),
            }),
          ];
          return () => {
            for (const remove of undo) remove();
          };
        }, [withTerminal]);
        return null;
      }

      const mounted = slots.register({
        slot: "palette",
        owner: "terminal-handoff",
        op: { kind: "add" },
        render: () => <Commands />,
      });
      return () => {
        if (mounted.ok) mounted.registration.dispose();
      };
    },
  };
}

import type { ModelRole } from "../../../../../packages/protocol/src/model-controls.ts";
import type { RoleBinding } from "../../config/domains/model-roles.ts";
import type { EffortLevel } from "../../config/domains/model-tuning.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { ModelsSource } from "../../runtime/models.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { EffortOnce } from "../effort/once.ts";
import { applyLaunchModel } from "../models/resolve.ts";
import type { PromptTemplate } from "./templates.ts";

/** A command line inside a prompt: !`git diff --stat`. */
const BANG = /!`([^`\n]+)`/gu;

export const bangCommands = (body: string): string[] =>
  [...body.matchAll(BANG)].map((match) => match[1] ?? "");

export type Outcome<T> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly reason: string };

/** The body with each command swapped for a marker, so arguments filled in later are never taken for commands. */
export function maskCommands(body: string): { masked: string; commands: string[] } {
  const commands: string[] = [];
  const masked = body.replace(
    BANG,
    (_, command: string) => `\uE000${commands.push(command) - 1}\uE001`,
  );
  return { masked, commands };
}

/** Runs the commands in order and puts each output where its marker is; the first failure stops the rest. */
export async function fillCommands(
  masked: string,
  commands: readonly string[],
  run: (command: string) => Promise<Outcome<{ readonly output: string }>>,
): Promise<Outcome<{ readonly text: string }>> {
  const outputs: string[] = [];
  for (const command of commands) {
    const result = await run(command);
    if (!result.ok) return result;
    outputs.push(result.output.trimEnd());
  }
  return {
    ok: true,
    text: masked.replace(/\uE000(\d+)\uE001/gu, (_, n: string) => outputs[Number(n)] ?? ""),
  };
}

/**
 * Runs a command through the runtime's own shell path (its grants and approvals apply; the
 * approval card names the command) and reads what it printed from the transcript entry the
 * runtime streams it into.
 */
export function shellOutput(control: RuntimeControl, client: ClientStore) {
  return async (command: string): Promise<Outcome<{ readonly output: string }>> => {
    const started = await control.shell(command, false);
    if (!started.ok) return started;
    const id = `shell-${started.shellId ?? ""}`;
    if (started.shellId === undefined)
      return { ok: false, reason: `the runtime did not start: ${command}` };
    const done = (): ReturnType<typeof settled> => settled(client, id);
    if (done() === undefined) {
      await new Promise<void>((resolve) => {
        const stop = client.subscribe(() => {
          if (done() === undefined) return;
          stop();
          resolve();
        });
      });
    }
    const call = done();
    if (call === undefined || call.status !== "done")
      return {
        ok: false,
        reason: `\`${command}\` did not finish: ${call?.output.trim() || call?.status || "stopped"}`,
      };
    return { ok: true, output: call.output };
  };
}

function settled(client: ClientStore, id: string) {
  client.flush();
  const call = client.get().entities.toolCalls[id];
  return call === undefined || call.status === "running" ? undefined : call;
}

/** Whether a template comes from the project (or another setup's project folder) rather than the user's own folders. */
export const isProjectTemplate = (template: Pick<PromptTemplate, "source">): boolean =>
  template.source === "project";

/**
 * Puts the session on the model and effort a prompt names, for the next prompt only: the choice is
 * undone once that prompt is admitted (or a model picked in between keeps its own). Returns the
 * reason it could not, with nothing switched.
 */
export async function switchForPrompt(
  template: Pick<PromptTemplate, "model" | "effort">,
  deps: {
    readonly source: ModelsSource;
    readonly once: EffortOnce;
    readonly roles: Readonly<Partial<Record<ModelRole, RoleBinding>>>;
    readonly effortBudgets: Readonly<Partial<Record<EffortLevel, number>>>;
  },
): Promise<string | undefined> {
  if (template.model === "" && template.effort === "") return undefined;
  const listing = await deps.source.models();
  const before = listing.ok
    ? listing.models.find((entry) => entry.key === listing.current)
    : undefined;
  const controls = await deps.source.controls();
  const reason = await applyLaunchModel(deps.source, deps, {
    model: template.model === "" ? undefined : template.model,
    effort: template.effort === "" ? undefined : template.effort,
  });
  if (reason !== undefined) return reason;
  const chosen = await deps.source.current();
  deps.once.arm(async () => {
    if (before === undefined || (await deps.source.current()) !== chosen) return;
    await deps.source.select(before, controls, false);
  });
  return undefined;
}

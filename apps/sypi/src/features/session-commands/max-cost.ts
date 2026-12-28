import { createGuard, spendOf } from "../../headless/limits.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { SubagentSource } from "../../runtime/subagents.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { postNotice } from "../../state/notice.ts";

/**
 * `--max-cost` in a terminal session: every run of the open session is watched, the ones a plugin
 * starts by itself included. A run that reaches the limit is stopped, and so is each later one; a
 * session switch starts the count again.
 */
export function watchMaxCost(
  maxCost: number,
  client: ClientStore,
  control: Pick<RuntimeControl, "usage" | "stop">,
  agents: SubagentSource["agents"],
  pollMs?: number,
): void {
  const guard = createGuard(
    { maxCost, maxTime: undefined, warnCost: undefined },
    {
      cost: async () => spendOf(await control.usage?.(), agents.get()),
      stop: () => control.stop(),
      breached: (_limit, message) => postNotice(client, `${message}; the run was stopped`),
      warn: (message) => postNotice(client, message),
      ...(pollMs === undefined ? {} : { pollMs }),
    },
  );
  let session: string | undefined;
  let running: string | undefined;
  const follow = () => {
    const { activeSessionId: id, entities } = client.get();
    if (id !== session) {
      if (session !== undefined) guard.rebase();
      session = id;
    }
    const last = id === undefined ? undefined : entities.sessions[id]?.runIds.at(-1);
    const next = last !== undefined && entities.runs[last]?.status === "running" ? last : undefined;
    if (next === running) return;
    if (running !== undefined) void guard.end();
    running = next;
    if (next === undefined) return;
    const refusal = guard.refusal();
    if (refusal === undefined) void guard.begin();
    else void control.stop().then(() => postNotice(client, `${refusal}; the run was stopped`));
  };
  client.subscribe(follow);
  follow();
}

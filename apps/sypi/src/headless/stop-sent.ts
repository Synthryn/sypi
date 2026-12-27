import type { ControlResult, RuntimeControl } from "../runtime/control.ts";
import type { ClientStore } from "../state/client-store.ts";

const RETRY_MS = 50;

/**
 * The control, and a `stop` that also covers the last message sent through it. The runtime answers
 * "nothing is running" until that message's run has started, and a caller that exits on that answer
 * leaves the run going with nobody watching. So `stop` asks again until the runtime takes it, the
 * run is over, or `timeoutMs` has passed.
 */
export function stopsWhatItSent(
  control: RuntimeControl,
  client: ClientStore,
  timeoutMs = 2000,
): { readonly control: RuntimeControl; readonly stop: () => Promise<void> } {
  let last: Promise<ControlResult> | undefined;
  /** Whether the last message was admitted and its run has not been seen to end. */
  const owed = async (): Promise<boolean> => {
    const sent = await last?.catch(() => undefined);
    if (sent?.ok !== true || sent.submissionId === undefined) return false;
    client.flush();
    const run = client.get().entities.runs[sent.submissionId];
    return run === undefined || run.status === "running";
  };
  return {
    control: new Proxy(control, {
      get(target, key) {
        if (key !== "send") return Reflect.get(target, key);
        return (...args: Parameters<RuntimeControl["send"]>) => (last = target.send(...args));
      },
    }),
    async stop() {
      const deadline = Date.now() + timeoutMs;
      while (!(await control.stop()).ok && (await owed()) && Date.now() < deadline)
        await new Promise((tick) => setTimeout(tick, RETRY_MS));
    },
  };
}

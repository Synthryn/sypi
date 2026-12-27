import type { ClientStore } from "../state/client-store.ts";
import type { RuntimeControl } from "./control.ts";
import { CONNECTING_SESSION } from "./pending.ts";

/**
 * `control`, except that a prompt or `!` line made on the stand-in session waits until the screen
 * left it: sent as soon as the runtime attached, it would land in the session the runtime opened by
 * itself, not the one `--continue`, `--resume` or a private run is about to show. A failed attach
 * lets it through, to be refused.
 */
export function afterAdoption(
  control: RuntimeControl,
  client: ClientStore,
  ready: Promise<unknown>,
): RuntimeControl {
  const failed = new Promise<void>((resolve) => void ready.catch(() => resolve()));
  const adopted = async (): Promise<void> => {
    if (client.get().activeSessionId !== CONNECTING_SESSION) return;
    let stop: (() => void) | undefined;
    const left = new Promise<void>((resolve) => {
      stop = client.subscribe(() => {
        if (client.get().activeSessionId !== CONNECTING_SESSION) resolve();
      });
    });
    await Promise.race([left, failed]);
    stop?.();
  };
  const send: RuntimeControl["send"] = async (...args) => {
    await adopted();
    return control.send(...args);
  };
  const shell: RuntimeControl["shell"] = async (...args) => {
    await adopted();
    return control.shell(...args);
  };
  return new Proxy(control, {
    get: (target, key) =>
      key === "send" ? send : key === "shell" ? shell : Reflect.get(target, key),
  });
}

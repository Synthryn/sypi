import type { RuntimeSession } from "../../../../apps/sypi/src/runtime/connect.ts";
import type { RuntimeControl } from "../../../../apps/sypi/src/runtime/control.ts";
import { unavailableModels } from "../../../../apps/sypi/src/runtime/models.ts";
import { pendingSession } from "../../../../apps/sypi/src/runtime/pending.ts";
import { withWorkspaceSwitch } from "../../../../apps/sypi/src/runtime/workspace-switch.ts";

/** A runtime that attaches when the test says so; `real` records what reaches it. */
export function lateRuntime(
  workspace: string,
  capabilities: Partial<RuntimeControl> = {},
  /** Sources the real session serves in place of the stand-in's unavailable ones. */
  sources: Partial<Pick<RuntimeSession, "mcp" | "skills" | "admin" | "extensions">> = {},
) {
  const sent: string[] = [];
  const stopped: string[] = [];
  const policies: unknown[] = [];
  let attach!: (session: RuntimeSession) => void;
  let fail!: (error: Error) => void;
  // The target library has no Promise.withResolvers yet.
  const ready = new Promise<RuntimeSession>((resolve, reject) => {
    attach = resolve;
    fail = reject;
  });
  const early = pendingSession(workspace, ready);
  const switched = withWorkspaceSwitch({
    initial: early.session,
    pending: ready,
    open: () => Promise.reject(new Error("no second runtime in this test")),
    released: () => Promise.resolve(),
  });
  const real: RuntimeSession = {
    ...pendingSession(workspace, new Promise<RuntimeSession>(() => undefined)).session,
    status: { profile: "Real profile", workspace },
    sessionId: "real-session",
    models: unavailableModels(),
    control: {
      send: (text) => {
        sent.push(text);
        return Promise.resolve({ ok: true });
      },
      shell: () => Promise.resolve({ ok: true }),
      stop: () => {
        stopped.push("stop");
        return Promise.resolve({ ok: true });
      },
      approve: () => Promise.resolve({ ok: true }),
      ...capabilities,
    },
    setPolicy: (policy) => {
      policies.push(policy);
      return Promise.resolve({ ok: true });
    },
    close: () => Promise.resolve(),
    ...sources,
  };
  return {
    switched,
    early,
    sent,
    stopped,
    policies,
    /** The runtime finishes attaching; resolves once the screen's session follows it. */
    async attach(): Promise<void> {
      attach(real);
      await ready;
      await Promise.resolve();
    },
    fail,
    /** Settles when the runtime attached or failed to start. */
    ready,
    real,
  };
}
